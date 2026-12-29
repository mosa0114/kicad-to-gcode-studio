/**
 * Production-grade PCB CNC CAM Math Utilities:
 * - Exact V-bit effective cut width (FlatCAM / pcb2gcode trigonometry)
 * - Multi-pass stepover calculation
 * - bCNC .probe file parser, serializer, & bilinear Z-heightmap G-code warper
 * - Realistic CNC G-code travel & machining time estimator
 */
import type { GcodeStats, HeightMapGrid } from "../types/studio";

/** Exact V-bit cut width at surface: W = tip + 2 * |depth| * tan(angle / 2) */
export function calcVbitEffectiveWidth(tipMm: number, angleDeg: number, depthMm: number): number {
  const halfRad = ((Math.max(1, angleDeg) / 2) * Math.PI) / 180;
  const w = Math.max(0, tipMm) + 2 * Math.abs(depthMm) * Math.tan(halfRad);
  return Number(w.toFixed(4));
}

/** Total trench width cleared across N passes with overlap percentage (FlatCAM formula). */
export function calcMultiPassTrenchWidth(effWidthMm: number, passes: number, overlapPct: number): number {
  const p = Math.max(1, Math.round(passes));
  const stepover = effWidthMm * (1 - Math.min(80, Math.max(0, overlapPct)) / 100);
  return Number((effWidthMm + (p - 1) * stepover).toFixed(4));
}

/** Bilinear Z interpolation on a bCNC HeightMapGrid. */
export function interpolateHeightMapZ(grid: HeightMapGrid, x: number, y: number): number {
  const xs = grid.x_coords;
  const ys = grid.y_coords;
  if (!xs.length || !ys.length || !grid.z_matrix.length) return 0;

  const cx = Math.max(xs[0], Math.min(xs[xs.length - 1], x));
  const cy = Math.max(ys[0], Math.min(ys[ys.length - 1], y));

  let ix = Math.max(0, xs.length - 2);
  for (let i = 0; i < xs.length - 1; i++) {
    if (xs[i] <= cx && cx <= xs[i + 1]) { ix = i; break; }
  }
  let iy = Math.max(0, ys.length - 2);
  for (let j = 0; j < ys.length - 1; j++) {
    if (ys[j] <= cy && cy <= ys[j + 1]) { iy = j; break; }
  }

  const x0 = xs[ix], x1 = xs[Math.min(ix + 1, xs.length - 1)];
  const y0 = ys[iy], y1 = ys[Math.min(iy + 1, ys.length - 1)];
  const tx = Math.abs(x1 - x0) > 1e-9 ? (cx - x0) / (x1 - x0) : 0;
  const ty = Math.abs(y1 - y0) > 1e-9 ? (cy - y0) / (y1 - y0) : 0;

  const z00 = grid.z_matrix[iy]?.[ix] ?? 0;
  const z10 = grid.z_matrix[iy]?.[Math.min(ix + 1, xs.length - 1)] ?? 0;
  const z01 = grid.z_matrix[Math.min(iy + 1, ys.length - 1)]?.[ix] ?? 0;
  const z11 = grid.z_matrix[Math.min(iy + 1, ys.length - 1)]?.[Math.min(ix + 1, xs.length - 1)] ?? 0;

  const z0 = z00 + (z10 - z00) * tx;
  const z1 = z01 + (z11 - z01) * tx;
  return z0 + (z1 - z0) * ty;
}

/** Parse a bCNC-compatible .probe text file into a HeightMapGrid. */
export function parseBcncProbeText(text: string): HeightMapGrid {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (lines.length < 4) throw new Error("ملف .probe غير صالح (عدد الأسطر قليل جداً)");
  const nx = parseInt(lines[0].split(/\s+/)[2], 10);
  const ny = parseInt(lines[1].split(/\s+/)[2], 10);
  const pts: [number, number, number][] = [];
  for (let i = 3; i < lines.length; i++) {
    const parts = lines[i].split(/\s+/).map(Number);
    if (parts.length >= 3 && parts.every(Number.isFinite)) {
      pts.push([Number(parts[0].toFixed(4)), Number(parts[1].toFixed(4)), parts[2]]);
    }
  }
  const xCoords = Array.from(new Set(pts.map((p) => p[0]))).sort((a, b) => a - b);
  const yCoords = Array.from(new Set(pts.map((p) => p[1]))).sort((a, b) => a - b);
  const zLookup = new Map<string, number>();
  for (const [x, y, z] of pts) zLookup.set(`${x}|${y}`, z);
  const zMatrix = yCoords.slice(0, ny || yCoords.length).map((y) =>
    xCoords.slice(0, nx || xCoords.length).map((x) => zLookup.get(`${x}|${y}`) ?? 0)
  );
  return { x_coords: xCoords.slice(0, nx || xCoords.length), y_coords: yCoords.slice(0, ny || yCoords.length), z_matrix: zMatrix };
}

/** Apply bCNC bilinear Z-autoleveling with segment subdivision to any G-code string. */
export function applyBilinearAutolevel(gcode: string, grid: HeightMapGrid, maxSegmentMm = 2.0): string {
  let curX = 0, curY = 0, curZ = 5;
  let curF = "";
  const out: string[] = [];

  for (const raw of gcode.split(/\r?\n/)) {
    const idx = raw.indexOf("(");
    const code = (idx >= 0 ? raw.slice(0, idx) : raw).trim();
    if (!code) { out.push(raw); continue; }

    const mx = code.match(/X([-\d.]+)/);
    const my = code.match(/Y([-\d.]+)/);
    const mz = code.match(/Z([-\d.]+)/);
    const mf = code.match(/F([-\d.]+)/);
    if (mf) curF = mf[1];

    const nxtX = mx ? parseFloat(mx[1]) : curX;
    const nxtY = my ? parseFloat(my[1]) : curY;
    const nxtZ = mz ? parseFloat(mz[1]) : curZ;

    if (/^G0*1\b/.test(code) && (nxtZ <= 0 || curZ <= 0)) {
      const dist = Math.hypot(nxtX - curX, nxtY - curY);
      const steps = Math.max(1, Math.ceil(dist / Math.max(0.25, maxSegmentMm)));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const px = curX + (nxtX - curX) * t;
        const py = curY + (nxtY - curY) * t;
        const pz = curZ + (nxtZ - curZ) * t;
        const adjZ = pz + interpolateHeightMapZ(grid, px, py);
        const fStr = k === 1 && mf ? ` F${curF}` : "";
        out.push(`G1 X${px.toFixed(4)} Y${py.toFixed(4)} Z${adjZ.toFixed(4)}${fStr}`);
      }
    } else {
      out.push(raw);
    }
    curX = nxtX; curY = nxtY; curZ = nxtZ;
  }
  return out.join("\n");
}

/** Generate a realistic sample tilted FR4 board HeightMapGrid for preview/testing. */
export function generateSampleHeightMap(bbox: [number, number, number, number], nx = 5, ny = 4): HeightMapGrid {
  const [x0, y0, x1, y1] = bbox;
  const xs = Array.from({ length: nx }, (_, i) => Number((x0 + ((x1 - x0) * i) / Math.max(1, nx - 1)).toFixed(4)));
  const ys = Array.from({ length: ny }, (_, j) => Number((y0 + ((y1 - y0) * j) / Math.max(1, ny - 1)).toFixed(4)));
  const zMatrix = ys.map((_, j) =>
    xs.map((_, i) => {
      const u = i / Math.max(1, nx - 1);
      const v = j / Math.max(1, ny - 1);
      // Gentle realistic FR4 bow (+0.04mm center dome, -0.03mm left-to-right tilt)
      const val = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * 0.045 + (u - 0.5) * 0.035;
      return Number(val.toFixed(4));
    })
  );
  return { x_coords: xs, y_coords: ys, z_matrix: zMatrix };
}

/** Estimate realistic CNC travel distances & machining time (assuming 800mm/min rapid on CNC 3018). */
export function estimateGcodeStats(gcode: string, rapidFeedMmMin = 800): GcodeStats {
  let x = 0, y = 0, z = 5;
  let feed = 200;
  let rapidMm = 0, cutMm = 0, plunges = 0, seconds = 2; // +2s spindle dwell
  const lines = gcode.split(/\r?\n/);

  for (const raw of lines) {
    const code = raw.split("(")[0].trim();
    if (!code) continue;
    const mx = code.match(/X([-\d.]+)/);
    const my = code.match(/Y([-\d.]+)/);
    const mz = code.match(/Z([-\d.]+)/);
    const mf = code.match(/F([-\d.]+)/);
    if (mf) feed = Math.max(10, parseFloat(mf[1]));

    const nx = mx ? parseFloat(mx[1]) : x;
    const ny = my ? parseFloat(my[1]) : y;
    const nz = mz ? parseFloat(mz[1]) : z;
    const d = Math.hypot(nx - x, ny - y, nz - z);

    if (/^G0*0\b/.test(code)) {
      rapidMm += d;
      seconds += (d / rapidFeedMmMin) * 60;
    } else if (/^G0*1\b/.test(code)) {
      cutMm += d;
      if (nz < z && nz < 0) plunges++;
      seconds += (d / feed) * 60;
    }
    x = nx; y = ny; z = nz;
  }

  return {
    lines: lines.length,
    rapid_mm: Number(rapidMm.toFixed(1)),
    cut_mm: Number(cutMm.toFixed(1)),
    plunges,
    estimated_seconds: Math.round(seconds),
  };
}

export function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${String(s).padStart(2, "0")}s`;
}
