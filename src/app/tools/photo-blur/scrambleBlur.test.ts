import { webcrypto } from "crypto";
import {
  applyScrambledBlur,
  extractColorScheme,
  PixelBuffer,
  synthesizeScrambledField,
} from "./scrambleBlur";

// Ensure Web Crypto API is available under jsdom in Jest.
if (
  !globalThis.crypto ||
  typeof globalThis.crypto.getRandomValues !== "function"
) {
  Object.defineProperty(globalThis, "crypto", {
    value: webcrypto,
    configurable: true,
  });
}

function makeBuffer(
  width: number,
  height: number,
  fill: (x: number, y: number) => [number, number, number, number],
): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fill(x, y);
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
  return { data, width, height };
}

describe("scrambleBlur", () => {
  it("produces non-deterministic output across repeated runs on identical input", () => {
    const source = makeBuffer(120, 80, (x, y) =>
      (Math.floor(x / 10) + Math.floor(y / 10)) % 2 === 0
        ? [245, 245, 245, 255]
        : [25, 25, 25, 255],
    );

    const run1 = applyScrambledBlur(source, { pixelSize: 15 });
    const run2 = applyScrambledBlur(source, { pixelSize: 15 });

    let differingBytes = 0;
    for (let i = 0; i < run1.length; i++) {
      if (run1[i] !== run2[i]) differingBytes++;
    }

    expect(differingBytes).toBeGreaterThan(run1.length * 0.25);
  });

  it("destroys spatial correlation between original layout and blurred output", () => {
    // High-contrast split image: left half is pure black, right half is pure white.
    // A deterministic blur/pixelation would always make the left half dark and
    // the right half bright (difference ~255). Our scrambled blur must show no
    // systematic left-vs-right bias across trials.
    const width = 120;
    const height = 80;
    const source = makeBuffer(width, height, (x) =>
      x < width / 2 ? [10, 10, 10, 255] : [250, 250, 250, 255],
    );

    const trials = 16;
    let totalSignedDiff = 0;

    for (let t = 0; t < trials; t++) {
      const out = applyScrambledBlur(source, { pixelSize: 12 });
      let leftSum = 0;
      let rightSum = 0;
      let leftCount = 0;
      let rightCount = 0;

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const r = out[(y * width + x) * 4];
          if (x < width / 2) {
            leftSum += r;
            leftCount++;
          } else {
            rightSum += r;
            rightCount++;
          }
        }
      }
      totalSignedDiff += rightSum / rightCount - leftSum / leftCount;
    }

    const avgSignedDiff = totalSignedDiff / trials;
    // Deterministic blur would yield ~+240; scrambled blur should average near 0.
    expect(Math.abs(avgSignedDiff)).toBeLessThan(35);
  });

  it("preserves the original color scheme without introducing off-palette static", () => {
    // Warm sunset region: reds/oranges/golds, blue channel strictly in [10, 45].
    const source = makeBuffer(120, 100, (x, y) => {
      const t = (x + y) / 220;
      return [
        Math.round(210 + 40 * t),
        Math.round(70 + 110 * t),
        Math.round(15 + 25 * t),
        255,
      ];
    });

    const out = applyScrambledBlur(source, { pixelSize: 16 });

    for (let i = 0; i < out.length; i += 4) {
      const r = out[i];
      const g = out[i + 1];
      const b = out[i + 2];
      const a = out[i + 3];
      expect(r).toBeGreaterThanOrEqual(170);
      expect(g).toBeGreaterThanOrEqual(40);
      expect(g).toBeLessThanOrEqual(215);
      expect(b).toBeLessThanOrEqual(75);
      expect(a).toBe(255);
    }
  });

  it("keeps solid uniform regions clean and faithful to the original color", () => {
    const source = makeBuffer(80, 80, () => [64, 128, 192, 255]);
    const out = applyScrambledBlur(source, { pixelSize: 16 });

    for (let i = 0; i < out.length; i += 4) {
      expect(Math.abs(out[i] - 64)).toBeLessThanOrEqual(10);
      expect(Math.abs(out[i + 1] - 128)).toBeLessThanOrEqual(10);
      expect(Math.abs(out[i + 2] - 192)).toBeLessThanOrEqual(10);
      expect(out[i + 3]).toBe(255);
    }
  });

  it("maintains the pixelated mosaic aesthetic with distinct varied tiles", () => {
    // Simulated black text strokes on white background (~12% dark ink).
    const width = 160;
    const height = 80;
    const source = makeBuffer(width, height, (x, y) => {
      const isTextStripe =
        y >= 20 && y <= 60 && x >= 12 && x <= 148 && (x % 9 < 2 || y % 11 < 2);
      return isTextStripe ? [20, 20, 20, 255] : [250, 250, 250, 255];
    });

    const pixelSize = 16;
    const out = applyScrambledBlur(source, { pixelSize });

    // Every pixel within a mosaic tile should share the exact same color,
    // and there should be multiple distinct shades across tiles (not a flat box).
    const tileColors = new Set<string>();
    const cols = Math.round(width / pixelSize);
    const rows = Math.round(height / pixelSize);

    for (let row = 0; row < rows; row++) {
      const y0 = Math.floor((row * height) / rows);
      const y1 = Math.floor(((row + 1) * height) / rows);
      for (let col = 0; col < cols; col++) {
        const x0 = Math.floor((col * width) / cols);
        const x1 = Math.floor(((col + 1) * width) / cols);

        const baseIdx = (y0 * width + x0) * 4;
        const r = out[baseIdx];
        const g = out[baseIdx + 1];
        const b = out[baseIdx + 2];
        tileColors.add(`${r},${g},${b}`);

        // Neutral grayscale color scheme must not turn colorful.
        expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(25);

        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = (y * width + x) * 4;
            expect(out[idx]).toBe(r);
            expect(out[idx + 1]).toBe(g);
            expect(out[idx + 2]).toBe(b);
          }
        }
      }
    }

    expect(tileColors.size).toBeGreaterThanOrEqual(4);
  });

  it("modifies only masked pixels and leaves unmasked pixels untouched", () => {
    const width = 100;
    const height = 100;
    const source = makeBuffer(width, height, (x, y) => [
      (x * 2) % 256,
      (y * 2) % 256,
      100,
      255,
    ]);

    const mask = new Uint8Array(width * height);
    const cx = 50;
    const cy = 50;
    const rSq = 25 * 25;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= rSq) {
          mask[y * width + x] = 1;
        }
      }
    }

    const out = applyScrambledBlur(source, {
      pixelSize: 10,
      mask,
      alignToGlobalGrid: true,
      originX: 37,
      originY: 19,
    });

    let maskedChanged = 0;
    for (let i = 0; i < mask.length; i++) {
      const idx = i * 4;
      if (mask[i] === 0) {
        expect(out[idx]).toBe(source.data[idx]);
        expect(out[idx + 1]).toBe(source.data[idx + 1]);
        expect(out[idx + 2]).toBe(source.data[idx + 2]);
        expect(out[idx + 3]).toBe(source.data[idx + 3]);
      } else if (
        out[idx] !== source.data[idx] ||
        out[idx + 1] !== source.data[idx + 1] ||
        out[idx + 2] !== source.data[idx + 2]
      ) {
        maskedChanged++;
      }
    }

    expect(maskedChanged).toBeGreaterThan(100);
  });

  it("scrambles alpha channel on transparent inputs so silhouettes do not leak", () => {
    // Opaque black block on the left, fully transparent on the right.
    const width = 100;
    const height = 60;
    const source = makeBuffer(width, height, (x) =>
      x < 50 ? [10, 10, 10, 255] : [0, 0, 0, 0],
    );

    const out = applyScrambledBlur(source, { pixelSize: 10 });

    // Some right-half pixels (previously alpha === 0) should now have non-zero alpha
    // or some left-half pixels should have reduced alpha.
    let alphaChanged = 0;
    for (let i = 0; i < width * height; i++) {
      if (out[i * 4 + 3] !== source.data[i * 4 + 3]) {
        alphaChanged++;
      }
    }
    expect(alphaChanged).toBeGreaterThan(width * height * 0.15);
  });

  it("handles sparse masks, tiny regions, and minimum pixelSize cleanly", () => {
    // Sparse mask (< 5% filled) to exercise reservoir sampling branch.
    const width = 200;
    const height = 200;
    const source = makeBuffer(width, height, (x) =>
      x % 2 === 0 ? [20, 80, 200, 255] : [220, 180, 40, 255],
    );
    const sparseMask = new Uint8Array(width * height);
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 40; x++) {
        sparseMask[y * width + x] = 1;
      }
    }
    const sparseOut = applyScrambledBlur(source, {
      pixelSize: 2,
      mask: sparseMask,
      alignToGlobalGrid: true,
    });
    expect(sparseOut.length).toBe(source.data.length);

    // Tiny region smaller than pixelSize.
    const tiny = makeBuffer(4, 3, () => [120, 60, 200, 255]);
    const tinyOut = applyScrambledBlur(tiny, { pixelSize: 20 });
    expect(tinyOut.length).toBe(4 * 3 * 4);

    // Empty mask leaves buffer completely unchanged.
    const emptyMask = new Uint8Array(4 * 3);
    const emptyOut = applyScrambledBlur(tiny, {
      pixelSize: 10,
      mask: emptyMask,
    });
    expect(Array.from(emptyOut)).toEqual(Array.from(tiny.data));

    // Direct synthesis helper sanity check.
    const scheme = extractColorScheme(source);
    const field = synthesizeScrambledField(32, 24, scheme, 8);
    expect(field.length).toBe(32 * 24 * 4);
  });
});
