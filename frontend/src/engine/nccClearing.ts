/**
 * World-Class PCB CAM Geometry Engines (FlatCAM Evo NCC + CopperCAM Rub-Out + bCNC Scissors Cut):
 * 1. Non-Copper Clearing (NCC / Rub-Out Hatching):
 *    Computes Boolean Difference (Board_Boundary - Expanded_Copper_Union) and slices the dead copper
 *    pockets into efficient serpentine parallel hatch toolpaths at any angle (0° / 45° / 90°).
 * 2. Interactive Contour Scissors Cutter (bCNC Cut/Trim):
 *    Splits or trims any G-code contour segments crossed by a user-drawn scissors line!
 */

import polygonClipping from "polygon-clipping";
import type { PreviewBlock } from "../types/studio";

type Ring = [number, number][];
type Poly = Ring[];

/** Compute exact NCC / Copper Rub-Out hatch blocks inside dead copper pockets. */
export function generateNccRubOutBlocks(
  boardBbox: [number, number, number, number],
  copperKeepoutPolys: Poly[],
  toolDiameterMm: number,
  overlapPct: number,
  angleDeg: number,
  borderInsetMm = 0.5
): PreviewBlock[] {
  const [x0, y0, x1, y1] = boardBbox;
  const bx0 = x0 + borderInsetMm;
  const by0 = y0 + borderInsetMm;
  const bx1 = x1 - borderInsetMm;
  const by1 = y1 - borderInsetMm;
  if (bx1 <= bx0 + 1 || by1 <= by0 + 1) return [];

  const boardPoly: Poly = [
    [
      [bx0, by0],
      [bx1, by0],
      [bx1, by1],
      [bx0, by1],
      [bx0, by0],
    ],
  ];

  // Boolean Difference: Dead Copper Pockets = Board - Union(All Copper Keepout Polys)
  let deadPockets: ReturnType<typeof polygonClipping.difference>;
  try {
    if (copperKeepoutPolys.length === 0) {
      deadPockets = [boardPoly];
    } else {
      deadPockets = polygonClipping.difference(boardPoly, ...copperKeepoutPolys);
    }
  } catch {
    return [];
  }
  if (!deadPockets || deadPockets.length === 0) return [];

  const stepover = Math.max(0.15, toolDiameterMm * (1 - Math.min(0.75, Math.max(0, overlapPct / 100))));
  const rad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const cx = (bx0 + bx1) / 2;
  const cy = (by0 + by1) / 2;

  const toRot = (x: number, y: number): [number, number] => {
    const dx = x - cx;
    const dy = y - cy;
    return [dx * cosA + dy * sinA, -dx * sinA + dy * cosA];
  };
  const fromRot = (u: number, v: number): [number, number] => [
    Number((cx + u * cosA - v * sinA).toFixed(4)),
    Number((cy + u * sinA + v * cosA).toFixed(4)),
  ];

  // Rotate all pocket rings into hatch-aligned (u, v) space
  interface RotEdge {
    u1: number;
    v1: number;
    u2: number;
    v2: number;
  }
  const blocks: PreviewBlock[] = [];
  let blkId = 5000;

  for (const multiPoly of deadPockets) {
    const edges: RotEdge[] = [];
    let minV = Infinity;
    let maxV = -Infinity;

    for (const ring of multiPoly) {
      if (ring.length < 3) continue;
      for (let i = 0; i < ring.length - 1; i++) {
        const [u1, v1] = toRot(ring[i][0], ring[i][1]);
        const [u2, v2] = toRot(ring[i + 1][0], ring[i + 1][1]);
        if (v1 < minV) minV = v1;
        if (v1 > maxV) maxV = v1;
        if (v2 < minV) minV = v2;
        if (v2 > maxV) maxV = v2;
        if (Math.abs(v2 - v1) > 1e-7) {
          edges.push({ u1, v1, u2, v2 });
        }
      }
    }
    if (edges.length < 3 || maxV - minV < stepover * 0.5) continue;

    // Scanline hatch across v in [minV + stepover/2, maxV - stepover/2]
    let rowIdx = 0;
    for (let v = minV + stepover * 0.5; v <= maxV - stepover * 0.25; v += stepover) {
      const xs: number[] = [];
      for (const e of edges) {
        if ((e.v1 <= v && e.v2 > v) || (e.v2 <= v && e.v1 > v)) {
          const t = (v - e.v1) / (e.v2 - e.v1);
          xs.push(e.u1 + t * (e.u2 - e.u1));
        }
      }
      xs.sort((a, b) => a - b);
      // Pairwise intervals [xs[0], xs[1]], [xs[2], xs[3]], ...
      const segs: Array<[number, number]> = [];
      for (let k = 0; k + 1 < xs.length; k += 2) {
        if (xs[k + 1] - xs[k] >= Math.max(0.35, toolDiameterMm * 0.5)) {
          segs.push([xs[k], xs[k + 1]]);
        }
      }
      if (rowIdx % 2 === 1) segs.reverse();
      for (const [uStart, uEnd] of segs) {
        const pA = rowIdx % 2 === 0 ? fromRot(uStart, v) : fromRot(uEnd, v);
        const pB = rowIdx % 2 === 0 ? fromRot(uEnd, v) : fromRot(uStart, v);
        blocks.push({
          id: blkId++,
          name: `NCC_Hatch_${String(blocks.length).padStart(3, "0")}`,
          enabled: true,
          points: [pA, pB],
          bbox: [Math.min(pA[0], pB[0]), Math.min(pA[1], pB[1]), Math.max(pA[0], pB[0]), Math.max(pA[1], pB[1])],
        });
      }
      rowIdx++;
      if (blocks.length >= 650) break; // Safety cap for instant browser responsiveness
    }
    if (blocks.length >= 650) break;
  }

  return blocks;
}

/**
 * Selective Area Copper Wipe / Rub-Out (FlatCAM Paint Area / CopperCAM Rub-Out Box):
 * Clears copper inside user-drawn rectangle(s). If `clearAllCopper` is true, wipes the entire
 * box (e.g. WiFi antenna keepout or removing dead pads/tracks); if false, preserves tracks/pads.
 */
export function generateSelectiveWipeBlocks(
  areas: Array<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    tool_diameter_mm: number;
    angle_deg: number;
    clear_all_copper: boolean;
  }>,
  copperKeepoutPolys: Poly[],
  overlapPct = 25
): PreviewBlock[] {
  const out: PreviewBlock[] = [];
  let seq = 8000;
  for (const a of areas) {
    const x0 = Math.min(a.x1, a.x2);
    const y0 = Math.min(a.y1, a.y2);
    const x1 = Math.max(a.x1, a.x2);
    const y1 = Math.max(a.y1, a.y2);
    if (x1 - x0 < 0.8 || y1 - y0 < 0.8) continue;
    const keepouts = a.clear_all_copper ? [] : copperKeepoutPolys;
    const segs = generateNccRubOutBlocks([x0, y0, x1, y1], keepouts, a.tool_diameter_mm, overlapPct, a.angle_deg, 0.15);
    for (const s of segs) {
      out.push({ ...s, id: seq++, name: `Wipe_${String(out.length).padStart(3, "0")}` });
    }
  }
  return out;
}

/** Line-segment intersection check returning parameter t in [0,1] along AB if AB intersects CD. */
function segmentIntersectT(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): number | null {
  const rx = bx - ax, ry = by - ay;
  const sx = dx - cx, sy = dy - cy;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const qpx = cx - ax, qpy = cy - ay;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return t;
  return null;
}

/**
 * Interactive Scissors Cutter (bCNC Cut/Trim):
 * Cuts any polyline segments crossed by the scissors segment (x1,y1)-(x2,y2), opening a clean gap
 * of `gapMm` around the cut point and splitting the block into independent sub-contours!
 */
export function applyScissorsCuts(
  blocks: PreviewBlock[],
  cuts: Array<{ x1: number; y1: number; x2: number; y2: number; gap_mm: number }>
): PreviewBlock[] {
  if (!cuts || cuts.length === 0) return blocks;
  let current = blocks;

  for (const cut of cuts) {
    const nextBlocks: PreviewBlock[] = [];
    for (const blk of current) {
      if (blk.deleted || blk.points.length < 2) {
        nextBlocks.push(blk);
        continue;
      }
      const pieces: [number, number][][] = [];
      let curPiece: [number, number][] = [blk.points[0]];
      let wasCut = false;

      for (let i = 0; i < blk.points.length - 1; i++) {
        const [ax, ay] = blk.points[i];
        const [bx, by] = blk.points[i + 1];
        const t = segmentIntersectT(ax, ay, bx, by, cut.x1, cut.y1, cut.x2, cut.y2);
        if (t === null) {
          curPiece.push([bx, by]);
        } else {
          wasCut = true;
          const segLen = Math.hypot(bx - ax, by - ay);
          const halfGapT = segLen > 1e-4 ? Math.min(0.45, (cut.gap_mm / 2) / segLen) : 0;
          const tBefore = Math.max(0, t - halfGapT);
          const tAfter = Math.min(1, t + halfGapT);
          if (tBefore > 0.01) {
            curPiece.push([
              Number((ax + (bx - ax) * tBefore).toFixed(4)),
              Number((ay + (by - ay) * tBefore).toFixed(4)),
            ]);
          }
          if (curPiece.length >= 2) pieces.push(curPiece);
          curPiece = [];
          if (tAfter < 0.99) {
            curPiece.push([
              Number((ax + (bx - ax) * tAfter).toFixed(4)),
              Number((ay + (by - ay) * tAfter).toFixed(4)),
            ]);
          }
          curPiece.push([bx, by]);
        }
      }
      if (curPiece.length >= 2) pieces.push(curPiece);

      if (!wasCut) {
        nextBlocks.push(blk);
      } else {
        pieces.forEach((pts, pi) => {
          const xs = pts.map((p) => p[0]);
          const ys = pts.map((p) => p[1]);
          nextBlocks.push({
            ...blk,
            id: pi === 0 ? blk.id : blk.id * 100 + pi + 10000,
            name: pieces.length > 1 ? `${blk.name}_cut${pi + 1}` : blk.name,
            points: pts,
            bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
          });
        });
      }
    }
    current = nextBlocks;
  }
  return current;
}
