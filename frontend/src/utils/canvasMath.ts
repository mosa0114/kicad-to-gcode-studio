import type { OriginCorner } from "../types/studio";

export interface ViewportTransform {
  scale: number; // pixels per mm
  offsetX: number; // screen X of CNC (0,0)
  offsetY: number; // screen Y of CNC (0,0)
}

export function getStockBounds(stockW: number, stockH: number, origin: OriginCorner): [number, number, number, number] {
  if (origin === "bottom_right") return [-stockW, 0, 0, stockH];
  if (origin === "bottom_left") return [0, 0, stockW, stockH];
  if (origin === "top_right") return [-stockW, -stockH, 0, 0];
  return [0, -stockH, stockW, 0];
}

export function fitStockToCanvas(
  canvasW: number,
  canvasH: number,
  stockW: number,
  stockH: number,
  origin: OriginCorner,
  padding = 36
): ViewportTransform {
  const [xMin, yMin, xMax, yMax] = getStockBounds(stockW, stockH, origin);
  const availW = Math.max(50, canvasW - padding * 2);
  const availH = Math.max(50, canvasH - padding * 2);
  const scale = Math.min(availW / stockW, availH / stockH);
  const cx = (xMin + xMax) / 2;
  const cy = (yMin + yMax) / 2;
  return {
    scale,
    offsetX: canvasW / 2 - cx * scale,
    offsetY: canvasH / 2 + cy * scale,
  };
}

export function cncToScreen(x: number, y: number, vp: ViewportTransform): [number, number] {
  return [vp.offsetX + x * vp.scale, vp.offsetY - y * vp.scale];
}

export function screenToCnc(sx: number, sy: number, vp: ViewportTransform): [number, number] {
  return [(sx - vp.offsetX) / vp.scale, (vp.offsetY - sy) / vp.scale];
}
