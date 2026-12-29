/**
 * KiCad-to-GCode Studio v3.0 — Standalone Browser CAM Engine (bCNC + FlatCAM + PCB TraceMill parity)
 * Features:
 * - Direct KiCad 8/9/10/11 S-Expression parsing
 * - Board Rotation (0..360 deg), Mirror X/Y, 6-Anchor Snap & Free (X,Y) Placement
 * - Multi-Pass Boolean Union Isolation Routing + V-Bit Effective Width math
 * - bCNC Block Transforms (Delete, Move, Rotate, Invert CW/CCW, Manual Reorder, TSP)
 * - Interactive Drill Hole Editor (Delete, Add Custom, Override Diameter)
 * - PCB TraceMill Problem Finder (Inter-Net Clearance Audit) & Realistic Copper Overlays
 * - bCNC 2-Point Orient & Bilinear Z-Autoleveling + JSZip Export
 */
import polygonClipping from "polygon-clipping";
import JSZip from "jszip";
import type {
  BlockTransform,
  ClearanceProblem,
  CoordinatePlan,
  CopperTrackOverlay,
  GenerateResponse,
  HeightMapGrid,
  JobConfig,
  MachineProfile,
  OrientConfig,
  PadOverlay,
  ParsedBoard,
  PlacementConfig,
  PreflightIssue,
  PreflightReport,
  PreviewBlock,
} from "../types/studio";
import { parseKicadPcbText, type RawBoardData, type RawPad, type RawTrack } from "./sexprKicad";
import { applyBilinearAutolevel, calcVbitEffectiveWidth } from "./camMath";
import { parseRawGcodeToBlocks, type ImportedGcodeProgram } from "./gcodeImport";
import { applyScissorsCuts, generateNccRubOutBlocks, generateSelectiveWipeBlocks } from "./nccClearing";
import { generateWorkshopReportHtml } from "./workshopReport";

type Ring = [number, number][];
type Poly = Ring[];

export interface BrowserProject {
  id: string;
  rawText: string;
  rawBoard: RawBoardData;
  importedGcode?: ImportedGcodeProgram;
  config: JobConfig;
  heightmap: HeightMapGrid | null;
  files: Record<string, string>;
  face1Blocks: PreviewBlock[];
  face2Blocks: PreviewBlock[];
  lastResponse: GenerateResponse | null;
}

export function defaultPlacement(): PlacementConfig {
  return {
    rotation_deg: 0,
    mirror_x: false,
    mirror_y: false,
    anchor: "center_screws",
    custom_x_mm: -210,
    custom_y_mm: 40,
  };
}

export function createDefaultConfig(): JobConfig {
  return {
    machine: {
      name: "CNC 3018 Workshop (300x180 Bottom-Right)",
      stock_width_mm: 300.0,
      stock_height_mm: 180.0,
      origin: "bottom_right",
      wcs: "G54",
      screw_margin_mm: 6.0,
      screw_alt_margin_mm: 15.0,
      screw_diameter_mm: 3.175,
      screw_depth_mm: -6.0,
      screw_safe_clearance_mm: 10.0,
      safe_z_mm: 5.0,
      retract_z_mm: 3.0,
      spindle_rpm: 10000,
      spindle_dwell_s: 2.0,
      macros: [
        { id: "z_probe", name: "Z-Probe Copper Surface", description: "Probe copper foil (0mm)", gcode: "G21\nG91\nG38.2 Z-15 F25\nG92 Z0\nG0 Z5\nG90" },
        { id: "park_home", name: "Safe Park & Return (0,0)", description: "Stop spindle & return home", gcode: "M5\nG90\nG0 Z5.000\nG0 X0 Y0" },
        { id: "tool_change_probe", name: "Manual Tool Change + Z-Rezero", description: "Lift for bit swap + probe", gcode: "M5\nG90\nG0 Z25.000\nM0\nG91\nG38.2 Z-25 F25\nG92 Z0\nG0 Z5\nG90" },
      ],
    },
    upgrade: {
      enabled: true,
      min_track_width_mm: null,
      zone_connection: "full",
      zone_clearance_mm: 0.35,
      thermal_gap_mm: 0.8,
      thermal_bridge_width_mm: 1.0,
      pad_rules: [
        { name: "Terminal Blocks", match_pattern: "TerminalBlock|Screw_Terminal|MKDS", pad_w_mm: 3.2, pad_h_mm: 3.2, drill_mm: 1.4 },
        { name: "Pin Headers & ICs", match_pattern: "PinSocket|PinHeader|Conn_0|J\\d+|NRF|MAX|ESP", pad_w_mm: 1.8, pad_h_mm: 1.45, drill_mm: 1.0 },
        { name: "Resistors & Caps", match_pattern: "R_Axial|C_Disc|C_Radial|^R\\d+|^C\\d+", pad_w_mm: 2.2, pad_h_mm: 2.2, drill_mm: 0.9 },
      ],
    },
    panel: { rows: 1, cols: 1, gap_mm: 5.0 },
    placement: defaultPlacement(),
    milling: {
      mode: "isolation",
      vbit_tip_mm: 0.1,
      vbit_angle_deg: 30,
      mill_diameter_mm: 0.2,
      isolation_width_mm: 0.2,
      passes: 1,
      overlap_pct: 20,
      z_work_mm: -0.05,
      generate_deepcut: true,
      deepcut_z_mm: -0.08,
      feed_xy_mm_min: 200,
      feed_z_mm_min: 80,
      drill_depth_mm: -2.0,
      drill_feed_mm_min: 100,
      optimize_tsp: true,
    },
    cutout: {
      enabled: true,
      tool_diameter_mm: 2.0,
      final_z_mm: -1.8,
      passes: 4,
      tab_width_mm: 4.0,
      tab_z_mm: -0.7,
      feed_xy_mm_min: 150,
      feed_z_mm_min: 60,
      custom_tabs: [],
    },
    offsets: {
      auto_center_between_screws: true,
      global_shift_x_mm: 0,
      global_shift_y_mm: 0,
      face2_shift_x_mm: 0,
      face2_shift_y_mm: 0,
    },
    orient: { enabled: false, apply_to_face: "face2", points: [] },
    autolevel: { enabled: false, grid_nx: 5, grid_ny: 4, probe_feed_mm_min: 25, probe_z_min_mm: -3.0, probe_z_safe_mm: 2.0, max_segment_mm: 2.0 },
    staging: {
      generate_stage0_test_hole: true,
      test_hole_xy: null,
      generate_drills_by_size: true,
      generate_staged_drills: true,
      generate_staged_milling: true,
      disabled_block_ids: [],
      block_transforms: {},
      block_order: [],
      drill_edits: { deleted_indices: [], added_drills: [], diameter_overrides: {} },
    },
  };
}

export function getBuiltInPresets(): MachineProfile[] {
  const base = createDefaultConfig().machine;
  return [
    base,
    { ...base, name: "CNC 3018 Standard (Bottom-Left +X,+Y)", origin: "bottom_left" },
    { ...base, name: "Compact FR4 Stock (150x100 Bottom-Right)", stock_width_mm: 150, stock_height_mm: 100, screw_margin_mm: 5 },
  ];
}

function getStockRect(m: MachineProfile): [number, number, number, number] {
  if (m.origin === "bottom_right") return [-m.stock_width_mm, 0, 0, m.stock_height_mm];
  if (m.origin === "bottom_left") return [0, 0, m.stock_width_mm, m.stock_height_mm];
  if (m.origin === "top_right") return [-m.stock_width_mm, -m.stock_height_mm, 0, 0];
  return [0, -m.stock_height_mm, m.stock_width_mm, 0];
}

function computePlan(effW: number, effH: number, cfg: JobConfig): CoordinatePlan {
  const m = cfg.machine;
  const [sxMin, syMin, sxMax, syMax] = getStockRect(m);
  const flipAxisX = (sxMin + sxMax) / 2;
  const centerlineY = (syMin + syMax) / 2;
  const screwEast: [number, number] = [sxMax - m.screw_margin_mm, centerlineY];
  const screwWest: [number, number] = [sxMin + m.screw_margin_mm, centerlineY];

  const pl = cfg.placement || defaultPlacement();
  const anchor = !cfg.offsets.auto_center_between_screws && pl.anchor === "center_screws" ? "bottom_right" : pl.anchor;
  const padMargin = 12.0;

  let xMin: number;
  let yMin: number;
  if (anchor === "custom") {
    xMin = pl.custom_x_mm;
    yMin = pl.custom_y_mm;
  } else if (anchor === "bottom_right") {
    xMin = sxMax - effW - padMargin;
    yMin = syMin + padMargin;
  } else if (anchor === "bottom_left") {
    xMin = sxMin + padMargin;
    yMin = syMin + padMargin;
  } else if (anchor === "top_right") {
    xMin = sxMax - effW - padMargin;
    yMin = syMax - effH - padMargin;
  } else if (anchor === "top_left") {
    xMin = sxMin + padMargin;
    yMin = syMax - effH - padMargin;
  } else {
    // center_screws
    xMin = flipAxisX - effW / 2;
    yMin = centerlineY - effH / 2;
  }

  xMin += cfg.offsets.global_shift_x_mm;
  yMin += cfg.offsets.global_shift_y_mm;
  const xMax = xMin + effW;
  const yMax = yMin + effH;

  const distRect = (px: number, py: number) => {
    const dx = Math.max(xMin - px, 0, px - xMax);
    const dy = Math.max(yMin - py, 0, py - yMax);
    return Math.hypot(dx, dy);
  };

  return {
    origin: m.origin,
    stock_width_mm: m.stock_width_mm,
    stock_height_mm: m.stock_height_mm,
    board_width_mm: Number(effW.toFixed(4)),
    board_height_mm: Number(effH.toFixed(4)),
    flip_axis_x: Number(flipAxisX.toFixed(4)),
    centerline_y: Number(centerlineY.toFixed(4)),
    work_bbox: [Number(xMin.toFixed(4)), Number(yMin.toFixed(4)), Number(xMax.toFixed(4)), Number(yMax.toFixed(4))],
    screw_east: [Number(screwEast[0].toFixed(4)), Number(screwEast[1].toFixed(4))],
    screw_west: [Number(screwWest[0].toFixed(4)), Number(screwWest[1].toFixed(4))],
    min_screw_clearance_mm: Number(Math.min(distRect(...screwEast), distRect(...screwWest)).toFixed(3)),
  };
}

function solveOrient(orient: OrientConfig): { cosA: number; sinA: number; tx: number; ty: number } {
  if (!orient.enabled || orient.points.length === 0) return { cosA: 1, sinA: 0, tx: 0, ty: 0 };
  const pts = orient.points;
  if (pts.length === 1) {
    return { cosA: 1, sinA: 0, tx: pts[0].actual_x - pts[0].expected_x, ty: pts[0].actual_y - pts[0].expected_y };
  }
  const n = pts.length;
  const exc = pts.reduce((s, p) => s + p.expected_x, 0) / n;
  const eyc = pts.reduce((s, p) => s + p.expected_y, 0) / n;
  const axc = pts.reduce((s, p) => s + p.actual_x, 0) / n;
  const ayc = pts.reduce((s, p) => s + p.actual_y, 0) / n;
  let num = 0, den = 0;
  for (const p of pts) {
    const ex = p.expected_x - exc, ey = p.expected_y - eyc;
    const ax = p.actual_x - axc, ay = p.actual_y - ayc;
    num += ex * ay - ey * ax;
    den += ex * ax + ey * ay;
  }
  const rad = Math.atan2(num, den);
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  return { cosA, sinA, tx: axc - (exc * cosA - eyc * sinA), ty: ayc - (exc * sinA + eyc * cosA) };
}

function makeCirclePoly(cx: number, cy: number, r: number, segs = 14): Poly {
  const ring: Ring = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    ring.push([Number((cx + Math.cos(a) * r).toFixed(4)), Number((cy + Math.sin(a) * r).toFixed(4))]);
  }
  ring.push(ring[0]);
  return [ring];
}

function makeRectPoly(cx: number, cy: number, w: number, h: number, angleDeg = 0): Poly {
  const hw = w / 2, hh = h / 2;
  const rad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  const corners: [number, number][] = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  const r: Ring = corners.map(([lx, ly]) => [
    Number((cx + lx * cosA - ly * sinA).toFixed(4)),
    Number((cy + lx * sinA + ly * cosA).toFixed(4)),
  ]);
  r.push(r[0]);
  return [r];
}

function makeCapsulePoly(x1: number, y1: number, x2: number, y2: number, r: number, capSegs = 6): Poly {
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return makeCirclePoly(x1, y1, r, 12);
  const baseAngle = Math.atan2(dy, dx);
  const ring: Ring = [];
  for (let i = 0; i <= capSegs; i++) {
    const a = baseAngle - Math.PI / 2 + (i / capSegs) * Math.PI;
    ring.push([Number((x2 + Math.cos(a) * r).toFixed(4)), Number((y2 + Math.sin(a) * r).toFixed(4))]);
  }
  for (let i = 0; i <= capSegs; i++) {
    const a = baseAngle + Math.PI / 2 + (i / capSegs) * Math.PI;
    ring.push([Number((x1 + Math.cos(a) * r).toFixed(4)), Number((y1 + Math.sin(a) * r).toFixed(4))]);
  }
  ring.push(ring[0]);
  return [ring];
}

function makeOvalPoly(cx: number, cy: number, w: number, h: number, angleDeg = 0): Poly {
  if (Math.abs(w - h) < 0.05) return makeCirclePoly(cx, cy, Math.max(w, h) / 2);
  const major = Math.max(w, h), minor = Math.min(w, h);
  const halfSpan = (major - minor) / 2;
  const baseRad = ((angleDeg + (h > w ? 90 : 0)) * Math.PI) / 180;
  const dx = Math.cos(baseRad) * halfSpan, dy = Math.sin(baseRad) * halfSpan;
  return makeCapsulePoly(cx - dx, cy - dy, cx + dx, cy + dy, minor / 2, 7);
}

function safeCmt(text: string): string {
  return text.replace(/\(/g, "[").replace(/\)/g, "]").replace(/\s+/g, " ").trim();
}

function wrapProgram(title: string, desc: string, body: string[], m: MachineProfile): string {
  return [
    `( ${safeCmt(title)} )`,
    `( ${safeCmt(desc)} )`,
    "",
    "G21 (Units = mm)",
    "G90 (Absolute coordinates mode)",
    "G94 (Feedrate mm/min)",
    `${m.wcs} (Work Coordinate System)`,
    `M3 S${m.spindle_rpm} (Spindle on)`,
    `G4 P${m.spindle_dwell_s} (Dwell for spin-up)`,
    `G0 Z${m.safe_z_mm.toFixed(3)} (Safe clearance)`,
    "",
    ...body,
    "",
    "M5 (Spindle stop)",
    `G0 Z${m.safe_z_mm.toFixed(3)} (Safe park height)`,
    "G0 X0 Y0 (Return to origin)",
    "M2 (Program end)",
    "",
  ].join("\n");
}

function optimizeTsp(blocks: PreviewBlock[]): PreviewBlock[] {
  const rem = [...blocks];
  const ordered: PreviewBlock[] = [];
  let cx = 0, cy = 0;
  while (rem.length > 0) {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < rem.length; i++) {
      const p = rem[i].points[0];
      const d = Math.hypot(p[0] - cx, p[1] - cy);
      if (d < bestD) { bestD = d; best = i; }
    }
    const nxt = rem.splice(best, 1)[0];
    ordered.push(nxt);
    const end = nxt.points[nxt.points.length - 1];
    cx = end[0]; cy = end[1];
  }
  return ordered.map((b, idx) => ({ ...b, id: idx, name: `Contour_${String(idx).padStart(3, "0")}` }));
}

function applyBlockEdits(blocks: PreviewBlock[], cfg: JobConfig): PreviewBlock[] {
  const transforms = cfg.staging.block_transforms || {};
  const disabled = new Set(cfg.staging.disabled_block_ids || []);
  const customOrder = cfg.staging.block_order || [];

  const transformed = blocks.map((b) => {
    const tf: BlockTransform | undefined = transforms[b.id];
    let pts = b.points;
    let deleted = false;
    let inverted = false;

    if (tf) {
      deleted = !!tf.deleted;
      inverted = !!tf.inverted;
      if (inverted) pts = [...pts].reverse();
      if (Math.abs(tf.rotate_deg) > 1e-4 || Math.abs(tf.dx) > 1e-4 || Math.abs(tf.dy) > 1e-4) {
        const cx = (b.bbox[0] + b.bbox[2]) / 2;
        const cy = (b.bbox[1] + b.bbox[3]) / 2;
        const rad = (tf.rotate_deg * Math.PI) / 180;
        const cosA = Math.cos(rad), sinA = Math.sin(rad);
        pts = pts.map(([px, py]) => {
          const rx = px - cx, ry = py - cy;
          return [
            Number((cx + rx * cosA - ry * sinA + tf.dx).toFixed(4)),
            Number((cy + rx * sinA + ry * cosA + tf.dy).toFixed(4)),
          ] as [number, number];
        });
      }
    }
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return {
      ...b,
      enabled: !disabled.has(b.id) && !deleted,
      deleted,
      inverted,
      points: pts,
      bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as [number, number, number, number],
    };
  });

  if (customOrder.length > 0) {
    const byId = new Map(transformed.map((b) => [b.id, b]));
    const ordered: PreviewBlock[] = [];
    for (const id of customOrder) {
      const found = byId.get(id);
      if (found) { ordered.push(found); byId.delete(id); }
    }
    for (const rest of byId.values()) ordered.push(rest);
    return ordered;
  }
  return transformed;
}

function blocksToGcode(blocks: PreviewBlock[], cfg: JobConfig, zWork: number, title: string, desc: string): string {
  const body: string[] = [];
  for (const b of blocks) {
    if (!b.enabled || b.deleted || b.points.length < 2) continue;
    body.push(`(Block-name: ${b.name})`);
    const [x0, y0] = b.points[0];
    body.push(`G00 X${x0.toFixed(4)} Y${y0.toFixed(4)} ( rapid move to begin. )`);
    body.push(`G01 Z${zWork.toFixed(4)} F${cfg.milling.feed_z_mm_min.toFixed(1)}`);
    for (let i = 1; i < b.points.length; i++) {
      const [px, py] = b.points[i];
      body.push(`G01 X${px.toFixed(4)} Y${py.toFixed(4)} F${cfg.milling.feed_xy_mm_min.toFixed(1)}`);
    }
    body.push(`G00 Z${cfg.machine.retract_z_mm.toFixed(3)}`);
  }
  return wrapProgram(title, desc, body, cfg.machine);
}

function generateScrewsGcode(plan: CoordinatePlan, m: MachineProfile, marginOverride?: number): string {
  const [sxMin, , sxMax] = getStockRect(m);
  const cy = plan.centerline_y;
  const margin = marginOverride ?? m.screw_margin_mm;
  const east: [number, number] = [sxMax - margin, cy];
  const west: [number, number] = [sxMin + margin, cy];
  const body: string[] = [];
  for (const [pt, lbl] of [[east, "East Screw"], [west, "West Screw"]] as const) {
    body.push(`( ${lbl} at X=${pt[0].toFixed(4)} Y=${pt[1].toFixed(4)} )`);
    body.push(`G0 X${pt[0].toFixed(4)} Y${pt[1].toFixed(4)}`);
    body.push("G1 Z-2.000 F80.0 (Peck 1)");
    body.push("G0 Z2.000");
    body.push("G1 Z-4.000 F80.0 (Peck 2)");
    body.push("G0 Z2.000");
    body.push(`G1 Z${m.screw_depth_mm.toFixed(3)} F80.0 (Peck 3)`);
    body.push(`G0 Z${m.safe_z_mm.toFixed(3)}`);
  }
  return wrapProgram(
    `00_Fixing_2_Screws_Centerline_${m.screw_diameter_mm}mm.nc`,
    `Centerline Y=${plan.centerline_y.toFixed(2)}mm | Flip Axis X=${plan.flip_axis_x.toFixed(2)}mm`,
    body,
    m
  );
}

function generateCutoutGcode(plan: CoordinatePlan, cfg: JobConfig): string {
  const [xLeft, yBottom, xRight, yTop] = plan.work_bbox;
  const xMid = (xLeft + xRight) / 2;
  const yMid = (yBottom + yTop) / 2;
  const { passes, final_z_mm: finalZ, tab_z_mm: tabZ, tab_width_mm: tabW, feed_xy_mm_min: fxy, feed_z_mm_min: fz } = cfg.cutout;
  const body: string[] = [];

  const rotMod = (((cfg.placement?.rotation_deg ?? 0) % 180) + 180) % 180;
  const isRotated90 = Math.abs(rotMod - 90) < 1;

  const hDivs: number[] = [];
  const vDivs: number[] = [];
  if (!isRotated90 && rotMod < 1) {
    if (cfg.panel.rows > 1) {
      const sh = (plan.board_height_mm - cfg.panel.gap_mm * (cfg.panel.rows - 1)) / cfg.panel.rows;
      for (let r = 1; r < cfg.panel.rows; r++) hDivs.push(yBottom + r * sh + (r - 0.5) * cfg.panel.gap_mm);
    }
    if (cfg.panel.cols > 1) {
      const sw = (plan.board_width_mm - cfg.panel.gap_mm * (cfg.panel.cols - 1)) / cfg.panel.cols;
      for (let c = 1; c < cfg.panel.cols; c++) vDivs.push(xLeft + c * sw + (c - 0.5) * cfg.panel.gap_mm);
    }
  } else if (isRotated90) {
    if (cfg.panel.rows > 1) {
      const sw = (plan.board_width_mm - cfg.panel.gap_mm * (cfg.panel.rows - 1)) / cfg.panel.rows;
      for (let r = 1; r < cfg.panel.rows; r++) vDivs.push(xLeft + r * sw + (r - 0.5) * cfg.panel.gap_mm);
    }
    if (cfg.panel.cols > 1) {
      const sh = (plan.board_height_mm - cfg.panel.gap_mm * (cfg.panel.cols - 1)) / cfg.panel.cols;
      for (let c = 1; c < cfg.panel.cols; c++) hDivs.push(yBottom + c * sh + (c - 0.5) * cfg.panel.gap_mm);
    }
  }

  const customByEdge: Record<string, number[]> = {};
  for (const ct of cfg.cutout.custom_tabs) (customByEdge[ct.edge] ||= []).push(ct.position_mm);
  const bottomTabs = (customByEdge["bottom"]?.length ? customByEdge["bottom"] : [xMid]).map((x) => [x, yBottom] as [number, number]);
  const topTabs = (customByEdge["top"]?.length ? customByEdge["top"] : [xMid]).map((x) => [x, yTop] as [number, number]);
  const leftTabs = (customByEdge["left"]?.length ? customByEdge["left"] : [yMid]).map((y) => [xLeft, y] as [number, number]);
  const rightTabs = (customByEdge["right"]?.length ? customByEdge["right"] : [yMid]).map((y) => [xRight, y] as [number, number]);

  const emitSeg = (x1: number, y1: number, x2: number, y2: number, z: number, tabs: [number, number][], lbl: string) => {
    const horiz = Math.abs(y2 - y1) < 1e-6;
    const dir = horiz ? (x2 >= x1 ? 1 : -1) : (y2 >= y1 ? 1 : -1);
    const ordered = [...tabs].sort((a, b) => (horiz ? (a[0] - b[0]) * dir : (a[1] - b[1]) * dir));
    for (const [tx, ty] of ordered) {
      if (horiz) {
        body.push(`G1 X${(tx - dir * (tabW / 2)).toFixed(4)} Y${y1.toFixed(4)} F${fxy.toFixed(1)}`);
        if (z < tabZ) body.push(`G1 Z${tabZ.toFixed(4)} F${fz.toFixed(1)} (${lbl} Tab)`);
        body.push(`G1 X${(tx + dir * (tabW / 2)).toFixed(4)} Y${y1.toFixed(4)} F${fxy.toFixed(1)}`);
        if (z < tabZ) body.push(`G1 Z${z.toFixed(4)} F${fz.toFixed(1)}`);
      } else {
        body.push(`G1 X${x1.toFixed(4)} Y${(ty - dir * (tabW / 2)).toFixed(4)} F${fxy.toFixed(1)}`);
        if (z < tabZ) body.push(`G1 Z${tabZ.toFixed(4)} F${fz.toFixed(1)} (${lbl} Tab)`);
        body.push(`G1 X${x1.toFixed(4)} Y${(ty + dir * (tabW / 2)).toFixed(4)} F${fxy.toFixed(1)}`);
        if (z < tabZ) body.push(`G1 Z${z.toFixed(4)} F${fz.toFixed(1)}`);
      }
    }
    body.push(`G1 X${x2.toFixed(4)} Y${y2.toFixed(4)} F${fxy.toFixed(1)}`);
  };

  for (let p = 1; p <= passes; p++) {
    const z = (finalZ / passes) * p;
    body.push(`(Block-name: Cutout_Pass_${p})`);
    body.push(`( === PASS ${p}/${passes} Z=${z.toFixed(4)}mm === )`);
    body.push(`G0 X${xRight.toFixed(4)} Y${yBottom.toFixed(4)}`);
    body.push(`G1 Z${z.toFixed(4)} F${fz.toFixed(1)}`);
    emitSeg(xRight, yBottom, xLeft, yBottom, z, bottomTabs, "Bottom");
    emitSeg(xLeft, yBottom, xLeft, yTop, z, leftTabs, "Left");
    emitSeg(xLeft, yTop, xRight, yTop, z, topTabs, "Top");
    emitSeg(xRight, yTop, xRight, yBottom, z, rightTabs, "Right");
    body.push(`G0 Z${cfg.machine.safe_z_mm.toFixed(3)}`);

    for (const yd of hDivs) {
      body.push(`G0 X${(xRight - 4).toFixed(4)} Y${yd.toFixed(4)}`);
      body.push(`G1 Z${z.toFixed(4)} F${fz.toFixed(1)}`);
      emitSeg(xRight - 4, yd, xLeft + 4, yd, z, [[xMid, yd]], "HDiv");
      body.push(`G0 Z${cfg.machine.safe_z_mm.toFixed(3)}`);
    }
    for (const xd of vDivs) {
      body.push(`G0 X${xd.toFixed(4)} Y${(yBottom + 4).toFixed(4)}`);
      body.push(`G1 Z${z.toFixed(4)} F${fz.toFixed(1)}`);
      emitSeg(xd, yBottom + 4, xd, yTop - 4, z, [[xd, yMid]], "VDiv");
      body.push(`G0 Z${cfg.machine.safe_z_mm.toFixed(3)}`);
    }

    // Also cut out EVERY free Board Clone (Copy & Paste Board!) with holding tabs!
    const clones = cfg.staging.copper_edits?.board_clones || [];
    const toolRad = cfg.cutout.tool_diameter_mm / 2;
    const origW = plan.work_bbox[2] - plan.work_bbox[0];
    const origH = plan.work_bbox[3] - plan.work_bbox[1];
    const bcx = (plan.work_bbox[0] + plan.work_bbox[2]) / 2;
    const bcy = (plan.work_bbox[1] + plan.work_bbox[3]) / 2;
    clones.forEach((bc, ci) => {
      const rot90 = Math.abs((((bc.rotation_deg || 0) % 180) + 180) % 180 - 90) < 1;
      const cw = rot90 ? origH : origW;
      const ch = rot90 ? origW : origH;
      const cx = bcx + bc.offset_x_mm;
      const cy = bcy + bc.offset_y_mm;
      const clL = cx - cw / 2 - toolRad;
      const clR = cx + cw / 2 + toolRad;
      const clB = cy - ch / 2 - toolRad;
      const clT = cy + ch / 2 + toolRad;
      body.push(`(Block-name: Clone_${ci + 1}_Cutout_Pass_${p})`);
      body.push(`G0 X${clR.toFixed(4)} Y${clB.toFixed(4)}`);
      body.push(`G1 Z${z.toFixed(4)} F${fz.toFixed(1)}`);
      emitSeg(clR, clB, clL, clB, z, [[cx, clB]], `Clone${ci + 1}_Bottom`);
      emitSeg(clL, clB, clL, clT, z, [[clL, cy]], `Clone${ci + 1}_Left`);
      emitSeg(clL, clT, clR, clT, z, [[cx, clT]], `Clone${ci + 1}_Top`);
      emitSeg(clR, clT, clR, clB, z, [[clR, cy]], `Clone${ci + 1}_Right`);
      body.push(`G0 Z${cfg.machine.safe_z_mm.toFixed(3)}`);
    });
  }

  return wrapProgram(
    `04_Board_Cutout_${cfg.cutout.tool_diameter_mm}mm_EndMill.nc`,
    `Tabbed Cutout | ${passes} Passes to Z=${finalZ}mm`,
    body,
    cfg.machine
  );
}

/** PCB TraceMill-style Problem Finder: flags inter-net pad clearances narrower than V-bit effective cut width. */
function detectClearanceProblems(pads: PadOverlay[], minClearanceMm: number, layer: string): ClearanceProblem[] {
  const problems: ClearanceProblem[] = [];
  const limit = 25;
  for (let i = 0; i < pads.length && problems.length < limit; i++) {
    const a = pads[i];
    if (a.deleted) continue;
    const ra = Math.min(a.w, a.h) / 2;
    for (let j = i + 1; j < pads.length && problems.length < limit; j++) {
      const b = pads[j];
      if (b.deleted) continue;
      if (a.net && b.net && a.net === b.net) continue;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const rb = Math.min(b.w, b.h) / 2;
      const gap = dist - ra - rb;
      if (gap < minClearanceMm) {
        problems.push({
          x: Number(((a.x + b.x) / 2).toFixed(3)),
          y: Number(((a.y + b.y) / 2).toFixed(3)),
          gap_mm: Number(gap.toFixed(3)),
          net_a: a.net || `${a.ref}.${a.pad}`,
          net_b: b.net || `${b.ref}.${b.pad}`,
          layer,
        });
      }
    }
  }
  return problems;
}

export function createBrowserProject(fileName: string, rawText: string): BrowserProject {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".nc") || lower.endsWith(".gcode") || lower.endsWith(".tap") || lower.endsWith(".ngc")) {
    return createBrowserProjectFromGcode(fileName, rawText);
  }
  const rawBoard = parseKicadPcbText(rawText, fileName);
  return {
    id: `local_${Math.random().toString(36).slice(2, 10)}`,
    rawText,
    rawBoard,
    config: createDefaultConfig(),
    heightmap: null,
    files: {},
    face1Blocks: [],
    face2Blocks: [],
    lastResponse: null,
  };
}

export function createBrowserProjectFromGcode(fileName: string, rawText: string): BrowserProject {
  const imported = parseRawGcodeToBlocks(fileName, rawText);
  const [x0, y0, x1, y1] = imported.bbox;
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const cfg = createDefaultConfig();
  cfg.milling.z_work_mm = imported.cutZ;
  cfg.milling.feed_xy_mm_min = imported.feedXY;
  cfg.placement = {
    rotation_deg: 0,
    mirror_x: false,
    mirror_y: false,
    anchor: "custom",
    custom_x_mm: Number(x0.toFixed(3)),
    custom_y_mm: Number(y0.toFixed(3)),
  };
  const rawBoard: RawBoardData = {
    fileName,
    minX: x0,
    minY: y0,
    maxX: x1,
    maxY: y1,
    width: w,
    height: h,
    footprintCount: imported.blocks.length,
    perimeterNets: [],
    pads: [],
    tracks: [],
    vias: [],
    drillHistogram: {},
  };
  return {
    id: `gcode_${Math.random().toString(36).slice(2, 10)}`,
    rawText,
    rawBoard,
    importedGcode: imported,
    config: cfg,
    heightmap: null,
    files: {},
    face1Blocks: [],
    face2Blocks: [],
    lastResponse: null,
  };
}

function generateImportedGcodeProject(proj: BrowserProject, cfg: JobConfig): GenerateResponse {
  proj.config = cfg;
  const imp = proj.importedGcode!;
  const pl = cfg.placement || defaultPlacement();
  const [ix0, iy0, ix1, iy1] = imp.bbox;
  const origW = Math.max(1, ix1 - ix0);
  const origH = Math.max(1, iy1 - iy0);
  const origCx = (ix0 + ix1) / 2;
  const origCy = (iy0 + iy1) / 2;

  const rotRad = ((pl.rotation_deg || 0) * Math.PI) / 180;
  const cosR = Math.cos(rotRad), sinR = Math.sin(rotRad);
  const effW = Math.abs(origW * cosR) + Math.abs(origH * sinR);
  const effH = Math.abs(origW * sinR) + Math.abs(origH * cosR);

  const plan = computePlan(effW, effH, cfg);
  const [wx0, wy0, wx1, wy1] = plan.work_bbox;
  const targetCx = (wx0 + wx1) / 2;
  const targetCy = (wy0 + wy1) / 2;

  const xfPt = (px: number, py: number): [number, number] => {
    let lx = px - origCx;
    let ly = py - origCy;
    if (pl.mirror_x) lx = -lx;
    if (pl.mirror_y) ly = -ly;
    let cx = targetCx + lx * cosR - ly * sinR;
    let cy = targetCy + lx * sinR + ly * cosR;
    if (cfg.orient.enabled) {
      const tf = solveOrient(cfg.orient);
      const nx = cx * tf.cosA - cy * tf.sinA + tf.tx;
      const ny = cx * tf.sinA + cy * tf.cosA + tf.ty;
      cx = nx; cy = ny;
    }
    return [Number(cx.toFixed(4)), Number(cy.toFixed(4))];
  };

  let mappedBlocks: PreviewBlock[] = imp.blocks.map((b) => {
    const pts = b.points.map(([x, y]) => xfPt(x, y));
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return { ...b, points: pts, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  });
  if (cfg.milling.optimize_tsp) mappedBlocks = optimizeTsp(mappedBlocks);
  mappedBlocks = applyBlockEdits(mappedBlocks, cfg);

  const drills: Array<[number, number, number]> = imp.drills.map((d) => {
    const [dx, dy] = xfPt(d.x, d.y);
    return [dx, dy, d.drill_mm];
  });

  const outName = imp.fileName.endsWith(".nc") ? imp.fileName : `${imp.fileName}.nc`;
  const files: Record<string, string> = {};
  files[outName] = blocksToGcode(
    mappedBlocks,
    cfg,
    cfg.milling.z_work_mm,
    outName,
    `Edited/Transformed G-Code [Rot ${pl.rotation_deg || 0}deg]`
  );
  if (drills.length > 0) {
    const drillBody: string[] = [];
    for (let i = 0; i < drills.length; i++) {
      const [dx, dy] = drills[i];
      drillBody.push(`(Block-name: Drill_${String(i + 1).padStart(3, "0")})`);
      drillBody.push(`G0 X${dx.toFixed(4)} Y${dy.toFixed(4)}`);
      drillBody.push(`G1 Z${cfg.milling.drill_depth_mm.toFixed(3)} F${cfg.milling.drill_feed_mm_min.toFixed(1)}`);
      drillBody.push(`G0 Z${cfg.machine.retract_z_mm.toFixed(3)}`);
    }
    files["Imported_Drills.nc"] = wrapProgram("Imported_Drills.nc", "Transformed Drills", drillBody, cfg.machine);
  }
  if (cfg.autolevel.enabled && proj.heightmap) {
    for (const k of Object.keys(files)) {
      files[k] = applyBilinearAutolevel(files[k], proj.heightmap, cfg.autolevel.max_segment_mm);
    }
  }
  proj.files = files;
  proj.face1Blocks = mappedBlocks;
  proj.face2Blocks = [];

  const [sxMin, syMin, sxMax, syMax] = getStockRect(cfg.machine);
  const issues: PreflightIssue[] = [];
  if (wx0 < sxMin - 0.5 || wx1 > sxMax + 0.5 || wy0 < syMin - 0.5 || wy1 > syMax + 0.5) {
    issues.push({ severity: "warning", code: "OUT_OF_BOUNDS", message: "G-Code exceeds current stock rectangle — adjust placement or stock size." });
  }

  const response: GenerateResponse = {
    project_id: proj.id,
    board: {
      file_name: imp.fileName,
      width_mm: Number(effW.toFixed(3)),
      height_mm: Number(effH.toFixed(3)),
      footprint_count: mappedBlocks.length,
      perimeter_nets: [],
      drill_histogram: {},
      pads: [],
    },
    plan,
    preflight: {
      ok: true,
      issues,
      max_drill_offset_mm: 0,
      min_screw_clearance_mm: plan.min_screw_clearance_mm,
      perimeter_nets_verified: [],
      drc_error_count: 0,
    },
    upgrade_stats: { pads_upgraded: 0, tracks_upgraded: 0, zones_upgraded: 0 },
    generated_files: Object.keys(files).sort(),
    preview: {
      face1_blocks: mappedBlocks,
      face2_blocks: [],
      drill_points_face1: drills.map(([x, y]) => [x, y] as [number, number]),
      pad_overlays_face1: [],
      pad_overlays_face2: [],
      copper_tracks_face1: [],
      copper_tracks_face2: [],
      clearance_problems: [],
    },
  };
  proj.lastResponse = response;
  return response;
}

export function generateBrowserProject(proj: BrowserProject, cfg: JobConfig): GenerateResponse {
  if (proj.importedGcode) {
    return generateImportedGcodeProject(proj, cfg);
  }
  proj.config = cfg;
  const src = proj.rawBoard;
  const pl = cfg.placement || defaultPlacement();

  // 1. Upgrade pads & tracks
  let padsUpgraded = 0;
  let tracksUpgraded = 0;
  const compiledRules = cfg.upgrade.pad_rules.map((r) => ({ re: new RegExp(r.match_pattern, "i"), rule: r }));
  const basePads: RawPad[] = src.pads.map((p) => {
    if (!cfg.upgrade.enabled || p.padType !== "thru_hole") return { ...p };
    const matched = compiledRules.find((cr) => cr.re.test(p.footprintLibId) || cr.re.test(p.footprintRef));
    if (!matched) return { ...p };
    padsUpgraded++;
    return { ...p, sizeX: matched.rule.pad_w_mm, sizeY: matched.rule.pad_h_mm, drill: matched.rule.drill_mm };
  });
  const baseTracks: RawTrack[] = src.tracks.map((t) => {
    if (cfg.upgrade.enabled && cfg.upgrade.min_track_width_mm && t.width < cfg.upgrade.min_track_width_mm) {
      tracksUpgraded++;
      return { ...t, width: cfg.upgrade.min_track_width_mm };
    }
    return { ...t };
  });

  // 2. Panelize (rows x cols)
  const rawPanelW = src.width * cfg.panel.cols + cfg.panel.gap_mm * (cfg.panel.cols - 1);
  const rawPanelH = src.height * cfg.panel.rows + cfg.panel.gap_mm * (cfg.panel.rows - 1);
  const stepX = src.width + cfg.panel.gap_mm;
  const stepY = src.height + cfg.panel.gap_mm;

  const panelPads: RawPad[] = [];
  const panelTracks: RawTrack[] = [];
  const panelVias: Array<{ x: number; y: number; size: number; drill: number; netName: string }> = [];
  for (let r = 0; r < cfg.panel.rows; r++) {
    for (let c = 0; c < cfg.panel.cols; c++) {
      const dx = c * stepX, dy = r * stepY;
      const suffix = r === 0 && c === 0 ? "" : `_${r + 1}_${c + 1}`;
      for (const p of basePads) panelPads.push({ ...p, footprintRef: p.footprintRef + suffix, absX: p.absX + dx, absY: p.absY + dy });
      for (const t of baseTracks) panelTracks.push({ ...t, x1: t.x1 + dx, y1: t.y1 + dy, x2: t.x2 + dx, y2: t.y2 + dy });
      for (const v of src.vias) panelVias.push({ ...v, x: v.x + dx, y: v.y + dy });
    }
  }

  // 3. Board Rotation (0..360°) & Effective Rotated Bounding Box
  const rotDeg = pl.rotation_deg || 0;
  const rotRad = (rotDeg * Math.PI) / 180;
  const cosR = Math.cos(rotRad), sinR = Math.sin(rotRad);
  const effW = Math.abs(rawPanelW * cosR) + Math.abs(rawPanelH * sinR);
  const effH = Math.abs(rawPanelW * sinR) + Math.abs(rawPanelH * cosR);

  const plan = computePlan(effW, effH, cfg);
  const [wx0, wy0, wx1, wy1] = plan.work_bbox;
  const boardCenterX = (wx0 + wx1) / 2;
  const boardCenterY = (wy0 + wy1) / 2;

  const mapPoint = (kicadX: number, kicadY: number, face: "face1" | "face2"): [number, number] => {
    // Centered local coordinates in mm (+Y up)
    let lx = kicadX - src.minX - rawPanelW / 2;
    let ly = rawPanelH / 2 - (kicadY - src.minY);
    // Apply board rotation
    let rx = lx * cosR - ly * sinR;
    let ry = lx * sinR + ly * cosR;
    // Mirror X for Face 1 (Bottom Copper) + user Mirror X/Y
    const mirrorX = (face === "face1") !== !!pl.mirror_x;
    if (mirrorX) rx = -rx;
    if (pl.mirror_y) ry = -ry;

    let cx = boardCenterX + rx;
    let cy = boardCenterY + ry;
    if (face === "face2") {
      cx += cfg.offsets.face2_shift_x_mm;
      cy += cfg.offsets.face2_shift_y_mm;
    }
    if (cfg.orient.enabled && (cfg.orient.apply_to_face === face || cfg.orient.apply_to_face === "both")) {
      const tf = solveOrient(cfg.orient);
      const nx = cx * tf.cosA - cy * tf.sinA + tf.tx;
      const ny = cx * tf.sinA + cy * tf.cosA + tf.ty;
      return [Number(nx.toFixed(4)), Number(ny.toFixed(4))];
    }
    return [Number(cx.toFixed(4)), Number(cy.toFixed(4))];
  };

  // 4. Boolean Union Multi-Pass Isolation + Realistic Copper Overlays
  const effDia = Math.max(
    cfg.milling.mill_diameter_mm,
    calcVbitEffectiveWidth(cfg.milling.vbit_tip_mm ?? 0.1, cfg.milling.vbit_angle_deg ?? 30, cfg.milling.z_work_mm)
  );
  const drillEdits = cfg.staging.drill_edits || { deleted_indices: [], added_drills: [], diameter_overrides: {} };
  const deletedDrillSet = new Set(drillEdits.deleted_indices);
  const copperEdits = cfg.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
  const deletedTrackSet = new Set(copperEdits.deleted_track_indices);

  const buildLayer = (layerName: "B.Cu" | "F.Cu", face: "face1" | "face2") => {
    const passes = Math.max(1, Math.min(5, Math.round(cfg.milling.passes ?? 1)));
    const overlapFrac = Math.min(0.8, Math.max(0, (cfg.milling.overlap_pct ?? 20) / 100));
    const stepover = effDia * (1 - overlapFrac);
    const blocks: PreviewBlock[] = [];
    const padOverlays: PadOverlay[] = [];
    const trackOverlays: CopperTrackOverlay[] = [];
    const nccKeepoutPolys: Poly[] = [];
    const nccCfg = cfg.milling.ncc_clearing;
    const nccExpandR = nccCfg?.enabled ? nccCfg.tool_diameter_mm / 2 + (nccCfg.clearance_margin_mm ?? 0.25) : 0;

    let pthCounter = 0;
    for (const p of panelPads) {
      const isPth = p.drill > 0;
      const pIdx = isPth ? pthCounter++ : -1;
      const onLayer = p.padType === "thru_hole" || p.layers.some((l) => l === layerName || l === "*.Cu");
      if (!onLayer) continue;
      const [cx, cy] = mapPoint(p.absX, p.absY, face);
      const effAngle = ((face === "face1") !== !!pl.mirror_x ? -1 : 1) * (p.angleDeg + rotDeg);
      const drillVal = pIdx >= 0 && drillEdits.diameter_overrides[pIdx] ? drillEdits.diameter_overrides[pIdx] : p.drill;
      padOverlays.push({
        index: pIdx,
        ref: p.footprintRef,
        pad: p.padNumber,
        net: p.netName,
        x: cx,
        y: cy,
        w: p.sizeX,
        h: p.sizeY,
        drill: drillVal,
        shape: p.shape,
        angle: effAngle,
        deleted: pIdx >= 0 && deletedDrillSet.has(pIdx),
      });
    }

    let trkCounter = 0;
    for (const t of panelTracks) {
      if (t.layer !== layerName) continue;
      const tIdx = trkCounter++;
      const [x1, y1] = mapPoint(t.x1, t.y1, face);
      const [x2, y2] = mapPoint(t.x2, t.y2, face);
      const extraW = copperEdits.widened_tracks[tIdx] ?? 0;
      trackOverlays.push({
        index: tIdx,
        x1,
        y1,
        x2,
        y2,
        width: Number((t.width + extraW).toFixed(3)),
        net: t.netName,
        deleted: face === "face1" && deletedTrackSet.has(tIdx),
      });
    }

    // Add user-drawn custom copper traces directly in CNC coords!
    for (const ct of copperEdits.added_tracks) {
      if (ct.face !== face) continue;
      trackOverlays.push({
        index: -1,
        x1: ct.x1,
        y1: ct.y1,
        x2: ct.x2,
        y2: ct.y2,
        width: ct.width_mm,
        net: ct.net,
        custom: true,
      });
    }

    // Add user-placed custom copper pads (circle/rect/oval + optional drill)
    for (const cp of copperEdits.added_pads || []) {
      if (cp.face !== face) continue;
      padOverlays.push({
        index: -1,
        ref: "CUSTOM",
        pad: cp.id.slice(-3),
        net: cp.net,
        x: cp.x,
        y: cp.y,
        w: cp.w_mm,
        h: cp.h_mm,
        drill: cp.drill_mm,
        shape: cp.shape,
        angle: 0,
      });
    }

    // Duplicate ENTIRE board pads & tracks for each free Board Clone (Copy & Paste Board!)
    const boardClones = copperEdits.board_clones || [];
    if (boardClones.length > 0) {
      const basePadsSnap = [...padOverlays];
      const baseTracksSnap = [...trackOverlays];
      for (const bc of boardClones) {
        const bRad = ((bc.rotation_deg || 0) * Math.PI) / 180;
        const cB = Math.cos(bRad), sB = Math.sin(bRad);
        const clonePt = (x: number, y: number): [number, number] => {
          const rx = x - boardCenterX, ry = y - boardCenterY;
          return [
            Number((boardCenterX + rx * cB - ry * sB + bc.offset_x_mm).toFixed(4)),
            Number((boardCenterY + rx * sB + ry * cB + bc.offset_y_mm).toFixed(4)),
          ];
        };
        for (const bp of basePadsSnap) {
          if (bp.deleted) continue;
          const [nx, ny] = clonePt(bp.x, bp.y);
          padOverlays.push({ ...bp, index: -1, ref: `${bp.ref}_CP`, x: nx, y: ny, angle: bp.angle + (bc.rotation_deg || 0) });
        }
        for (const bt of baseTracksSnap) {
          if (bt.deleted) continue;
          const [nx1, ny1] = clonePt(bt.x1, bt.y1);
          const [nx2, ny2] = clonePt(bt.x2, bt.y2);
          trackOverlays.push({ ...bt, index: -1, x1: nx1, y1: ny1, x2: nx2, y2: ny2 });
        }
      }
    }

    const faceZones = (copperEdits.added_zones || []).filter((z) => z.face === face);
    const faceWipes = (copperEdits.wipe_areas || []).filter((w) => w.face === face);

    const needKeepout = (nccCfg?.enabled || faceWipes.some((w) => !w.clear_all_copper)) && face === "face1";
    const keepoutR = nccCfg?.enabled ? nccExpandR : 0.6;
    if (needKeepout) {
      for (const po of padOverlays) {
        if (po.deleted) continue;
        nccKeepoutPolys.push(makeCirclePoly(po.x, po.y, Math.max(po.w, po.h) / 2 + keepoutR));
      }
      for (const tr of trackOverlays) {
        if (tr.deleted) continue;
        nccKeepoutPolys.push(makeCapsulePoly(tr.x1, tr.y1, tr.x2, tr.y2, tr.width / 2 + keepoutR));
      }
      for (const z of faceZones) {
        const zx0 = Math.min(z.x1, z.x2) - keepoutR, zy0 = Math.min(z.y1, z.y2) - keepoutR;
        const zx1 = Math.max(z.x1, z.x2) + keepoutR, zy1 = Math.max(z.y1, z.y2) + keepoutR;
        nccKeepoutPolys.push([[[zx0, zy0], [zx1, zy0], [zx1, zy1], [zx0, zy1], [zx0, zy0]]]);
      }
    }

    // Build full-wipe subtraction polygons if user wiped all copper in specific regions
    const hardWipePolys: Poly[] = faceWipes
      .filter((w) => w.clear_all_copper)
      .map((w) => {
        const wxA = Math.min(w.x1, w.x2), wyA = Math.min(w.y1, w.y2);
        const wxB = Math.max(w.x1, w.x2), wyB = Math.max(w.y1, w.y2);
        return [[[wxA, wyA], [wxB, wyA], [wxB, wyB], [wxA, wyB], [wxA, wyA]]] as Poly;
      });

    for (let passIdx = 0; passIdx < passes; passIdx++) {
      const toolR = effDia / 2 + passIdx * stepover;
      const netPolys = new Map<string, Poly[]>();
      const addPoly = (net: string, poly: Poly) => {
        const key = net || `__unconnected_${Math.random()}`;
        const list = netPolys.get(key) || [];
        list.push(poly);
        netPolys.set(key, list);
      };

      for (const po of padOverlays) {
        if (po.deleted) continue;
        if (po.shape === "rect" || po.shape === "roundrect") {
          addPoly(po.net, makeRectPoly(po.x, po.y, po.w + toolR * 2, po.h + toolR * 2, po.angle));
        } else if (po.shape === "oval") {
          addPoly(po.net, makeOvalPoly(po.x, po.y, po.w + toolR * 2, po.h + toolR * 2, po.angle));
        } else {
          addPoly(po.net, makeCirclePoly(po.x, po.y, Math.max(po.w, po.h) / 2 + toolR));
        }
      }

      for (const v of panelVias) {
        const [cx, cy] = mapPoint(v.x, v.y, face);
        addPoly(v.netName, makeCirclePoly(cx, cy, v.size / 2 + toolR));
      }

      for (const tr of trackOverlays) {
        if (tr.deleted) continue;
        addPoly(tr.net, makeCapsulePoly(tr.x1, tr.y1, tr.x2, tr.y2, tr.width / 2 + toolR));
      }

      // Solid user-drawn Copper Zones / Pours
      for (const z of faceZones) {
        const zx0 = Math.min(z.x1, z.x2) - toolR, zy0 = Math.min(z.y1, z.y2) - toolR;
        const zx1 = Math.max(z.x1, z.x2) + toolR, zy1 = Math.max(z.y1, z.y2) + toolR;
        addPoly(z.net, [[[zx0, zy0], [zx1, zy0], [zx1, zy1], [zx0, zy1], [zx0, zy0]]]);
      }

      for (const [, polys] of netPolys.entries()) {
        if (polys.length === 0) continue;
        let merged: ReturnType<typeof polygonClipping.union>;
        try {
          merged = polys.length === 1 ? [polys[0]] : polygonClipping.union(polys[0], ...polys.slice(1));
          if (hardWipePolys.length > 0 && merged.length > 0) {
            merged = polygonClipping.difference(merged, ...hardWipePolys);
          }
        } catch {
          merged = polys;
        }
        for (const poly of merged) {
          for (const ring of poly) {
            if (ring.length < 3) continue;
            const pts: [number, number][] = ring.map(([x, y]) => [Number(x.toFixed(4)), Number(y.toFixed(4))]);
            const xs = pts.map((pt) => pt[0]);
            const ys = pts.map((pt) => pt[1]);
            blocks.push({
              id: blocks.length,
              name: passes > 1 ? `P${passIdx + 1}_Contour_${String(blocks.length).padStart(3, "0")}` : `Contour_${String(blocks.length).padStart(3, "0")}`,
              enabled: true,
              bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
              points: pts,
            });
          }
        }
      }
    }

    const ordered = cfg.milling.optimize_tsp && blocks.length > 1 ? optimizeTsp(blocks) : blocks;

    // Append Ctrl+C / Ctrl+V pasted / cloned contour blocks AFTER TSP so they preserve their exact ID & name!
    for (const cb of copperEdits.cloned_blocks || []) {
      if (cb.face !== face || cb.points.length < 2) continue;
      const xs = cb.points.map((pt) => pt[0]);
      const ys = cb.points.map((pt) => pt[1]);
      ordered.push({
        id: cb.id,
        name: cb.name,
        enabled: true,
        bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
        points: cb.points,
      });
    }

    let edited = face === "face1" ? applyBlockEdits(ordered, cfg) : ordered;
    const faceCuts = copperEdits.scissors_cuts.filter((sc) => sc.face === face);
    if (faceCuts.length > 0) {
      edited = applyScissorsCuts(edited, faceCuts);
    }
    const nccBlocks: PreviewBlock[] = [];
    if (nccCfg?.enabled && face === "face1") {
      nccBlocks.push(
        ...generateNccRubOutBlocks(
          plan.work_bbox,
          nccKeepoutPolys,
          nccCfg.tool_diameter_mm,
          nccCfg.overlap_pct,
          nccCfg.angle_deg
        )
      );
    }
    if (faceWipes.length > 0 && face === "face1") {
      nccBlocks.push(...generateSelectiveWipeBlocks(faceWipes, nccKeepoutPolys, 25));
    }
    return { blocks: edited, padOverlays, trackOverlays, nccBlocks };
  };

  const layer1 = buildLayer("B.Cu", "face1");
  const layer2 = buildLayer("F.Cu", "face2");
  proj.face1Blocks = layer1.blocks;
  proj.face2Blocks = layer2.blocks;

  // 5. Build all G-code files
  const files: Record<string, string> = {};
  files[`00_Fixing_2_Screws_Centerline_${cfg.machine.screw_diameter_mm}mm.nc`] = generateScrewsGcode(plan, cfg.machine);
  files["00_Fixing_2_Screws_Centerline_15mm_From_Edge.nc"] = generateScrewsGcode(plan, cfg.machine, cfg.machine.screw_alt_margin_mm);

  const maybeWarp = (gcode: string) =>
    cfg.autolevel.enabled && proj.heightmap ? applyBilinearAutolevel(gcode, proj.heightmap, cfg.autolevel.max_segment_mm) : gcode;

  files["01_Face1_Bottom_Copper_Isolation.nc"] = maybeWarp(
    blocksToGcode(layer1.blocks, cfg, cfg.milling.z_work_mm, "01_Face1_Bottom_Copper_Isolation.nc", `Bottom Copper Isolation [${cfg.milling.passes ?? 1} pass | Rot ${rotDeg}deg]`)
  );
  if (cfg.milling.generate_deepcut) {
    files[`01_Face1_Bottom_Copper_DeepCut_${cfg.milling.deepcut_z_mm.toFixed(2)}mm.nc`] = maybeWarp(
      blocksToGcode(layer1.blocks, cfg, cfg.milling.deepcut_z_mm, "01_Face1_DeepCut.nc", `Bottom Copper DeepCut Z=${cfg.milling.deepcut_z_mm}mm`)
    );
  }
  files["02_Face2_Top_Copper_Isolation.nc"] = maybeWarp(
    blocksToGcode(layer2.blocks, cfg, cfg.milling.z_work_mm, "02_Face2_Top_Copper_Isolation.nc", `Top Copper Isolation [Rot ${rotDeg}deg]`)
  );
  if (cfg.milling.generate_deepcut) {
    files[`02_Face2_Top_Copper_DeepCut_${cfg.milling.deepcut_z_mm.toFixed(2)}mm.nc`] = maybeWarp(
      blocksToGcode(layer2.blocks, cfg, cfg.milling.deepcut_z_mm, "02_Face2_DeepCut.nc", `Top Copper DeepCut Z=${cfg.milling.deepcut_z_mm}mm`)
    );
  }
  if (layer1.nccBlocks.length > 0) {
    files["05_Copper_Clearing_NCC_RubOut.nc"] = maybeWarp(
      blocksToGcode(
        layer1.nccBlocks,
        cfg,
        cfg.milling.z_work_mm,
        "05_Copper_Clearing_NCC_RubOut.nc",
        `Non-Copper Clearing Rub-Out [Tool ${cfg.milling.ncc_clearing?.tool_diameter_mm ?? 0.8}mm | ${cfg.milling.ncc_clearing?.angle_deg ?? 45}deg]`
      )
    );
  }

  // Drills (with interactive delete / override / add!)
  const pthPads = panelPads.filter((p) => p.drill > 0);
  const drillGroups = new Map<string, [number, number][]>();
  const drillPtsF1: [number, number][] = [];
  const drillPtsF2: [number, number][] = [];

  pthPads.forEach((p, idx) => {
    if (deletedDrillSet.has(idx)) return;
    const pt1 = mapPoint(p.absX, p.absY, "face1");
    const pt2 = mapPoint(p.absX, p.absY, "face2");
    drillPtsF1.push(pt1);
    drillPtsF2.push(pt2);
    const effDrill = drillEdits.diameter_overrides[idx] ?? p.drill;
    const dk = `${effDrill.toFixed(2)}mm`;
    (drillGroups.get(dk) || (drillGroups.set(dk, []), drillGroups.get(dk)!)).push(pt1);
  });

  for (const v of panelVias) {
    if (v.drill <= 0) continue;
    const pt1 = mapPoint(v.x, v.y, "face1");
    const pt2 = mapPoint(v.x, v.y, "face2");
    drillPtsF1.push(pt1);
    drillPtsF2.push(pt2);
    const dk = `${v.drill.toFixed(2)}mm`;
    (drillGroups.get(dk) || (drillGroups.set(dk, []), drillGroups.get(dk)!)).push(pt1);
  }

  for (const customD of drillEdits.added_drills) {
    const pt1: [number, number] = [customD.x, customD.y];
    const pt2: [number, number] = [2 * plan.flip_axis_x - customD.x, customD.y];
    drillPtsF1.push(pt1);
    drillPtsF2.push(pt2);
    const dk = `${customD.drill_mm.toFixed(2)}mm`;
    (drillGroups.get(dk) || (drillGroups.set(dk, []), drillGroups.get(dk)!)).push(pt1);
  }

  // Include drills from user-added custom copper pads (if drill_mm > 0)
  for (const cp of copperEdits.added_pads || []) {
    if (cp.drill_mm <= 0) continue;
    const pt1: [number, number] = [cp.x, cp.y];
    const pt2: [number, number] = [2 * plan.flip_axis_x - cp.x, cp.y];
    drillPtsF1.push(pt1);
    drillPtsF2.push(pt2);
    const dk = `${cp.drill_mm.toFixed(2)}mm`;
    (drillGroups.get(dk) || (drillGroups.set(dk, []), drillGroups.get(dk)!)).push(pt1);
  }

  // Duplicate drills for each free Board Clone (Copy & Paste Board!)
  if ((copperEdits.board_clones || []).length > 0) {
    const baseDrills = [...drillPtsF1];
    for (const bc of copperEdits.board_clones || []) {
      const bRad = ((bc.rotation_deg || 0) * Math.PI) / 180;
      const cB = Math.cos(bRad), sB = Math.sin(bRad);
      for (const [ox, oy] of baseDrills) {
        const rx = ox - boardCenterX, ry = oy - boardCenterY;
        const nx = Number((boardCenterX + rx * cB - ry * sB + bc.offset_x_mm).toFixed(4));
        const ny = Number((boardCenterY + rx * sB + ry * cB + bc.offset_y_mm).toFixed(4));
        drillPtsF1.push([nx, ny]);
        drillPtsF2.push([Number((2 * plan.flip_axis_x - nx).toFixed(4)), ny]);
      }
    }
  }

  const emitDrills = (pts: [number, number][], title: string, desc: string) => {
    const body: string[] = [];
    for (const [x, y] of pts) {
      body.push(`G0 X${x.toFixed(4)} Y${y.toFixed(4)}`);
      body.push(`G1 Z${cfg.milling.drill_depth_mm.toFixed(3)} F${cfg.milling.drill_feed_mm_min.toFixed(1)}`);
      body.push(`G0 Z${cfg.machine.safe_z_mm.toFixed(3)}`);
    }
    return wrapProgram(title, desc, body, cfg.machine);
  };

  files["03_ThroughHole_Drills_Unified_Face1_Setup.nc"] = emitDrills(drillPtsF1, "03_ThroughHole_Drills_Unified_Face1_Setup.nc", `${drillPtsF1.length} Holes aligned to Face 1`);
  files["03_ThroughHole_Drills_Unified_Face2_Setup.nc"] = emitDrills(drillPtsF2, "03_ThroughHole_Drills_Unified_Face2_Setup.nc", `${drillPtsF2.length} Holes aligned to Face 2`);

  let toolIdx = 1;
  for (const [dia, pts] of Array.from(drillGroups.entries()).sort()) {
    if (cfg.staging.generate_drills_by_size) {
      files[`Drills_By_Size/Drill_Tool_${String(toolIdx).padStart(2, "0")}_${dia}_${pts.length}Holes.nc`] = emitDrills(pts, `Drill_${dia}`, `Tool ${toolIdx} [${dia}]`);
    }
    if (cfg.staging.generate_staged_drills) {
      files[`Drills_Staged_Phases/Stage_${String(toolIdx).padStart(2, "0")}_Drills_${dia}_${pts.length}Holes.nc`] = emitDrills(pts, `Stage_${toolIdx}_${dia}`, `Stage ${toolIdx} [${dia}]`);
    }
    toolIdx++;
  }

  if (cfg.staging.generate_staged_drills && drillPtsF1.length > 0) {
    let best = drillPtsF1[0];
    if (cfg.staging.test_hole_xy) {
      const [tx, ty] = cfg.staging.test_hole_xy;
      best = drillPtsF1.reduce((a, b) => (Math.hypot(b[0] - tx, b[1] - ty) < Math.hypot(a[0] - tx, a[1] - ty) ? b : a), best);
    }
    files["Drills_Staged_Phases/Stage_00_SINGLE_TEST_HOLE_Verify_Alignment.nc"] = emitDrills([best], "Stage_00_SINGLE_TEST_HOLE.nc", `Visual alignment check at [${best[0]}, ${best[1]}]`);
  }

  if (cfg.staging.generate_staged_milling && layer1.blocks.length > 0) {
    const bSpan = Math.max(wx1 - wx0, wy1 - wy0, 1);
    const phaseMap: Record<string, PreviewBlock[]> = {
      "Face1_Milling_Staged_Phases/Phase_01_Center_ICs_And_Fine_Pads.nc": [],
      "Face1_Milling_Staged_Phases/Phase_02_Right_Side_And_Terminals.nc": [],
      "Face1_Milling_Staged_Phases/Phase_03_Left_Side_And_Peripherals.nc": [],
      "Face1_Milling_Staged_Phases/Phase_04_Main_Perimeter_And_Power_Buses.nc": [],
    };
    for (const b of layer1.blocks) {
      if (!b.enabled || b.deleted) continue;
      const span = Math.max(b.bbox[2] - b.bbox[0], b.bbox[3] - b.bbox[1]);
      const cx = (b.bbox[0] + b.bbox[2]) / 2;
      const cy = (b.bbox[1] + b.bbox[3]) / 2;
      if (span > bSpan * 0.42) phaseMap["Face1_Milling_Staged_Phases/Phase_04_Main_Perimeter_And_Power_Buses.nc"].push(b);
      else if (Math.abs(cx - boardCenterX) < (wx1 - wx0) * 0.28 && Math.abs(cy - boardCenterY) < (wy1 - wy0) * 0.3) phaseMap["Face1_Milling_Staged_Phases/Phase_01_Center_ICs_And_Fine_Pads.nc"].push(b);
      else if (cx >= boardCenterX) phaseMap["Face1_Milling_Staged_Phases/Phase_02_Right_Side_And_Terminals.nc"].push(b);
      else phaseMap["Face1_Milling_Staged_Phases/Phase_03_Left_Side_And_Peripherals.nc"].push(b);
    }
    for (const [pname, pblocks] of Object.entries(phaseMap)) {
      if (pblocks.length > 0) files[pname] = blocksToGcode(pblocks, cfg, cfg.milling.z_work_mm, pname, `Staged Milling Phase [${pblocks.length} contours]`);
    }
  }

  if (cfg.cutout.enabled) files[`04_Board_Cutout_${cfg.cutout.tool_diameter_mm}mm_EndMill.nc`] = generateCutoutGcode(plan, cfg);
  files["project.k2g.json"] = JSON.stringify(cfg, null, 2);
  proj.files = files;

  // 6. Preflight safety check + Problem Finder
  const [sxMin, syMin, sxMax, syMax] = getStockRect(cfg.machine);
  const issues: PreflightIssue[] = [];
  if (plan.min_screw_clearance_mm < cfg.machine.screw_safe_clearance_mm) {
    issues.push({
      severity: "error",
      code: "SCREW_COLLISION",
      message: `Work envelope is within ${plan.min_screw_clearance_mm.toFixed(1)}mm of a fixing screw (min safe: ${cfg.machine.screw_safe_clearance_mm}mm).`,
    });
  }
  if (wx0 < sxMin - 0.5 || wx1 > sxMax + 0.5 || wy0 < syMin - 0.5 || wy1 > syMax + 0.5) {
    issues.push({ severity: "error", code: "OUT_OF_BOUNDS", message: "Board/Panel exceeds stock dimensions!" });
  }
  // Check every pasted Board Clone against stock bounds & fixing screws!
  const bClones = copperEdits.board_clones || [];
  bClones.forEach((bc, ci) => {
    const rot90 = Math.abs((((bc.rotation_deg || 0) % 180) + 180) % 180 - 90) < 1;
    const cw = rot90 ? wy1 - wy0 : wx1 - wx0;
    const ch = rot90 ? wx1 - wx0 : wy1 - wy0;
    const cx = boardCenterX + bc.offset_x_mm;
    const cy = boardCenterY + bc.offset_y_mm;
    const c0x = cx - cw / 2, c1x = cx + cw / 2, c0y = cy - ch / 2, c1y = cy + ch / 2;
    if (c0x < sxMin - 0.5 || c1x > sxMax + 0.5 || c0y < syMin - 0.5 || c1y > syMax + 0.5) {
      issues.push({ severity: "error", code: "CLONE_OUT_OF_BOUNDS", message: `Board Clone #${ci + 1} extends outside the copper stock bed!` });
    }
    for (const [sName, sp] of [["East", plan.screw_east], ["West", plan.screw_west]] as const) {
      const dx = Math.max(c0x - sp[0], 0, sp[0] - c1x);
      const dy = Math.max(c0y - sp[1], 0, sp[1] - c1y);
      const dist = Math.hypot(dx, dy);
      if (dist < cfg.machine.screw_safe_clearance_mm) {
        issues.push({ severity: "error", code: "CLONE_SCREW_COLLISION", message: `Board Clone #${ci + 1} is within ${dist.toFixed(1)}mm of ${sName} Screw!` });
      }
    }
  });

  const clearanceProblems = detectClearanceProblems(layer1.padOverlays, effDia, "B.Cu");
  if (clearanceProblems.length > 0) {
    issues.push({
      severity: "warning",
      code: "TIGHT_CLEARANCE",
      message: `${clearanceProblems.length} tight pad gap(s) narrower than V-bit width (${effDia.toFixed(2)}mm) — inspect red rings on canvas.`,
    });
  }

  const preflight: PreflightReport = {
    ok: !issues.some((i) => i.severity === "error"),
    issues,
    max_drill_offset_mm: 0.0,
    min_screw_clearance_mm: plan.min_screw_clearance_mm,
    perimeter_nets_verified: src.perimeterNets,
    drc_error_count: 0,
  };

  const boardOut: ParsedBoard = {
    file_name: src.fileName,
    width_mm: Number(effW.toFixed(3)),
    height_mm: Number(effH.toFixed(3)),
    footprint_count: src.footprintCount * cfg.panel.rows * cfg.panel.cols,
    perimeter_nets: src.perimeterNets,
    drill_histogram: src.drillHistogram,
    pads: panelPads.map((p) => ({
      footprint_ref: p.footprintRef,
      pad_number: p.padNumber,
      abs_x_mm: p.absX,
      abs_y_mm: p.absY,
      drill_mm: p.drill,
      net_name: p.netName,
    })),
  };

  const response: GenerateResponse = {
    project_id: proj.id,
    board: boardOut,
    plan,
    preflight,
    upgrade_stats: { pads_upgraded: padsUpgraded, tracks_upgraded: tracksUpgraded, zones_upgraded: 0 },
    generated_files: Object.keys(files).sort(),
    preview: {
      face1_blocks: layer1.blocks,
      face2_blocks: layer2.blocks,
      drill_points_face1: drillPtsF1,
      pad_overlays_face1: layer1.padOverlays,
      pad_overlays_face2: layer2.padOverlays,
      copper_tracks_face1: layer1.trackOverlays,
      copper_tracks_face2: layer2.trackOverlays,
      ncc_blocks_face1: layer1.nccBlocks,
      clearance_problems: clearanceProblems,
    },
  };
  files["PCB_Workshop_Report.html"] = generateWorkshopReportHtml(response, cfg, files);
  response.generated_files = Object.keys(files).sort();
  proj.files = files;
  proj.lastResponse = response;
  return response;
}

export function exportBrowserSubset(
  proj: BrowserProject,
  payload: { mode: "selected" | "resume"; face: "face1" | "face2"; block_ids?: number[]; start_block_index?: number; override_z?: number | null; title?: string }
): { file_name: string; gcode: string } {
  const blocks = payload.face === "face1" ? proj.face1Blocks : proj.face2Blocks;
  const subset =
    payload.mode === "resume"
      ? blocks.slice(payload.start_block_index || 0)
      : blocks.filter((b) => (payload.block_ids || []).includes(b.id));
  const z = payload.override_z ?? proj.config.milling.z_work_mm;
  const fileName = payload.title || (payload.mode === "resume" ? `RESUME_${payload.face}.nc` : `Repair_${payload.face}.nc`);
  return {
    file_name: fileName.endsWith(".nc") ? fileName : `${fileName}.nc`,
    gcode: blocksToGcode(subset, proj.config, z, fileName, `bCNC ${payload.mode} export [${subset.length} blocks]`),
  };
}

export function generateBrowserProbeGrid(proj: BrowserProject): string {
  const plan = proj.lastResponse?.plan;
  if (!plan) return "";
  const [xMin, yMin, xMax, yMax] = plan.work_bbox;
  const { grid_nx: nx, grid_ny: ny, probe_feed_mm_min: pf, probe_z_safe_mm: zs, probe_z_min_mm: zm } = proj.config.autolevel;
  const dx = (xMax - xMin) / Math.max(1, nx - 1);
  const dy = (yMax - yMin) / Math.max(1, ny - 1);
  const lines = ["( bCNC Autolevel Z-Probe Grid )", "G21", "G90", `G0 Z${zs.toFixed(3)}`];
  for (let iy = 0; iy < ny; iy++) {
    const y = yMin + iy * dy;
    for (let k = 0; k < nx; k++) {
      const ix = iy % 2 === 0 ? k : nx - 1 - k;
      const x = xMin + ix * dx;
      lines.push(`G0 X${x.toFixed(4)} Y${y.toFixed(4)}`);
      lines.push(`G38.2 Z${zm.toFixed(3)} F${pf.toFixed(1)}`);
      lines.push(`G0 Z${zs.toFixed(3)}`);
    }
  }
  lines.push("G0 Z5.000", "G0 X0 Y0", "M2");
  return lines.join("\n") + "\n";
}

export async function downloadBrowserZip(proj: BrowserProject): Promise<void> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(proj.files)) zip.file(name, content);
  const blob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${proj.rawBoard.fileName.replace(/\.kicad_pcb$/i, "")}_GCODE_READY.zip`;
  a.click();
  URL.revokeObjectURL(url);
}
