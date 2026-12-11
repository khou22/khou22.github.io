"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { UndoButton } from "./UndoButton";
import { applyScrambledBlur } from "./scrambleBlur";
import { Button } from "@/components/ui/button";
import { classNames } from "@/utils/style";

const DEFAULT_PIXEL_SIZE = 20;
const DEFAULT_BRUSH_SIZE = 40;

interface BrushStrokeState {
  mask: Uint8Array;
  width: number;
  height: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  hasPixels: boolean;
}

export const PhotoBlurTool = () => {
  const fileUploadRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const brushStrokeRef = useRef<BrushStrokeState | null>(null);
  const [mode, setMode] = useState<"brush" | "rect">("brush");
  const [isDrawing, setIsDrawing] = useState(false);
  const [startPos, setStartPos] = useState<{ x: number; y: number }>();
  const [history, setHistory] = useState<string[]>([]);
  const [pixelSize, setPixelSize] = useState(DEFAULT_PIXEL_SIZE);
  const [brushSize, setBrushSize] = useState(DEFAULT_BRUSH_SIZE);
  const [lastBrushPos, setLastBrushPos] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const [isDragOver, setIsDragOver] = useState(false);

  const getPos = (e: React.MouseEvent<HTMLCanvasElement, MouseEvent>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.floor(
        ((e.clientX - rect.left) / rect.width) *
          (canvasRef.current?.width || 0),
      ),
      y: Math.floor(
        ((e.clientY - rect.top) / rect.height) *
          (canvasRef.current?.height || 0),
      ),
    };
  };

  const saveHistory = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setHistory((h) => [...h, canvas.toDataURL()]);
  }, []);

  const clearOverlay = useCallback(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const ctx = overlay.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, overlay.width, overlay.height);
  }, []);

  const loadFromDataUrl = (url: string, resetHistory = true) => {
    const img = new Image();
    img.onload = () => {
      const canvas = canvasRef.current!;
      const baseCanvas = baseCanvasRef.current!;
      const overlay = overlayRef.current!;

      // Calculate display dimensions while maintaining aspect ratio
      const maxWidth = Math.min(800, window.innerWidth - 64); // Leave some margin
      const maxHeight = Math.min(600, window.innerHeight - 200); // Leave space for controls

      let displayWidth = img.width;
      let displayHeight = img.height;

      // Scale down if image is too large
      if (displayWidth > maxWidth || displayHeight > maxHeight) {
        const aspectRatio = img.width / img.height;
        if (displayWidth > displayHeight) {
          displayWidth = maxWidth;
          displayHeight = maxWidth / aspectRatio;
          if (displayHeight > maxHeight) {
            displayHeight = maxHeight;
            displayWidth = maxHeight * aspectRatio;
          }
        } else {
          displayHeight = maxHeight;
          displayWidth = maxHeight * aspectRatio;
          if (displayWidth > maxWidth) {
            displayWidth = maxWidth;
            displayHeight = maxWidth / aspectRatio;
          }
        }
      }

      // Set canvas dimensions (internal resolution)
      canvas.width = img.width;
      canvas.height = img.height;
      baseCanvas.width = img.width;
      baseCanvas.height = img.height;
      overlay.width = img.width;
      overlay.height = img.height;

      // Set display size via CSS
      canvas.style.width = `${displayWidth}px`;
      canvas.style.height = `${displayHeight}px`;
      overlay.style.width = `${displayWidth}px`;
      overlay.style.height = `${displayHeight}px`;

      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      const bctx = baseCanvas.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(img, 0, 0);
      bctx.drawImage(img, 0, 0);
      brushStrokeRef.current = null;
      if (resetHistory) {
        setHistory([canvas.toDataURL()]);
      }
    };
    img.src = url;
  };

  const processFile = (file: File) => {
    if (!file.type.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      loadFromDataUrl(dataUrl, true);
    };
    reader.readAsDataURL(file);
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    processFile(file);
    e.target.value = "";
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);

    const files = Array.from(e.dataTransfer.files);
    const imageFile = files.find((file) => file.type.startsWith("image/"));

    if (imageFile) {
      processFile(imageFile);
    }
  };

  const scrambleBlurRect = (x: number, y: number, w: number, h: number) => {
    const canvas = canvasRef.current;
    const baseCanvas = baseCanvasRef.current;
    if (!canvas || !baseCanvas) return false;

    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(canvas.width, Math.ceil(x + w));
    const y1 = Math.min(canvas.height, Math.ceil(y + h));
    const bw = x1 - x0;
    const bh = y1 - y0;
    if (bw <= 0 || bh <= 0) return false;

    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const bctx = baseCanvas.getContext("2d", { willReadFrequently: true })!;

    const sourceImageData = bctx.getImageData(x0, y0, bw, bh);
    const scrambled = applyScrambledBlur(
      { data: sourceImageData.data, width: bw, height: bh },
      { pixelSize, alignToGlobalGrid: false },
    );
    const outImageData = new ImageData(scrambled, bw, bh);
    ctx.putImageData(outImageData, x0, y0);
    bctx.putImageData(outImageData, x0, y0);
    return true;
  };

  /**
   * Stamps a circular brush dab into the active stroke mask and renders a live
   * scrambled preview on the visible canvas without touching `baseCanvas`.
   */
  const paintBrushCircle = (cx: number, cy: number) => {
    const canvas = canvasRef.current;
    const baseCanvas = baseCanvasRef.current;
    const stroke = brushStrokeRef.current;
    if (!canvas || !baseCanvas || !stroke) return;

    const radius = brushSize / 2;
    const radiusSq = radius * radius;
    const x0 = Math.max(0, Math.floor(cx - radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const x1 = Math.min(canvas.width, Math.ceil(cx + radius));
    const y1 = Math.min(canvas.height, Math.ceil(cy + radius));
    const bw = x1 - x0;
    const bh = y1 - y0;
    if (bw <= 0 || bh <= 0) return;

    const dabMask = new Uint8Array(bw * bh);
    let newlyMarked = 0;

    for (let y = y0; y < y1; y++) {
      const dy = y + 0.5 - cy;
      const dySq = dy * dy;
      const globalRow = y * stroke.width;
      const localRow = (y - y0) * bw;
      for (let x = x0; x < x1; x++) {
        const dx = x + 0.5 - cx;
        if (dx * dx + dySq > radiusSq) continue;
        const globalIdx = globalRow + x;
        if (stroke.mask[globalIdx] === 0) {
          stroke.mask[globalIdx] = 1;
          dabMask[localRow + (x - x0)] = 1;
          newlyMarked++;
          if (x < stroke.minX) stroke.minX = x;
          if (x > stroke.maxX) stroke.maxX = x;
          if (y < stroke.minY) stroke.minY = y;
          if (y > stroke.maxY) stroke.maxY = y;
          stroke.hasPixels = true;
        }
      }
    }

    if (newlyMarked === 0) return;

    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const bctx = baseCanvas.getContext("2d", { willReadFrequently: true })!;

    // Read base pixels for color scheme extraction and current canvas pixels so
    // already-previewed pixels in this bounding box remain untouched while dragging.
    const baseData = bctx.getImageData(x0, y0, bw, bh);
    const currentData = ctx.getImageData(x0, y0, bw, bh);
    const previewScrambled = applyScrambledBlur(
      { data: baseData.data, width: bw, height: bh },
      {
        pixelSize,
        mask: dabMask,
        alignToGlobalGrid: true,
        originX: x0,
        originY: y0,
      },
    );

    for (let i = 0; i < dabMask.length; i++) {
      if (dabMask[i] === 0) continue;
      const idx = i * 4;
      currentData.data[idx] = previewScrambled[idx];
      currentData.data[idx + 1] = previewScrambled[idx + 1];
      currentData.data[idx + 2] = previewScrambled[idx + 2];
      currentData.data[idx + 3] = previewScrambled[idx + 3];
    }
    ctx.putImageData(currentData, x0, y0);
  };

  /**
   * Re-synthesizes the entire accumulated brush stroke in one unified pass from
   * `baseCanvas` so individual brush dabs cannot leak local spatial density
   * (e.g. letter vs. whitespace positions along a brushed line of text).
   */
  const finalizeBrushStroke = useCallback(() => {
    const canvas = canvasRef.current;
    const baseCanvas = baseCanvasRef.current;
    const stroke = brushStrokeRef.current;
    brushStrokeRef.current = null;
    if (!canvas || !baseCanvas || !stroke || !stroke.hasPixels) return false;

    const x0 = stroke.minX;
    const y0 = stroke.minY;
    const bw = stroke.maxX - stroke.minX + 1;
    const bh = stroke.maxY - stroke.minY + 1;

    const localMask = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) {
      const srcOffset = (y0 + y) * stroke.width + x0;
      localMask.set(stroke.mask.subarray(srcOffset, srcOffset + bw), y * bw);
    }

    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const bctx = baseCanvas.getContext("2d", { willReadFrequently: true })!;

    const baseData = bctx.getImageData(x0, y0, bw, bh);
    const unified = applyScrambledBlur(
      { data: baseData.data, width: bw, height: bh },
      {
        pixelSize,
        mask: localMask,
        alignToGlobalGrid: true,
        originX: x0,
        originY: y0,
      },
    );

    const outImageData = new ImageData(unified, bw, bh);
    ctx.putImageData(outImageData, x0, y0);
    bctx.putImageData(outImageData, x0, y0);
    return true;
  }, [pixelSize]);

  // Finalize an in-progress stroke if the pointer is released outside the canvas.
  useEffect(() => {
    if (!isDrawing) return;

    const handleWindowMouseUp = (e: MouseEvent) => {
      if (e.target === canvasRef.current) return;
      setIsDrawing(false);
      setLastBrushPos(null);
      if (mode === "brush") {
        if (finalizeBrushStroke()) {
          saveHistory();
        }
      }
      clearOverlay();
    };

    window.addEventListener("mouseup", handleWindowMouseUp);
    return () => {
      window.removeEventListener("mouseup", handleWindowMouseUp);
    };
  }, [isDrawing, mode, finalizeBrushStroke, saveHistory, clearOverlay]);

  const drawBrushIndicator = (x: number, y: number) => {
    const overlay = overlayRef.current;
    if (!overlay || !canvasRef.current) return;
    const ctx = overlay.getContext("2d")!;
    overlay.width = canvasRef.current.width;
    overlay.height = canvasRef.current.height;
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    ctx.strokeStyle = "#ff0000";
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(x, y, brushSize / 2, 0, 2 * Math.PI);
    ctx.stroke();
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pos = getPos(e);
    setIsDrawing(true);
    setStartPos(pos);
    setLastBrushPos(pos);
    if (mode === "brush") {
      brushStrokeRef.current = {
        mask: new Uint8Array(canvas.width * canvas.height),
        width: canvas.width,
        height: canvas.height,
        minX: canvas.width,
        minY: canvas.height,
        maxX: -1,
        maxY: -1,
        hasPixels: false,
      };
      paintBrushCircle(pos.x, pos.y);
      drawBrushIndicator(pos.x, pos.y);
      // Don't save history here - wait until mouse up for complete stroke
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pos = getPos(e);

    if (!isDrawing || !canvasRef.current) {
      // Show brush indicator even when not drawing
      if (mode === "brush") {
        drawBrushIndicator(pos.x, pos.y);
      }
      return;
    }

    if (mode === "brush") {
      // Apply blur along the path from last position to current position
      if (lastBrushPos) {
        const distance = Math.sqrt(
          Math.pow(pos.x - lastBrushPos.x, 2) +
            Math.pow(pos.y - lastBrushPos.y, 2),
        );
        const steps = Math.max(1, Math.floor(distance / (brushSize * 0.25))); // Overlap for smooth stroke

        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const interpX = lastBrushPos.x + (pos.x - lastBrushPos.x) * t;
          const interpY = lastBrushPos.y + (pos.y - lastBrushPos.y) * t;

          paintBrushCircle(interpX, interpY);
        }
      } else {
        // First brush stroke
        paintBrushCircle(pos.x, pos.y);
      }

      setLastBrushPos(pos);
      drawBrushIndicator(pos.x, pos.y);
    } else if (mode === "rect" && startPos && overlayRef.current) {
      const ctx = overlayRef.current.getContext("2d")!;
      overlayRef.current.width = canvasRef.current.width;
      overlayRef.current.height = canvasRef.current.height;
      ctx.clearRect(0, 0, overlayRef.current.width, overlayRef.current.height);
      ctx.strokeStyle = "#ff0000";
      ctx.lineWidth = 3;
      ctx.setLineDash([8, 4]);
      ctx.strokeRect(
        startPos.x,
        startPos.y,
        pos.x - startPos.x,
        pos.y - startPos.y,
      );
    }
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    setIsDrawing(false);
    setLastBrushPos(null);
    const pos = getPos(e);
    if (mode === "rect" && startPos) {
      const x = Math.min(startPos.x, pos.x);
      const y = Math.min(startPos.y, pos.y);
      const w = Math.abs(pos.x - startPos.x);
      const h = Math.abs(pos.y - startPos.y);
      const changed = scrambleBlurRect(x, y, w, h);
      clearOverlay();
      if (changed) {
        saveHistory();
      }
    } else if (mode === "brush") {
      // Unify and save history after brush stroke is complete
      if (finalizeBrushStroke()) {
        saveHistory();
      }
      clearOverlay();
    }
  };

  const handleMouseLeave = () => {
    setLastBrushPos(null);
    clearOverlay();
  };

  const undo = () => {
    if (history.length <= 1) return;
    const newHistory = history.slice(0, -1);
    setHistory(newHistory);
    loadFromDataUrl(newHistory[newHistory.length - 1], false);
  };

  const jumpToHistoryState = (index: number) => {
    if (index < 0 || index >= history.length) return;
    const newHistory = history.slice(0, index + 1);
    setHistory(newHistory);
    loadFromDataUrl(newHistory[newHistory.length - 1], false);
  };

  const download = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/png");
    link.download = "edited.png";
    link.click();
  };

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col items-start space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex gap-2">
          <Button
            type="button"
            variant={mode === "brush" ? "primary" : "outline"}
            onClick={() => setMode("brush")}
            size="sm"
          >
            Brush
          </Button>
          <Button
            type="button"
            variant={mode === "rect" ? "primary" : "outline"}
            onClick={() => setMode("rect")}
            size="sm"
          >
            Box
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <label className="text-sm font-medium">Blur Amount:</label>
          <input
            type="range"
            min="2"
            max="30"
            value={pixelSize}
            onChange={(e) => setPixelSize(Number(e.target.value))}
            className="w-20"
          />
          <span className="w-8 text-sm text-gray-600">{pixelSize}</span>
        </div>

        {mode === "brush" && (
          <div className="flex items-center gap-2">
            <label className="text-sm font-medium">Brush Size:</label>
            <input
              type="range"
              min="5"
              max="100"
              value={brushSize}
              onChange={(e) => setBrushSize(Number(e.target.value))}
              className="w-20"
            />
            <span className="w-8 text-sm text-gray-600">{brushSize}</span>
          </div>
        )}

        <div className="flex gap-2">
          <UndoButton
            history={history}
            onUndo={undo}
            onJumpToState={jumpToHistoryState}
            disabled={history.length <= 1}
          />
          <Button type="button" variant="outline" onClick={download} size="sm">
            Download
          </Button>
        </div>
      </div>
      <div className="relative flex w-full justify-center">
        <div className="relative inline-block">
          <canvas
            ref={canvasRef}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseLeave}
            className={classNames(
              "h-auto max-w-full cursor-crosshair rounded-lg border border-gray-300 shadow-sm",
              !history.length && "hidden",
            )}
            style={{ display: history.length ? "block" : "none" }}
          />
          <canvas
            ref={overlayRef}
            className="pointer-events-none absolute left-0 top-0 h-auto max-w-full"
          />
          <canvas ref={baseCanvasRef} className="hidden" />
        </div>
      </div>
      {!history.length && (
        <div
          className={classNames(
            "flex w-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed py-12 text-center transition-colors",
            isDragOver
              ? "border-blue-400 bg-blue-50 text-blue-600"
              : "border-gray-300 text-gray-500",
          )}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {isDragOver ? (
            "Drop image here"
          ) : (
            <>
              <p>Upload an image to start editing or drag and drop</p>
              <Button
                onClick={() => fileUploadRef.current?.click()}
                variant="outline"
              >
                Upload File
              </Button>
            </>
          )}

          <input
            type="file"
            ref={fileUploadRef}
            onChange={handleFile}
            style={{ display: "none" }}
          />
        </div>
      )}
    </div>
  );
};
