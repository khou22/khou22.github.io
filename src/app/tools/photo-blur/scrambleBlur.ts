export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface WeightedColor extends RgbaColor {
  weight: number;
}

export interface ColorScheme {
  palette: WeightedColor[];
  /** Cumulative distribution over `palette` for fast O(K) sampling. */
  cdf: number[];
  /** Per-channel spread (0-255) across the extracted palette. */
  spread: number;
  /** True when all sampled pixels were fully opaque (alpha === 255). */
  fullyOpaque: boolean;
}

export interface PixelBuffer {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface ScrambleBlurOptions {
  /** Mosaic block size in pixels (controlled by the Blur Amount slider). */
  pixelSize: number;
  /**
   * Optional per-pixel mask (length === width * height).
   * Non-zero entries indicate pixels inside the redacted region.
   * When omitted, the entire buffer is redacted.
   */
  mask?: Uint8Array;
  /**
   * When true, mosaic blocks snap to global canvas coordinates using
   * `originX` / `originY` so adjacent brush strokes align seamlessly.
   * When false (box mode), blocks evenly tile the selection with no edge slivers.
   */
  alignToGlobalGrid?: boolean;
  originX?: number;
  originY?: number;
  /** Optional CSPRNG override (defaults to `crypto.getRandomValues`). */
  rng?: CryptoRng;
}

const MAX_COLOR_SAMPLES = 2048;
const MAX_PALETTE_COLORS = 8;
const KMEANS_ITERATIONS = 6;
const MIN_CLUSTER_RATIO = 0.005;
const RNG_BATCH_SIZE = 1024;

/**
 * Cryptographically secure pseudo-random number generator backed by
 * `crypto.getRandomValues` (OS CSPRNG), batched to avoid per-pixel syscall overhead.
 */
export class CryptoRng {
  private buffer = new Uint32Array(RNG_BATCH_SIZE);
  private index = RNG_BATCH_SIZE;

  private refill(): void {
    const cryptoObj = globalThis.crypto;
    if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") {
      throw new Error(
        "Secure randomness (crypto.getRandomValues) is unavailable in this environment.",
      );
    }
    cryptoObj.getRandomValues(this.buffer);
    this.index = 0;
  }

  /** Returns a cryptographically random 32-bit unsigned integer. */
  nextUint32(): number {
    if (this.index >= this.buffer.length) {
      this.refill();
    }
    return this.buffer[this.index++];
  }

  /** Returns a uniform float in [0, 1). */
  nextFloat(): number {
    return this.nextUint32() / 0x100000000;
  }

  /** Returns a uniform float in [min, max). */
  nextRange(min: number, max: number): number {
    return min + this.nextFloat() * (max - min);
  }

  /** Returns an unbiased integer in [0, maxExclusive). */
  nextInt(maxExclusive: number): number {
    if (maxExclusive <= 1) return 0;
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    let value = this.nextUint32();
    while (value >= limit) {
      value = this.nextUint32();
    }
    return value % maxExclusive;
  }
}

const clampByte = (value: number): number =>
  value < 0 ? 0 : value > 255 ? 255 : Math.round(value);

const colorDistSq = (a: RgbaColor, b: RgbaColor): number => {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  const da = a.a - b.a;
  return dr * dr + dg * dg + db * db + da * da;
};

/**
 * Extracts a coarse, non-deterministically perturbed color scheme (palette +
 * randomized weights) from the masked pixels of `source`.
 *
 * Security properties:
 * - Discards 100% of spatial coordinates (only a small palette of <= 8 colors survives).
 * - Samples non-deterministically using CSPRNG when regions are large.
 * - Compresses and randomly jitters cluster weights to break exact histogram /
 *   ink-density fingerprinting (e.g., distinguishing narrow vs. wide characters).
 * - Adds small cryptographic channel jitter to centroids so exact original RGB
 *   values are not deterministically preserved.
 */
export function extractColorScheme(
  source: PixelBuffer,
  mask?: Uint8Array,
  rng: CryptoRng = new CryptoRng(),
): ColorScheme {
  const { data, width, height } = source;
  const totalPixels = width * height;

  // Draw up to MAX_COLOR_SAMPLES pixels non-deterministically without allocating
  // an O(width * height) index array on large images.
  const samples: RgbaColor[] = [];
  let fullyOpaque = true;

  if (!mask) {
    const sampleCount = Math.min(totalPixels, MAX_COLOR_SAMPLES);
    if (totalPixels <= MAX_COLOR_SAMPLES) {
      for (let s = 0; s < sampleCount; s++) {
        const offset = s * 4;
        const a = data[offset + 3];
        if (a < 255) fullyOpaque = false;
        samples.push({
          r: data[offset],
          g: data[offset + 1],
          b: data[offset + 2],
          a,
        });
      }
    } else {
      for (let s = 0; s < sampleCount; s++) {
        const pick = rng.nextInt(totalPixels);
        const offset = pick * 4;
        const a = data[offset + 3];
        if (a < 255) fullyOpaque = false;
        samples.push({
          r: data[offset],
          g: data[offset + 1],
          b: data[offset + 2],
          a,
        });
      }
    }
  } else {
    let activeCount = 0;
    for (let i = 0; i < totalPixels; i++) {
      if (mask[i] !== 0) {
        activeCount++;
        if (fullyOpaque && data[i * 4 + 3] < 255) {
          fullyOpaque = false;
        }
      }
    }

    if (activeCount === 0) {
      return {
        palette: [],
        cdf: [],
        spread: 0,
        fullyOpaque: true,
      };
    }

    if (activeCount <= MAX_COLOR_SAMPLES) {
      for (let i = 0; i < totalPixels; i++) {
        if (mask[i] === 0) continue;
        const offset = i * 4;
        samples.push({
          r: data[offset],
          g: data[offset + 1],
          b: data[offset + 2],
          a: data[offset + 3],
        });
      }
    } else if (activeCount / totalPixels >= 0.05) {
      // Rejection sampling is O(MAX_COLOR_SAMPLES) with zero extra memory.
      while (samples.length < MAX_COLOR_SAMPLES) {
        const pick = rng.nextInt(totalPixels);
        if (mask[pick] === 0) continue;
        const offset = pick * 4;
        samples.push({
          r: data[offset],
          g: data[offset + 1],
          b: data[offset + 2],
          a: data[offset + 3],
        });
      }
    } else {
      // Exact uniform reservoir sampling (Algorithm R) for very sparse masks.
      let seen = 0;
      for (let i = 0; i < totalPixels; i++) {
        if (mask[i] === 0) continue;
        seen++;
        const offset = i * 4;
        if (samples.length < MAX_COLOR_SAMPLES) {
          samples.push({
            r: data[offset],
            g: data[offset + 1],
            b: data[offset + 2],
            a: data[offset + 3],
          });
        } else {
          const j = rng.nextInt(seen);
          if (j < MAX_COLOR_SAMPLES) {
            samples[j] = {
              r: data[offset],
              g: data[offset + 1],
              b: data[offset + 2],
              a: data[offset + 3],
            };
          }
        }
      }
    }
  }

  const sampleCount = samples.length;
  if (sampleCount === 0) {
    return {
      palette: [],
      cdf: [],
      spread: 0,
      fullyOpaque: true,
    };
  }

  // K-means++ seeding (using CSPRNG) ensures minority foreground colors
  // (such as dark text on a light background) are captured in the palette.
  const centroids: RgbaColor[] = [];
  const firstSample = samples[rng.nextInt(sampleCount)];
  centroids.push({ ...firstSample });

  const minDistSq = new Float64Array(sampleCount);
  minDistSq.fill(Infinity);

  for (let k = 1; k < MAX_PALETTE_COLORS; k++) {
    const lastCentroid = centroids[k - 1];
    let distSum = 0;
    for (let i = 0; i < sampleCount; i++) {
      const d = colorDistSq(samples[i], lastCentroid);
      if (d < minDistSq[i]) {
        minDistSq[i] = d;
      }
      distSum += minDistSq[i];
    }

    // All remaining samples are identical to existing centroids (solid region).
    if (distSum <= 1) {
      break;
    }

    let threshold = rng.nextFloat() * distSum;
    let chosenIdx = sampleCount - 1;
    for (let i = 0; i < sampleCount; i++) {
      threshold -= minDistSq[i];
      if (threshold <= 0) {
        chosenIdx = i;
        break;
      }
    }
    centroids.push({ ...samples[chosenIdx] });
  }

  const kCount = centroids.length;
  const assignments = new Uint8Array(sampleCount);
  const sumR = new Float64Array(kCount);
  const sumG = new Float64Array(kCount);
  const sumB = new Float64Array(kCount);
  const sumA = new Float64Array(kCount);
  const counts = new Uint32Array(kCount);

  // Lloyd's refinement iterations.
  for (let iter = 0; iter < KMEANS_ITERATIONS; iter++) {
    sumR.fill(0);
    sumG.fill(0);
    sumB.fill(0);
    sumA.fill(0);
    counts.fill(0);

    for (let i = 0; i < sampleCount; i++) {
      const sample = samples[i];
      let bestK = 0;
      let bestDist = colorDistSq(sample, centroids[0]);
      for (let k = 1; k < kCount; k++) {
        const d = colorDistSq(sample, centroids[k]);
        if (d < bestDist) {
          bestDist = d;
          bestK = k;
        }
      }
      assignments[i] = bestK;
      sumR[bestK] += sample.r;
      sumG[bestK] += sample.g;
      sumB[bestK] += sample.b;
      sumA[bestK] += sample.a;
      counts[bestK]++;
    }

    for (let k = 0; k < kCount; k++) {
      if (counts[k] > 0) {
        centroids[k].r = sumR[k] / counts[k];
        centroids[k].g = sumG[k] / counts[k];
        centroids[k].b = sumB[k] / counts[k];
        centroids[k].a = sumA[k] / counts[k];
      }
    }
  }

  // Compute palette spread to scale subtle jitter proportionally to the region's
  // own contrast (so solid uniform skies stay clean while high-contrast regions
  // get natural tonal variation).
  let minR = 255;
  let maxR = 0;
  let minG = 255;
  let maxG = 0;
  let minB = 255;
  let maxB = 0;

  const surviving: { color: RgbaColor; count: number }[] = [];
  for (let k = 0; k < kCount; k++) {
    if (counts[k] === 0) continue;
    const ratio = counts[k] / sampleCount;
    if (kCount > 1 && ratio < MIN_CLUSTER_RATIO) continue;
    const c = centroids[k];
    surviving.push({ color: c, count: counts[k] });
    if (c.r < minR) minR = c.r;
    if (c.r > maxR) maxR = c.r;
    if (c.g < minG) minG = c.g;
    if (c.g > maxG) maxG = c.g;
    if (c.b < minB) minB = c.b;
    if (c.b > maxB) maxB = c.b;
  }

  // Fallback if every cluster was tiny (should not occur in practice).
  if (surviving.length === 0) {
    let largestK = 0;
    for (let k = 1; k < kCount; k++) {
      if (counts[k] > counts[largestK]) largestK = k;
    }
    surviving.push({
      color: centroids[largestK],
      count: Math.max(1, counts[largestK]),
    });
    minR = maxR = centroids[largestK].r;
    minG = maxG = centroids[largestK].g;
    minB = maxB = centroids[largestK].b;
  }

  const spread = Math.max(maxR - minR, maxG - minG, maxB - minB);
  const lumaJitter = 2 + spread * 0.04;

  // Apply power-law compression + CSPRNG multiplicative jitter to cluster weights
  // so exact foreground/background pixel counts cannot be recovered.
  const rawWeights: number[] = new Array(surviving.length);
  let totalWeight = 0;
  for (let i = 0; i < surviving.length; i++) {
    const empirical = surviving[i].count / sampleCount;
    const w = Math.pow(empirical, 0.68) * rng.nextRange(0.65, 1.35);
    rawWeights[i] = w;
    totalWeight += w;
  }

  const palette: WeightedColor[] = new Array(surviving.length);
  const cdf: number[] = new Array(surviving.length);
  let running = 0;

  for (let i = 0; i < surviving.length; i++) {
    const weight =
      totalWeight > 0 ? rawWeights[i] / totalWeight : 1 / surviving.length;
    running += weight;
    cdf[i] = i === surviving.length - 1 ? 1 : running;

    const c = surviving[i].color;
    // Keep neutral/achromatic colors (like white paper or gray text) chroma-neutral
    // by applying primarily shared luminance jitter and scaling chromatic jitter by
    // the color's own saturation.
    const chroma = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
    const chromaJitter = Math.min(lumaJitter, 1 + chroma * 0.05);
    const sharedShift = rng.nextRange(-lumaJitter, lumaJitter);

    palette[i] = {
      r: clampByte(
        c.r + sharedShift + rng.nextRange(-chromaJitter, chromaJitter),
      ),
      g: clampByte(
        c.g + sharedShift + rng.nextRange(-chromaJitter, chromaJitter),
      ),
      b: clampByte(
        c.b + sharedShift + rng.nextRange(-chromaJitter, chromaJitter),
      ),
      a: fullyOpaque
        ? 255
        : clampByte(c.a + rng.nextRange(-lumaJitter, lumaJitter)),
      weight,
    };
  }

  return {
    palette,
    cdf,
    spread,
    fullyOpaque,
  };
}

const samplePaletteColor = (
  scheme: ColorScheme,
  rng: CryptoRng,
  jitterScale: number,
): RgbaColor => {
  const { palette, cdf, fullyOpaque } = scheme;
  const u = rng.nextFloat();
  let chosen = palette[palette.length - 1];
  for (let i = 0; i < cdf.length; i++) {
    if (u <= cdf[i]) {
      chosen = palette[i];
      break;
    }
  }

  if (jitterScale <= 0) {
    return { r: chosen.r, g: chosen.g, b: chosen.b, a: chosen.a };
  }

  const chroma =
    Math.max(chosen.r, chosen.g, chosen.b) -
    Math.min(chosen.r, chosen.g, chosen.b);
  const chromaJitter = Math.min(jitterScale, 1 + chroma * 0.05);
  const sharedShift = rng.nextRange(-jitterScale, jitterScale);

  return {
    r: clampByte(
      chosen.r + sharedShift + rng.nextRange(-chromaJitter, chromaJitter),
    ),
    g: clampByte(
      chosen.g + sharedShift + rng.nextRange(-chromaJitter, chromaJitter),
    ),
    b: clampByte(
      chosen.b + sharedShift + rng.nextRange(-chromaJitter, chromaJitter),
    ),
    a: fullyOpaque
      ? 255
      : clampByte(chosen.a + rng.nextRange(-jitterScale, jitterScale)),
  };
};

/**
 * Generates a completely new, non-deterministic underlying pixel image matching
 * `colorScheme` using jittered-grid Soft Voronoi color patches + micro-entropy.
 *
 * Notice this function takes NO original image pixels as input — it is
 * structurally impossible for original shapes, text, or spatial layout to leak
 * into the generated buffer.
 *
 * Soft Voronoi patches preserve vivid, non-muddy color groupings matching the
 * original palette, so subsequent pixelation/blurring yields the exact same
 * organic mosaic aesthetic as blurring a real photograph.
 */
export function synthesizeScrambledField(
  width: number,
  height: number,
  colorScheme: ColorScheme,
  pixelSize: number,
  rng: CryptoRng = new CryptoRng(),
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  if (width <= 0 || height <= 0 || colorScheme.palette.length === 0) {
    return out;
  }

  const effectivePixelSize = Math.max(1, pixelSize);
  // Patch scale slightly larger than one mosaic block creates organic multi-block
  // color cohesion without averaging all palette colors into muddy gray.
  const cellSize = Math.max(3, effectivePixelSize * 1.35);

  // Randomize sub-cell origin phase so patch boundaries never deterministically align.
  const phaseX = rng.nextRange(0, cellSize);
  const phaseY = rng.nextRange(0, cellSize);

  const gridCols = Math.ceil((width + phaseX) / cellSize) + 3;
  const gridRows = Math.ceil((height + phaseY) / cellSize) + 3;
  const gridTotal = gridCols * gridRows;

  const seedX = new Float32Array(gridTotal);
  const seedY = new Float32Array(gridTotal);
  const seedR = new Float32Array(gridTotal);
  const seedG = new Float32Array(gridTotal);
  const seedB = new Float32Array(gridTotal);
  const seedA = new Float32Array(gridTotal);

  const patchJitter = 1.5 + colorScheme.spread * 0.05;

  for (let gy = 0; gy < gridRows; gy++) {
    for (let gx = 0; gx < gridCols; gx++) {
      const idx = gy * gridCols + gx;
      // Offset grid indices by -1 so the 3x3 neighborhood always stays in bounds.
      seedX[idx] = (gx - 1 + rng.nextFloat()) * cellSize - phaseX;
      seedY[idx] = (gy - 1 + rng.nextFloat()) * cellSize - phaseY;
      const color = samplePaletteColor(colorScheme, rng, patchJitter);
      seedR[idx] = color.r;
      seedG[idx] = color.g;
      seedB[idx] = color.b;
      seedA[idx] = color.a;
    }
  }

  // Soft transition width near Voronoi borders (fraction of cellSize) so edges
  // between adjacent color patches blend smoothly before pixelation.
  const edgeSoftness = cellSize * 0.35;
  const microNoise = 1.5 + colorScheme.spread * 0.035;
  const fullyOpaque = colorScheme.fullyOpaque;

  for (let y = 0; y < height; y++) {
    const py = y + 0.5;
    const baseGy = Math.floor((py + phaseY) / cellSize) + 1;

    for (let x = 0; x < width; x++) {
      const px = x + 0.5;
      const baseGx = Math.floor((px + phaseX) / cellSize) + 1;

      let d1Sq = Infinity;
      let d2Sq = Infinity;
      let best1 = 0;
      let best2 = 0;

      for (let oy = -1; oy <= 1; oy++) {
        const gy = baseGy + oy;
        if (gy < 0 || gy >= gridRows) continue;
        const rowOffset = gy * gridCols;
        for (let ox = -1; ox <= 1; ox++) {
          const gx = baseGx + ox;
          if (gx < 0 || gx >= gridCols) continue;
          const idx = rowOffset + gx;
          const dx = px - seedX[idx];
          const dy = py - seedY[idx];
          const distSq = dx * dx + dy * dy;
          if (distSq < d1Sq) {
            d2Sq = d1Sq;
            best2 = best1;
            d1Sq = distSq;
            best1 = idx;
          } else if (distSq < d2Sq) {
            d2Sq = distSq;
            best2 = idx;
          }
        }
      }

      const d1 = Math.sqrt(d1Sq);
      const d2 = Math.sqrt(d2Sq);
      const diff = d2 - d1;

      let r: number;
      let g: number;
      let b: number;
      let a: number;

      if (diff < edgeSoftness) {
        // Smoothstep transition from 0.5 at the exact border (diff = 0) to 0 at diff = edgeSoftness.
        const t = diff / edgeSoftness;
        const smooth = t * t * (3 - 2 * t);
        const w2 = 0.5 * (1 - smooth);
        const w1 = 1 - w2;
        r = seedR[best1] * w1 + seedR[best2] * w2;
        g = seedG[best1] * w1 + seedG[best2] * w2;
        b = seedB[best1] * w1 + seedB[best2] * w2;
        a = seedA[best1] * w1 + seedA[best2] * w2;
      } else {
        r = seedR[best1];
        g = seedG[best1];
        b = seedB[best1];
        a = seedA[best1];
      }

      const outIdx = (y * width + x) * 4;
      const microShift = rng.nextRange(-microNoise, microNoise);
      out[outIdx] = clampByte(r + microShift);
      out[outIdx + 1] = clampByte(g + microShift);
      out[outIdx + 2] = clampByte(b + microShift);
      out[outIdx + 3] = fullyOpaque
        ? 255
        : clampByte(a + rng.nextRange(-microNoise, microNoise));
    }
  }

  return out;
}

/**
 * Replaces the masked region of `source` with a non-deterministically scrambled,
 * color-scheme-matched mosaic blur.
 *
 * Pipeline:
 * 1. Extract coarse, perturbed color scheme from masked source pixels (discarding
 *    all spatial positions and exact histograms).
 * 2. Synthesize brand-new underlying scrambled pixel data from the color scheme
 *    using CSPRNG (`crypto.getRandomValues`).
 * 3. Box-average (blur) the newly synthesized scrambled field into `pixelSize`
 *    mosaic tiles and write back only to masked pixels.
 *
 * Returns a new `Uint8ClampedArray` of length `source.width * source.height * 4`.
 */
export function applyScrambledBlur(
  source: PixelBuffer,
  options: ScrambleBlurOptions,
): Uint8ClampedArray {
  const { width, height, data } = source;
  const output = new Uint8ClampedArray(data);
  if (width <= 0 || height <= 0) {
    return output;
  }

  const pixelSize = Math.max(1, Math.round(options.pixelSize));
  const rng = options.rng ?? new CryptoRng();
  const mask = options.mask;

  const colorScheme = extractColorScheme(source, mask, rng);
  if (colorScheme.palette.length === 0) {
    return output;
  }

  // Synthesize the brand-new scrambled underlying field. For large pixelSize,
  // supersampling at 4x4 synthetic sub-pixels per mosaic block matches full-res
  // integration to < 1 RGB level while keeping huge 4K redactions instantaneous.
  const maxSubSamplesPerBlock = 4;
  const scale =
    pixelSize > maxSubSamplesPerBlock ? maxSubSamplesPerBlock / pixelSize : 1;
  const synthWidth = Math.max(1, Math.ceil(width * scale));
  const synthHeight = Math.max(1, Math.ceil(height * scale));
  const scaledPixelSize = Math.max(1, pixelSize * scale);

  const syntheticField = synthesizeScrambledField(
    synthWidth,
    synthHeight,
    colorScheme,
    scaledPixelSize,
    rng,
  );

  const averageSynthBlock = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): RgbaColor => {
    const sx0 = Math.max(0, Math.floor(x0 * scale));
    const sy0 = Math.max(0, Math.floor(y0 * scale));
    const sx1 = Math.min(synthWidth, Math.max(sx0 + 1, Math.ceil(x1 * scale)));
    const sy1 = Math.min(synthHeight, Math.max(sy0 + 1, Math.ceil(y1 * scale)));

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    let count = 0;

    for (let sy = sy0; sy < sy1; sy++) {
      const rowOff = sy * synthWidth;
      for (let sx = sx0; sx < sx1; sx++) {
        const idx = (rowOff + sx) * 4;
        sumR += syntheticField[idx];
        sumG += syntheticField[idx + 1];
        sumB += syntheticField[idx + 2];
        sumA += syntheticField[idx + 3];
        count++;
      }
    }

    if (count === 0) {
      return { r: 0, g: 0, b: 0, a: 255 };
    }

    return {
      r: Math.round(sumR / count),
      g: Math.round(sumG / count),
      b: Math.round(sumB / count),
      a: colorScheme.fullyOpaque ? 255 : Math.round(sumA / count),
    };
  };

  const fillBlock = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    color: RgbaColor,
  ) => {
    for (let y = y0; y < y1; y++) {
      const rowOff = y * width;
      for (let x = x0; x < x1; x++) {
        const pixelIdx = rowOff + x;
        if (mask && mask[pixelIdx] === 0) continue;
        const idx = pixelIdx * 4;
        output[idx] = color.r;
        output[idx + 1] = color.g;
        output[idx + 2] = color.b;
        output[idx + 3] = color.a;
      }
    }
  };

  if (options.alignToGlobalGrid) {
    const originX = options.originX ?? 0;
    const originY = options.originY ?? 0;

    const firstBlockX = Math.floor(originX / pixelSize) * pixelSize;
    const firstBlockY = Math.floor(originY / pixelSize) * pixelSize;

    for (
      let globalY = firstBlockY;
      globalY < originY + height;
      globalY += pixelSize
    ) {
      const y0 = Math.max(0, globalY - originY);
      const y1 = Math.min(height, globalY + pixelSize - originY);
      if (y1 <= y0) continue;

      for (
        let globalX = firstBlockX;
        globalX < originX + width;
        globalX += pixelSize
      ) {
        const x0 = Math.max(0, globalX - originX);
        const x1 = Math.min(width, globalX + pixelSize - originX);
        if (x1 <= x0) continue;

        // Skip blocks that contain no masked pixels.
        if (mask) {
          let hasMasked = false;
          for (let y = y0; y < y1 && !hasMasked; y++) {
            const rowOff = y * width;
            for (let x = x0; x < x1; x++) {
              if (mask[rowOff + x] !== 0) {
                hasMasked = true;
                break;
              }
            }
          }
          if (!hasMasked) continue;
        }

        const color = averageSynthBlock(x0, y0, x1, y1);
        fillBlock(x0, y0, x1, y1, color);
      }
    }
  } else {
    // Evenly subdivide the box into mosaic tiles (matching the classic box-blur aesthetic
    // without awkward thin slivers along the right/bottom edges).
    const cols = Math.max(1, Math.round(width / pixelSize));
    const rows = Math.max(1, Math.round(height / pixelSize));

    for (let row = 0; row < rows; row++) {
      const y0 = Math.floor((row * height) / rows);
      const y1 = Math.floor(((row + 1) * height) / rows);
      if (y1 <= y0) continue;

      for (let col = 0; col < cols; col++) {
        const x0 = Math.floor((col * width) / cols);
        const x1 = Math.floor(((col + 1) * width) / cols);
        if (x1 <= x0) continue;

        const color = averageSynthBlock(x0, y0, x1, y1);
        fillBlock(x0, y0, x1, y1, color);
      }
    }
  }

  return output;
}
