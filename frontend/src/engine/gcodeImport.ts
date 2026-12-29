/**
 * Universal Direct G-Code Importer (.nc / .gcode / .tap / .ngc)
 * Turns KiCad-to-GCode Studio into a direct all-in-one replacement for Candle & bCNC:
 * Open ANY existing G-code file -> inspect on canvas -> move/rotate/delete blocks ->
 * apply live Copper Autolevel Z-Warp -> simulate -> stream to GRBL 1.1!
 */

import type { PreviewBlock } from "../types/studio";

export interface ImportedGcodeProgram {
  fileName: string;
  rawText: string;
  blocks: PreviewBlock[];
  drills: Array<{ x: number; y: number; drill_mm: number }>;
  bbox: [number, number, number, number];
  cutZ: number;
  feedXY: number;
}

export function parseRawGcodeToBlocks(fileName: string, rawText: string): ImportedGcodeProgram {
  const lines = rawText.split(/\r?\n/);
  const blocks: PreviewBlock[] = [];
  const drills: Array<{ x: number; y: number; drill_mm: number }> = [];

  let curX = 0;
  let curY = 0;
  let curZ = 5;
  let isRel = false;
  let isCutting = false;
  let curPts: [number, number][] = [];
  let curName = "";
  let blockIdx = 0;
  let minZ = -0.05;
  let lastFeed = 200;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  const flushBlock = () => {
    if (curPts.length >= 2) {
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (const [px, py] of curPts) {
        if (px < bx0) bx0 = px;
        if (py < by0) by0 = py;
        if (px > bx1) bx1 = px;
        if (py > by1) by1 = py;
      }
      blocks.push({
        id: blockIdx,
        name: curName || `Path_${String(blockIdx).padStart(3, "0")}`,
        enabled: true,
        points: curPts,
        bbox: [bx0, by0, bx1, by1],
      });
      blockIdx++;
    } else if (curPts.length === 1) {
      // Single plunge point = drill hole!
      drills.push({ x: curPts[0][0], y: curPts[0][1], drill_mm: 1.0 });
    }
    curPts = [];
    curName = "";
  };

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    // Extract bCNC block name comment if present
    const blkMatch = trimmed.match(/Block-name:\s*([^)\]]+)/i);
    if (blkMatch) {
      flushBlock();
      curName = blkMatch[1].trim();
      continue;
    }

    const code = trimmed.split("(")[0].split(";")[0].trim().toUpperCase();
    if (!code) continue;

    if (code.includes("G91")) isRel = true;
    if (code.includes("G90")) isRel = false;

    const xm = code.match(/X([-\d.]+)/);
    const ym = code.match(/Y([-\d.]+)/);
    const zm = code.match(/Z([-\d.]+)/);
    const fm = code.match(/F([\d.]+)/);
    if (fm) lastFeed = Number(fm[1]);

    const nx = xm ? (isRel ? curX + Number(xm[1]) : Number(xm[1])) : curX;
    const ny = ym ? (isRel ? curY + Number(ym[1]) : Number(ym[1])) : curY;
    const nz = zm ? (isRel ? curZ + Number(zm[1]) : Number(zm[1])) : curZ;

    const isRapid = /\bG0?0\b/.test(code);
    const isLinear = /\bG0?1\b/.test(code) || (!isRapid && (xm || ym || zm) && isCutting);

    if (nz < 0) {
      if (nz < minZ) minZ = nz;
      if (!isCutting) {
        isCutting = true;
        curPts = [[nx, ny]];
      } else if (isLinear && (nx !== curX || ny !== curY)) {
        curPts.push([nx, ny]);
      }
      if (nx < minX) minX = nx;
      if (ny < minY) minY = ny;
      if (nx > maxX) maxX = nx;
      if (ny > maxY) maxY = ny;
    } else if (nz > 0.05 && isCutting) {
      flushBlock();
      isCutting = false;
    } else if (isRapid && isCutting) {
      flushBlock();
      isCutting = false;
    }

    curX = nx;
    curY = ny;
    curZ = nz;
  }
  flushBlock();

  if (!Number.isFinite(minX)) {
    minX = 0; minY = 0; maxX = 50; maxY = 50;
  }

  return {
    fileName,
    rawText,
    blocks,
    drills,
    bbox: [minX, minY, maxX, maxY],
    cutZ: minZ,
    feedXY: lastFeed,
  };
}
