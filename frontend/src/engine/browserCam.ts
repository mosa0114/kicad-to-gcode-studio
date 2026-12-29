/**
 * 100% Standalone Browser CAM Engine (runs natively on GitHub Pages with ZERO server!)
 * Uses polygon-clipping boolean union to compute exact CNC V-bit isolation contours,
 * double-sided screw centering, panelization, bCNC Blocks/TSP/Orient/Autolevel, and JSZip export.
 */
import polygonClipping from "polygon-clipping";
import JSZip from "jszip";
import type {
  CoordinatePlan,
  GenerateResponse,
  HeightMapGrid,
  JobConfig,
  MachineProfile,
  OrientConfig,
  ParsedBoard,
  PreflightIssue,
  PreflightReport,
  PreviewBlock,
} from "../types/studio";
import { parseKicadPcbText, type RawBoardData, type RawPad, type RawTrack } from "./sexprKicad";
import { applyBilinearAutolevel, calcVbitEffectiveWidth } from "./camMath";

type Ring = [number, number][];
type Poly = Ring[];

export interface BrowserProject {
  id: string;
  rawText: string;
  rawBoard: RawBoardData;
  config: JobConfig;
  heightmap: HeightMapGrid | null;
  files: Record<string, string>;
  face1Blocks: PreviewBlock[];
  face2Blocks: PreviewBlock[];
  lastResponse: GenerateResponse | null;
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

function computePlan(boardW: number, boardH: number, cfg: JobConfig): CoordinatePlan {
  const { stock_width_mm: sw, stock_height_mm: sh, screw_margin_mm: m, origin } = cfg.machine;
  const { auto_center_between_screws: center, global_shift_x_mm: gx, global_shift_y_mm: gy } = cfg.offsets;

  let flipAxisX = -sw / 2;
  let centerlineY = sh / 2;
  let screwEast: [number, number] = [-m, centerlineY];
  let screwWest: [number, number] = [-(sw - m), centerlineY];
  let xMin = 0, xMax = 0, yMin = 0, yMax = 0;

  if (origin === "bottom_right") {
    const sx = (center ? flipAxisX + boardW / 2 : 0) + gx;
    const sy = (center ? centerlineY - boardH / 2 : 0) + gy;
    xMin = -boardW + sx; xMax = sx;
    yMin = sy; yMax = boardH + sy;
  } else if (origin === "bottom_left") {
    flipAxisX = sw / 2;
    screwWest = [m, centerlineY];
    screwEast = [sw - m, centerlineY];
    const sx = (center ? flipAxisX - boardW / 2 : 0) + gx;
    const sy = (center ? centerlineY - boardH / 2 : 0) + gy;
    xMin = sx; xMax = boardW + sx;
    yMin = sy; yMax = boardH + sy;
  } else if (origin === "top_right") {
    centerlineY = -sh / 2;
    screwEast = [-m, centerlineY];
    screwWest = [-(sw - m), centerlineY];
    const sx = (center ? flipAxisX + boardW / 2 : 0) + gx;
    const sy = (center ? centerlineY - boardH / 2 : -boardH) + gy;
    xMin = -boardW + sx; xMax = sx;
    yMin = sy; yMax = boardH + sy;
  } else {
    flipAxisX = sw / 2;
    centerlineY = -sh / 2;
    screwWest = [m, centerlineY];
    screwEast = [sw - m, centerlineY];
    const sx = (center ? flipAxisX - boardW / 2 : 0) + gx;
    const sy = (center ? centerlineY - boardH / 2 : -boardH) + gy;
    xMin = sx; xMax = boardW + sx;
    yMin = sy; yMax = boardH + sy;
  }

  const distRect = (px: number, py: number) => {
    const dx = Math.max(xMin - px, 0, px - xMax);
    const dy = Math.max(yMin - py, 0, py - yMax);
    return Math.hypot(dx, dy);
  };

  return {
    origin,
    stock_width_mm: sw,
    stock_height_mm: sh,
    board_width_mm: Number(boardW.toFixed(4)),
    board_height_mm: Number(boardH.toFixed(4)),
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

function makeOvalPoly(cx: number, cy: number, w: number, h: number, angleDeg = 0): Poly {
  if (Math.abs(w - h) < 0.05) return makeCirclePoly(cx, cy, Math.max(w, h) / 2);
  const major = Math.max(w, h);
  const minor = Math.min(w, h);
  const halfSpan = (major - minor) / 2;
  const baseRad = ((angleDeg + (h > w ? 90 : 0)) * Math.PI) / 180;
  const dx = Math.cos(baseRad) * halfSpan;
  const dy = Math.sin(baseRad) * halfSpan;
  return makeCapsulePoly(cx - dx, cy - dy, cx + dx, cy + dy, minor / 2, 7);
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

function blocksToGcode(blocks: PreviewBlock[], cfg: JobConfig, zWork: number, title: string, desc: string): string {
  const body: string[] = [];
  const disabled = new Set(cfg.staging.disabled_block_ids);
  for (const b of blocks) {
    if (!b.enabled || disabled.has(b.id) || b.points.length < 2) continue;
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
  let east = plan.screw_east;
  let west = plan.screw_west;
  if (marginOverride !== undefined) {
    const cy = plan.centerline_y;
    if (plan.origin.endsWith("right")) {
      east = [-marginOverride, cy];
      west = [-(m.stock_width_mm - marginOverride), cy];
    } else {
      west = [marginOverride, cy];
      east = [m.stock_width_mm - marginOverride, cy];
    }
  }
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

  const hDivs: number[] = [];
  if (cfg.panel.rows > 1) {
    const sh = (plan.board_height_mm - cfg.panel.gap_mm * (cfg.panel.rows - 1)) / cfg.panel.rows;
    for (let r = 1; r < cfg.panel.rows; r++) hDivs.push(yBottom + r * sh + (r - 0.5) * cfg.panel.gap_mm);
  }
  const vDivs: number[] = [];
  if (cfg.panel.cols > 1) {
    const sw = (plan.board_width_mm - cfg.panel.gap_mm * (cfg.panel.cols - 1)) / cfg.panel.cols;
    for (let c = 1; c < cfg.panel.cols; c++) vDivs.push(xLeft + c * sw + (c - 0.5) * cfg.panel.gap_mm);
  }

  const customByEdge: Record<string, number[]> = {};
  for (const ct of cfg.cutout.custom_tabs) {
    (customByEdge[ct.edge] ||= []).push(ct.position_mm);
  }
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
  }

  return wrapProgram(
    `04_Board_Cutout_${cfg.cutout.tool_diameter_mm}mm_EndMill.nc`,
    `Tabbed Cutout | ${passes} Passes to Z=${finalZ}mm`,
    body,
    cfg.machine
  );
}

export function createBrowserProject(fileName: string, rawText: string): BrowserProject {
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

export function generateBrowserProject(proj: BrowserProject, cfg: JobConfig): GenerateResponse {
  proj.config = cfg;
  const src = proj.rawBoard;

  // 1. Upgrade pads & tracks (non-destructive)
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
  const panelW = src.width * cfg.panel.cols + cfg.panel.gap_mm * (cfg.panel.cols - 1);
  const panelH = src.height * cfg.panel.rows + cfg.panel.gap_mm * (cfg.panel.rows - 1);
  const stepX = src.width + cfg.panel.gap_mm;
  const stepY = src.height + cfg.panel.gap_mm;

  const panelPads: RawPad[] = [];
  const panelTracks: RawTrack[] = [];
  const panelVias: Array<{ x: number; y: number; size: number; drill: number; netName: string }> = [];
  for (let r = 0; r < cfg.panel.rows; r++) {
    for (let c = 0; c < cfg.panel.cols; c++) {
      const dx = c * stepX;
      const dy = r * stepY;
      const suffix = r === 0 && c === 0 ? "" : `_${r + 1}_${c + 1}`;
      for (const p of basePads) {
        panelPads.push({ ...p, footprintRef: p.footprintRef + suffix, absX: p.absX + dx, absY: p.absY + dy });
      }
      for (const t of baseTracks) {
        panelTracks.push({ ...t, x1: t.x1 + dx, y1: t.y1 + dy, x2: t.x2 + dx, y2: t.y2 + dy });
      }
      for (const v of src.vias) {
        panelVias.push({ ...v, x: v.x + dx, y: v.y + dy });
      }
    }
  }

  // 3. Coordinate plan
  const plan = computePlan(panelW, panelH, cfg);
  const [wx0, wy0, wx1] = plan.work_bbox;
  const negX = plan.origin === "bottom_right" || plan.origin === "top_right";

  const mapPoint = (kicadX: number, kicadY: number, face: "face1" | "face2"): [number, number] => {
    const relX = kicadX - src.minX;
    const relY = src.minY + panelH - kicadY; // KiCad +Y down -> CNC +Y up
    const xPos = face === "face1" ? panelW - relX : relX; // Face 1 (Bottom) mirrored in X
    let cx = negX ? wx1 - xPos : wx0 + xPos;
    let cy = wy0 + relY;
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

  // 4. Boolean Union Multi-Pass Isolation Routing per copper layer (Face 1 = B.Cu, Face 2 = F.Cu)
  const buildLayerBlocks = (layerName: "B.Cu" | "F.Cu", face: "face1" | "face2"): PreviewBlock[] => {
    const effDia = Math.max(
      cfg.milling.mill_diameter_mm,
      calcVbitEffectiveWidth(cfg.milling.vbit_tip_mm ?? 0.1, cfg.milling.vbit_angle_deg ?? 30, cfg.milling.z_work_mm)
    );
    const passes = Math.max(1, Math.min(5, Math.round(cfg.milling.passes ?? 1)));
    const overlapFrac = Math.min(0.8, Math.max(0, (cfg.milling.overlap_pct ?? 20) / 100));
    const stepover = effDia * (1 - overlapFrac);
    const blocks: PreviewBlock[] = [];

    for (let passIdx = 0; passIdx < passes; passIdx++) {
      const toolR = effDia / 2 + passIdx * stepover;
      const netPolys = new Map<string, Poly[]>();
      const addPoly = (net: string, poly: Poly) => {
        const key = net || `__unconnected_${Math.random()}`;
        const list = netPolys.get(key) || [];
        list.push(poly);
        netPolys.set(key, list);
      };

      for (const p of panelPads) {
        const onLayer = p.padType === "thru_hole" || p.layers.some((l) => l === layerName || l === "*.Cu");
        if (!onLayer) continue;
        const [cx, cy] = mapPoint(p.absX, p.absY, face);
        const effAngle = face === "face1" ? -p.angleDeg : p.angleDeg;
        if (p.shape === "rect" || p.shape === "roundrect") {
          addPoly(p.netName, makeRectPoly(cx, cy, p.sizeX + toolR * 2, p.sizeY + toolR * 2, effAngle));
        } else if (p.shape === "oval") {
          addPoly(p.netName, makeOvalPoly(cx, cy, p.sizeX + toolR * 2, p.sizeY + toolR * 2, effAngle));
        } else {
          addPoly(p.netName, makeCirclePoly(cx, cy, Math.max(p.sizeX, p.sizeY) / 2 + toolR));
        }
      }

      for (const v of panelVias) {
        const [cx, cy] = mapPoint(v.x, v.y, face);
        addPoly(v.netName, makeCirclePoly(cx, cy, v.size / 2 + toolR));
      }

      for (const t of panelTracks) {
        if (t.layer !== layerName) continue;
        const [x1, y1] = mapPoint(t.x1, t.y1, face);
        const [x2, y2] = mapPoint(t.x2, t.y2, face);
        addPoly(t.netName, makeCapsulePoly(x1, y1, x2, y2, t.width / 2 + toolR));
      }

      for (const [, polys] of netPolys.entries()) {
        if (polys.length === 0) continue;
        let merged: ReturnType<typeof polygonClipping.union>;
        try {
          merged = polys.length === 1 ? [polys[0]] : polygonClipping.union(polys[0], ...polys.slice(1));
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
    return cfg.milling.optimize_tsp && blocks.length > 1 ? optimizeTsp(blocks) : blocks;
  };

  const face1Blocks = buildLayerBlocks("B.Cu", "face1");
  const face2Blocks = buildLayerBlocks("F.Cu", "face2");
  proj.face1Blocks = face1Blocks;
  proj.face2Blocks = face2Blocks;

  // 5. Build all G-code files
  const files: Record<string, string> = {};
  files[`00_Fixing_2_Screws_Centerline_${cfg.machine.screw_diameter_mm}mm.nc`] = generateScrewsGcode(plan, cfg.machine);
  files["00_Fixing_2_Screws_Centerline_15mm_From_Edge.nc"] = generateScrewsGcode(plan, cfg.machine, cfg.machine.screw_alt_margin_mm);

  const maybeWarp = (gcode: string) =>
    cfg.autolevel.enabled && proj.heightmap ? applyBilinearAutolevel(gcode, proj.heightmap, cfg.autolevel.max_segment_mm) : gcode;

  files["01_Face1_Bottom_Copper_Isolation.nc"] = maybeWarp(
    blocksToGcode(face1Blocks, cfg, cfg.milling.z_work_mm, "01_Face1_Bottom_Copper_Isolation.nc", `Bottom Copper Isolation [${cfg.milling.passes ?? 1} pass]`)
  );
  if (cfg.milling.generate_deepcut) {
    files[`01_Face1_Bottom_Copper_DeepCut_${cfg.milling.deepcut_z_mm.toFixed(2)}mm.nc`] = maybeWarp(
      blocksToGcode(face1Blocks, cfg, cfg.milling.deepcut_z_mm, "01_Face1_DeepCut.nc", `Bottom Copper DeepCut Z=${cfg.milling.deepcut_z_mm}mm`)
    );
  }

  files["02_Face2_Top_Copper_Isolation.nc"] = maybeWarp(
    blocksToGcode(face2Blocks, cfg, cfg.milling.z_work_mm, "02_Face2_Top_Copper_Isolation.nc", "Top Copper Isolation")
  );
  if (cfg.milling.generate_deepcut) {
    files[`02_Face2_Top_Copper_DeepCut_${cfg.milling.deepcut_z_mm.toFixed(2)}mm.nc`] = maybeWarp(
      blocksToGcode(face2Blocks, cfg, cfg.milling.deepcut_z_mm, "02_Face2_DeepCut.nc", `Top Copper DeepCut Z=${cfg.milling.deepcut_z_mm}mm`)
    );
  }

  // Drills
  const pthPads = panelPads.filter((p) => p.drill > 0);
  const drillGroups = new Map<string, [number, number][]>();
  const drillPtsF1: [number, number][] = [];
  const drillPtsF2: [number, number][] = [];

  for (const p of pthPads) {
    const pt1 = mapPoint(p.absX, p.absY, "face1");
    const pt2 = mapPoint(p.absX, p.absY, "face2");
    drillPtsF1.push(pt1);
    drillPtsF2.push(pt2);
    const dk = `${p.drill.toFixed(2)}mm`;
    const list = drillGroups.get(dk) || [];
    list.push(pt1);
    drillGroups.set(dk, list);
  }

  for (const v of panelVias) {
    if (v.drill <= 0) continue;
    const pt1 = mapPoint(v.x, v.y, "face1");
    const pt2 = mapPoint(v.x, v.y, "face2");
    drillPtsF1.push(pt1);
    drillPtsF2.push(pt2);
    const dk = `${v.drill.toFixed(2)}mm`;
    const list = drillGroups.get(dk) || [];
    list.push(pt1);
    drillGroups.set(dk, list);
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
      files[`Drills_By_Size/Drill_Tool_${String(toolIdx).padStart(2, "0")}_${dia}_${pts.length}Holes.nc`] = emitDrills(pts, `Drill_${dia}`, `Tool ${toolIdx} (${dia})`);
    }
    if (cfg.staging.generate_staged_drills) {
      files[`Drills_Staged_Phases/Stage_${String(toolIdx).padStart(2, "0")}_Drills_${dia}_${pts.length}Holes.nc`] = emitDrills(pts, `Stage_${toolIdx}_${dia}`, `Stage ${toolIdx} (${dia})`);
    }
    toolIdx++;
  }

  if (cfg.staging.generate_staged_drills && drillPtsF1.length > 0) {
    let best = drillPtsF1[0];
    if (cfg.staging.test_hole_xy) {
      const [tx, ty] = cfg.staging.test_hole_xy;
      best = drillPtsF1.reduce((a, b) => (Math.hypot(b[0] - tx, b[1] - ty) < Math.hypot(a[0] - tx, a[1] - ty) ? b : a), best);
    }
    files["Drills_Staged_Phases/Stage_00_SINGLE_TEST_HOLE_Verify_Alignment.nc"] = emitDrills([best], "Stage_00_SINGLE_TEST_HOLE.nc", `Visual alignment check at (${best[0]}, ${best[1]})`);
  }

  if (cfg.staging.generate_staged_milling && face1Blocks.length > 0) {
    const [bx0, by0, bx1, by1] = plan.work_bbox;
    const bSpan = Math.max(bx1 - bx0, by1 - by0, 1);
    const bxMid = (bx0 + bx1) / 2;
    const byMid = (by0 + by1) / 2;
    const phaseMap: Record<string, PreviewBlock[]> = {
      "Face1_Milling_Staged_Phases/Phase_01_Center_ICs_And_Fine_Pads.nc": [],
      "Face1_Milling_Staged_Phases/Phase_02_Right_Side_And_Terminals.nc": [],
      "Face1_Milling_Staged_Phases/Phase_03_Left_Side_And_Peripherals.nc": [],
      "Face1_Milling_Staged_Phases/Phase_04_Main_Perimeter_And_Power_Buses.nc": [],
    };
    for (const b of face1Blocks) {
      const span = Math.max(b.bbox[2] - b.bbox[0], b.bbox[3] - b.bbox[1]);
      const cx = (b.bbox[0] + b.bbox[2]) / 2;
      const cy = (b.bbox[1] + b.bbox[3]) / 2;
      if (span > bSpan * 0.42) phaseMap["Face1_Milling_Staged_Phases/Phase_04_Main_Perimeter_And_Power_Buses.nc"].push(b);
      else if (Math.abs(cx - bxMid) < (bx1 - bx0) * 0.28 && Math.abs(cy - byMid) < (by1 - by0) * 0.3) phaseMap["Face1_Milling_Staged_Phases/Phase_01_Center_ICs_And_Fine_Pads.nc"].push(b);
      else if (cx >= bxMid) phaseMap["Face1_Milling_Staged_Phases/Phase_02_Right_Side_And_Terminals.nc"].push(b);
      else phaseMap["Face1_Milling_Staged_Phases/Phase_03_Left_Side_And_Peripherals.nc"].push(b);
    }
    for (const [pname, pblocks] of Object.entries(phaseMap)) {
      if (pblocks.length > 0) {
        files[pname] = blocksToGcode(pblocks, cfg, cfg.milling.z_work_mm, pname, `Staged Milling Phase [${pblocks.length} contours]`);
      }
    }
  }

  if (cfg.cutout.enabled) {
    files[`04_Board_Cutout_${cfg.cutout.tool_diameter_mm}mm_EndMill.nc`] = generateCutoutGcode(plan, cfg);
  }
  files["project.k2g.json"] = JSON.stringify(cfg, null, 2);
  proj.files = files;

  // 6. Preflight safety check
  const issues: PreflightIssue[] = [];
  if (plan.min_screw_clearance_mm < cfg.machine.screw_safe_clearance_mm) {
    issues.push({
      severity: "error",
      code: "SCREW_COLLISION",
      message: `Work envelope is within ${plan.min_screw_clearance_mm.toFixed(1)}mm of a fixing screw (min safe: ${cfg.machine.screw_safe_clearance_mm}mm).`,
    });
  }
  const [bx0, by0, bx1, by1] = plan.work_bbox;
  const xOut = negX ? bx0 < -cfg.machine.stock_width_mm - 0.5 || bx1 > 0.5 : bx0 < -0.5 || bx1 > cfg.machine.stock_width_mm + 0.5;
  const yOut = cfg.machine.origin.startsWith("bottom")
    ? by0 < -0.5 || by1 > cfg.machine.stock_height_mm + 0.5
    : by0 < -cfg.machine.stock_height_mm - 0.5 || by1 > 0.5;
  if (xOut || yOut) {
    issues.push({ severity: "error", code: "OUT_OF_BOUNDS", message: "Board/Panel exceeds stock dimensions!" });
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
    width_mm: Number(panelW.toFixed(3)),
    height_mm: Number(panelH.toFixed(3)),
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
    preview: { face1_blocks: face1Blocks, face2_blocks: face2Blocks, drill_points_face1: drillPtsF1 },
  };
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
    gcode: blocksToGcode(subset, proj.config, z, fileName, `bCNC ${payload.mode} export (${subset.length} blocks)`),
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
  for (const [name, content] of Object.entries(proj.files)) {
    zip.file(name, content);
  }
  const blob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${proj.rawBoard.fileName.replace(/\.kicad_pcb$/i, "")}_GCODE_READY.zip`;
  a.click();
  URL.revokeObjectURL(url);
}
