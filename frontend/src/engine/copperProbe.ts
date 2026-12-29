/**
 * bCNC-Inspired Copper PCB Probing & Board Detection Engine (GRBL 1.1 G38.2)
 * - Direct Copper Surface Z-Zero (G38.2 Z-10 F25 + optional touch plate offset)
 * - Single Copper Edge Probe (X+, X-, Y+, Y-) with tool radius compensation
 * - Automated 4-Corner Copper Board Finder (Z -> X -> Y corner detection & zeroing)
 * - bCNC 4-Way Hole/Ring Center Finder (for double-sided alignment holes)
 * - 2-Point Copper Edge Angle Auto-Orient (measures physical skew angle θ°)
 * - Live Point-by-Point Autolevel Surface Scan -> real-time Z-Height Heatmap + .probe export
 * - Dry-Run Safe-Z Bounding Box Trace around the PCB before cutting
 */

import type { HeightMapGrid, OriginCorner } from "../types/studio";
import type { ProbeResult } from "./webSerialGrbl";

export interface ProbeDriver {
  sendCommand: (cmd: string) => Promise<void>;
  probeAndWait: (probeCmd: string) => Promise<ProbeResult>;
}

export interface ZZeroOptions {
  maxDepthMm: number; // e.g. 10
  feedMmMin: number; // e.g. 25
  plateThicknessMm: number; // 0.00 for direct alligator clip on copper PCB
  retractMm: number; // e.g. 3.0
}

export async function runProbeZZero(driver: ProbeDriver, opts: ZZeroOptions): Promise<ProbeResult> {
  await driver.sendCommand("G21 G91");
  const prb = await driver.probeAndWait(`G38.2 Z-${Math.abs(opts.maxDepthMm).toFixed(2)} F${Math.round(opts.feedMmMin)}`);
  await driver.sendCommand(`G90\nG92 Z${opts.plateThicknessMm.toFixed(3)}`);
  await driver.sendCommand(`G91\nG0 Z${Math.abs(opts.retractMm).toFixed(2)}\nG90`);
  return prb;
}

export type EdgeDirection = "X+" | "X-" | "Y+" | "Y-";

export interface EdgeProbeOptions {
  direction: EdgeDirection;
  maxTravelMm: number;
  feedMmMin: number;
  toolDiameterMm: number;
  retractMm: number;
  zeroAxis: boolean;
}

export async function runProbeEdge(driver: ProbeDriver, opts: EdgeProbeOptions): Promise<ProbeResult> {
  const axis = opts.direction[0]; // X or Y
  const sign = opts.direction[1] === "+" ? 1 : -1;
  const dist = sign * Math.abs(opts.maxTravelMm);
  const radius = opts.toolDiameterMm / 2;

  await driver.sendCommand("G21 G91");
  const prb = await driver.probeAndWait(`G38.2 ${axis}${dist.toFixed(2)} F${Math.round(opts.feedMmMin)}`);
  if (opts.zeroAxis) {
    // When moving in + direction towards copper edge, tool center is at -radius from edge
    const edgeCoord = sign > 0 ? -radius : radius;
    await driver.sendCommand(`G90\nG92 ${axis}${edgeCoord.toFixed(3)}`);
  }
  const backOff = -sign * Math.abs(opts.retractMm);
  await driver.sendCommand(`G91\nG0 ${axis}${backOff.toFixed(2)}\nG90`);
  return prb;
}

export interface CornerFinderOptions {
  corner: OriginCorner; // bottom_right | bottom_left | top_right | top_left
  toolDiameterMm: number;
  plateThicknessMm: number;
  dropDepthMm: number; // how far below top surface to drop to touch copper side (e.g. 2.5mm)
  stepOutMm: number; // how far outside the board edge to step before dropping (e.g. 6mm)
  feedMmMin: number;
  safeZMm: number;
}

/**
 * Full Automated Copper Board Corner Finder (bCNC / Probe Corner):
 * Start with bit ~5mm inside the chosen copper corner, ~3mm above the copper surface.
 * 1) Probes Z top surface -> sets Z=plateThickness -> lifts to safeZ
 * 2) Moves outside X edge -> drops to Z=-dropDepth -> probes back inward to touch copper X edge -> sets X=0
 * 3) Moves outside Y edge -> drops to Z=-dropDepth -> probes back inward to touch copper Y edge -> sets Y=0
 * 4) Lifts to safeZ and moves right over exact copper corner (X=0, Y=0)!
 */
export async function runProbeCopperCorner(
  driver: ProbeDriver,
  opts: CornerFinderOptions,
  onStep?: (stepMsg: string) => void
): Promise<{ z: ProbeResult; x: ProbeResult; y: ProbeResult }> {
  // Determine outward directions from inside the corner
  const outXSign = opts.corner.includes("right") ? 1 : -1;
  const outYSign = opts.corner.includes("top") ? 1 : -1;
  const probeInX: EdgeDirection = outXSign > 0 ? "X-" : "X+";
  const probeInY: EdgeDirection = outYSign > 0 ? "Y-" : "Y+";

  onStep?.("1/3: كشف سطح النحاس العلوي (Z=0)...");
  const zRes = await runProbeZZero(driver, {
    maxDepthMm: 12,
    feedMmMin: opts.feedMmMin,
    plateThicknessMm: opts.plateThicknessMm,
    retractMm: opts.safeZMm,
  });

  onStep?.(`2/3: كشف حافة النحاس الجانبية (${probeInX})...`);
  const stepX = outXSign * Math.abs(opts.stepOutMm);
  await driver.sendCommand(`G91\nG0 X${stepX.toFixed(2)}\nG0 Z-${(opts.safeZMm + opts.dropDepthMm).toFixed(2)}\nG90`);
  const xRes = await runProbeEdge(driver, {
    direction: probeInX,
    maxTravelMm: Math.abs(opts.stepOutMm) + 12,
    feedMmMin: opts.feedMmMin,
    toolDiameterMm: opts.toolDiameterMm,
    retractMm: 2.0,
    zeroAxis: true,
  });
  await driver.sendCommand(`G90\nG0 Z${opts.safeZMm.toFixed(2)}`);

  onStep?.(`3/3: كشف حافة النحاس الأمامية/الخلفية (${probeInY})...`);
  // Move back slightly inside X, then step out Y
  const inX = -outXSign * Math.abs(opts.stepOutMm);
  const stepY = outYSign * Math.abs(opts.stepOutMm);
  await driver.sendCommand(`G90\nG0 X${inX.toFixed(2)}\nG91\nG0 Y${stepY.toFixed(2)}\nG90\nG0 Z-${opts.dropDepthMm.toFixed(2)}`);
  const yRes = await runProbeEdge(driver, {
    direction: probeInY,
    maxTravelMm: Math.abs(opts.stepOutMm) + 12,
    feedMmMin: opts.feedMmMin,
    toolDiameterMm: opts.toolDiameterMm,
    retractMm: 2.0,
    zeroAxis: true,
  });

  await driver.sendCommand(`G90\nG0 Z${opts.safeZMm.toFixed(2)}\nG0 X0.000 Y0.000`);
  onStep?.("✓ تم تحديد زاوية اللوح النحاس وتصفير (X=0, Y=0, Z=0) بدقة!");
  return { z: zRes, x: xRes, y: yRes };
}

/**
 * bCNC 4-Way Internal Hole / Ring Center Finder:
 * Place bit inside mounting hole / alignment ring, probes X+, X-, Y+, Y- and moves to exact center.
 */
export async function runProbeHoleCenter(
  driver: ProbeDriver,
  maxRadiusMm = 12,
  feedMmMin = 30,
  zeroXY = true,
  onStep?: (msg: string) => void
): Promise<{ centerX: number; centerY: number; diameterX: number; diameterY: number }> {
  onStep?.("1/4: كشف الجدار الأيمن (X+)...");
  await driver.sendCommand("G21 G91");
  const xp = await driver.probeAndWait(`G38.2 X${maxRadiusMm.toFixed(2)} F${Math.round(feedMmMin)}`);
  await driver.sendCommand("G91\nG0 X-1.0");

  onStep?.("2/4: كشف الجدار الأيسر (X-)...");
  const xm = await driver.probeAndWait(`G38.2 X-${(maxRadiusMm * 2).toFixed(2)} F${Math.round(feedMmMin)}`);
  const cx = Number(((xp.wpos[0] + xm.wpos[0]) / 2).toFixed(4));
  const dx = Math.abs(xp.wpos[0] - xm.wpos[0]);
  await driver.sendCommand(`G90\nG0 X${cx.toFixed(3)}`);

  onStep?.("3/4: كشف الجدار العلوي (Y+)...");
  await driver.sendCommand("G91");
  const yp = await driver.probeAndWait(`G38.2 Y${maxRadiusMm.toFixed(2)} F${Math.round(feedMmMin)}`);
  await driver.sendCommand("G91\nG0 Y-1.0");

  onStep?.("4/4: كشف الجدار السفلي (Y-)...");
  const ym = await driver.probeAndWait(`G38.2 Y-${(maxRadiusMm * 2).toFixed(2)} F${Math.round(feedMmMin)}`);
  const cy = Number(((yp.wpos[1] + ym.wpos[1]) / 2).toFixed(4));
  const dy = Math.abs(yp.wpos[1] - ym.wpos[1]);

  await driver.sendCommand(`G90\nG0 X${cx.toFixed(3)} Y${cy.toFixed(3)}`);
  if (zeroXY) {
    await driver.sendCommand("G92 X0 Y0");
  }
  onStep?.(`✓ تم إيجاد مركز الثقب بدقة (${cx.toFixed(2)}, ${cy.toFixed(2)})`);
  return { centerX: cx, centerY: cy, diameterX: dx, diameterY: dy };
}

/**
 * 2-Point Copper Edge Angle Auto-Orient:
 * Probes two points along the X copper edge separated by `spanMm`, computes exact skew angle θ°.
 */
export async function runProbeBoardAngle(
  driver: ProbeDriver,
  spanMm = 50,
  probeDir: "Y+" | "Y-" = "Y+",
  maxTravelMm = 15,
  feedMmMin = 25,
  onStep?: (msg: string) => void
): Promise<{ angleDeg: number; p1: [number, number]; p2: [number, number] }> {
  const sign = probeDir === "Y+" ? 1 : -1;
  onStep?.("1/2: كشف النقطة الأولى على حافة اللوح النحاس...");
  const p1Res = await runProbeEdge(driver, {
    direction: probeDir,
    maxTravelMm,
    feedMmMin,
    toolDiameterMm: 0,
    retractMm: 3,
    zeroAxis: false,
  });

  onStep?.(`2/2: التحرك ${spanMm}mm وكشف النقطة الثانية...`);
  await driver.sendCommand(`G91\nG0 X${spanMm.toFixed(2)}\nG90`);
  const p2Res = await runProbeEdge(driver, {
    direction: probeDir,
    maxTravelMm: maxTravelMm + 5,
    feedMmMin,
    toolDiameterMm: 0,
    retractMm: 3,
    zeroAxis: false,
  });

  const dx = p2Res.wpos[0] - p1Res.wpos[0];
  const dy = p2Res.wpos[1] - p1Res.wpos[1];
  const angleDeg = Number(((Math.atan2(dy, dx) * 180) / Math.PI).toFixed(3));
  onStep?.(`✓ زاوية ميلان اللوح المقاسة = ${angleDeg.toFixed(3)}° (dir ${sign > 0 ? "Y+" : "Y-"})`);
  return {
    angleDeg,
    p1: [p1Res.wpos[0], p1Res.wpos[1]],
    p2: [p2Res.wpos[0], p2Res.wpos[1]],
  };
}

/**
 * Dry-Run Bounding Box Trace:
 * Moves spindle safely above copper around the exact 4 corners of `bbox` so user visually confirms placement.
 */
export async function runTraceBoardBounds(
  driver: ProbeDriver,
  bbox: [number, number, number, number],
  safeZMm = 4.0,
  feedMmMin = 800
): Promise<void> {
  const [x0, y0, x1, y1] = bbox;
  const cmds = [
    "G21 G90",
    `G0 Z${safeZMm.toFixed(2)}`,
    `G0 X${x0.toFixed(3)} Y${y0.toFixed(3)}`,
    `G1 X${x1.toFixed(3)} Y${y0.toFixed(3)} F${Math.round(feedMmMin)}`,
    `G1 X${x1.toFixed(3)} Y${y1.toFixed(3)} F${Math.round(feedMmMin)}`,
    `G1 X${x0.toFixed(3)} Y${y1.toFixed(3)} F${Math.round(feedMmMin)}`,
    `G1 X${x0.toFixed(3)} Y${y0.toFixed(3)} F${Math.round(feedMmMin)}`,
  ];
  for (const c of cmds) {
    await driver.sendCommand(c);
  }
}

export interface LiveScanProgress {
  done: number;
  total: number;
  currentXY: [number, number];
  grid: HeightMapGrid;
}

/**
 * LIVE Point-by-Point Copper Surface Autolevel Scan (exact bCNC Autolevel workflow):
 * Probes every grid point over `bbox` with `G38.2`, populates HeightMapGrid live,
 * and invokes `onProgress` after every touch so the canvas heatmap updates in real time!
 */
export async function runLiveAutolevelScan(
  driver: ProbeDriver,
  bbox: [number, number, number, number],
  nx: number,
  ny: number,
  zSafeMm: number,
  zMinMm: number,
  feedMmMin: number,
  shouldStop: () => boolean,
  onProgress?: (p: LiveScanProgress) => void
): Promise<HeightMapGrid> {
  const [x0, y0, x1, y1] = bbox;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < nx; i++) xs.push(Number((x0 + ((x1 - x0) * i) / Math.max(1, nx - 1)).toFixed(3)));
  for (let j = 0; j < ny; j++) ys.push(Number((y0 + ((y1 - y0) * j) / Math.max(1, ny - 1)).toFixed(3)));

  const zMatrix: number[][] = Array.from({ length: ny }, () => Array.from({ length: nx }, () => 0));
  const total = nx * ny;
  let done = 0;

  await driver.sendCommand(`G21 G90\nG0 Z${Math.max(2, zSafeMm).toFixed(2)}`);

  for (let j = 0; j < ny; j++) {
    // Serpentine (zigzag) order to minimize travel time, just like bCNC!
    const colOrder = j % 2 === 0 ? [...Array(nx).keys()] : [...Array(nx).keys()].reverse();
    for (const i of colOrder) {
      if (shouldStop()) {
        await driver.sendCommand(`G90\nG0 Z${Math.max(3, zSafeMm).toFixed(2)}`);
        return { x_coords: xs, y_coords: ys, z_matrix: zMatrix };
      }
      const px = xs[i];
      const py = ys[j];
      await driver.sendCommand(`G90\nG0 Z${zSafeMm.toFixed(2)}\nG0 X${px.toFixed(3)} Y${py.toFixed(3)}`);
      const prb = await driver.probeAndWait(`G38.2 Z${zMinMm.toFixed(2)} F${Math.round(feedMmMin)}`);
      zMatrix[j][i] = Number(prb.wpos[2].toFixed(4));
      await driver.sendCommand(`G90\nG0 Z${zSafeMm.toFixed(2)}`);
      done++;
      onProgress?.({
        done,
        total,
        currentXY: [px, py],
        grid: {
          x_coords: [...xs],
          y_coords: [...ys],
          z_matrix: zMatrix.map((row) => [...row]),
        },
      });
    }
  }

  await driver.sendCommand(`G90\nG0 Z${Math.max(5, zSafeMm).toFixed(2)}`);
  return { x_coords: xs, y_coords: ys, z_matrix: zMatrix };
}

/** Export a 100% bCNC-compatible `.probe` file from a HeightMapGrid */
export function formatBcncProbeFile(grid: HeightMapGrid): string {
  const x0 = grid.x_coords[0] ?? 0;
  const x1 = grid.x_coords[grid.x_coords.length - 1] ?? 0;
  const y0 = grid.y_coords[0] ?? 0;
  const y1 = grid.y_coords[grid.y_coords.length - 1] ?? 0;
  const lines: string[] = [
    `${x0.toFixed(3)} ${x1.toFixed(3)} ${grid.x_coords.length}`,
    `${y0.toFixed(3)} ${y1.toFixed(3)} ${grid.y_coords.length}`,
    `-3.0 2.0 25.0`,
    "",
  ];
  for (let j = 0; j < grid.y_coords.length; j++) {
    for (let i = 0; i < grid.x_coords.length; i++) {
      lines.push(`${grid.x_coords[i].toFixed(3)} ${grid.y_coords[j].toFixed(3)} ${(grid.z_matrix[j]?.[i] ?? 0).toFixed(4)}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
