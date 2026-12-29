import React, { useEffect, useRef, useState } from "react";
import type {
  ClearanceProblem,
  CoordinatePlan,
  CopperTrackOverlay,
  CustomTab,
  HeightMapGrid,
  JobConfig,
  PadOverlay,
  PreviewBlock,
} from "../types/studio";
import { cncToScreen, fitStockToCanvas, getStockBounds, screenToCnc, type ViewportTransform } from "../utils/canvasMath";

export type CanvasMode =
  | "select_block"
  | "move_board"
  | "ruler"
  | "edit_drills"
  | "pick_test_hole"
  | "add_tab"
  | "draw_trace"
  | "add_pad"
  | "add_zone"
  | "wipe_copper"
  | "edit_copper"
  | "scissors_cut";

interface CamCanvasProps {
  config: JobConfig;
  plan: CoordinatePlan | null;
  face1Blocks: PreviewBlock[];
  face2Blocks: PreviewBlock[];
  nccBlocks?: PreviewBlock[];
  drillPoints: [number, number][];
  padOverlays: PadOverlay[];
  copperTracks: CopperTrackOverlay[];
  clearanceProblems: ClearanceProblem[];
  heightmap: HeightMapGrid | null;
  showHeatmap: boolean;
  showCopperView: boolean;
  showRapids: boolean;
  showProblems: boolean;
  activeFace: "face1" | "face2";
  showDrills: boolean;
  showCutout: boolean;
  mode: CanvasMode;
  selectedBlockIds: number[];
  scrubIndex: number | null;
  spindlePos?: [number, number, number] | null;
  liveProbePoint?: [number, number] | null;
  simToolPos?: [number, number] | null;
  drawTraceWidthMm?: number;
  addPadDiaMm?: number;
  onSelectBlocks: (ids: number[]) => void;
  onToggleBlockSelect: (blockId: number) => void;
  onMoveBoardCustomXY: (newXMin: number, newYMin: number) => void;
  onToggleDeleteDrill: (padIndex: number) => void;
  onAddCustomDrill: (x: number, y: number) => void;
  onPickTestHole: (xy: [number, number]) => void;
  onAddCustomTab: (tab: CustomTab) => void;
  onDeleteCustomTab: (tabIndex: number) => void;
  onAddCustomTrack?: (x1: number, y1: number, x2: number, y2: number) => void;
  onAddCustomPad?: (x: number, y: number) => void;
  onAddCustomZone?: (x1: number, y1: number, x2: number, y2: number) => void;
  onAddWipeArea?: (x1: number, y1: number, x2: number, y2: number) => void;
  onToggleDeleteTrack?: (trackIndex: number) => void;
  onWidenTrack?: (trackIndex: number) => void;
  onScissorsCut?: (x1: number, y1: number, x2: number, y2: number) => void;
}

export const CamCanvas: React.FC<CamCanvasProps> = ({
  config,
  plan,
  face1Blocks,
  face2Blocks,
  nccBlocks = [],
  drillPoints,
  padOverlays,
  copperTracks,
  clearanceProblems,
  heightmap,
  showHeatmap,
  showCopperView,
  showRapids,
  showProblems,
  activeFace,
  showDrills,
  showCutout,
  mode,
  selectedBlockIds,
  scrubIndex,
  spindlePos,
  liveProbePoint,
  simToolPos,
  drawTraceWidthMm = 1.0,
  addPadDiaMm = 2.2,
  onSelectBlocks,
  onToggleBlockSelect,
  onMoveBoardCustomXY,
  onToggleDeleteDrill,
  onAddCustomDrill,
  onPickTestHole,
  onAddCustomTab,
  onDeleteCustomTab,
  onAddCustomTrack,
  onAddCustomPad,
  onAddCustomZone,
  onAddWipeArea,
  onToggleDeleteTrack,
  onWidenTrack,
  onScissorsCut,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 560 });
  const [vp, setVp] = useState<ViewportTransform>(() =>
    fitStockToCanvas(800, 560, config.machine.stock_width_mm, config.machine.stock_height_mm, config.machine.origin)
  );
  const [cursorCnc, setCursorCnc] = useState<[number, number] | null>(null);
  const [hoverPad, setHoverPad] = useState<PadOverlay | null>(null);
  const [rulerPts, setRulerPts] = useState<[[number, number] | null, [number, number] | null]>([null, null]);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [traceStart, setTraceStart] = useState<[number, number] | null>(null);
  const [scissorsDrag, setScissorsDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [rectDrag, setRectDrag] = useState<{ x0: number; y0: number; x1: number; y1: number; kind: "zone" | "wipe" } | null>(null);

  const panRef = useRef<{ active: boolean; sx: number; sy: number; ox: number; oy: number }>({
    active: false, sx: 0, sy: 0, ox: 0, oy: 0,
  });
  const boardDragRef = useRef<{ active: boolean; startCncX: number; startCncY: number; origXMin: number; origYMin: number }>({
    active: false, startCncX: 0, startCncY: 0, origXMin: 0, origYMin: 0,
  });
  const marqueeStartRef = useRef<{ active: boolean; sx: number; sy: number }>({ active: false, sx: 0, sy: 0 });
  const scissorsStartRef = useRef<{ active: boolean; sx: number; sy: number }>({ active: false, sx: 0, sy: 0 });
  const rectStartRef = useRef<{ active: boolean; sx: number; sy: number; kind: "zone" | "wipe" }>({ active: false, sx: 0, sy: 0, kind: "zone" });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      const w = Math.max(300, Math.floor(r.width));
      const h = Math.max(300, Math.floor(r.height));
      setSize({ w, h });
      setVp(fitStockToCanvas(w, h, config.machine.stock_width_mm, config.machine.stock_height_mm, config.machine.origin));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [config.machine.stock_width_mm, config.machine.stock_height_mm, config.machine.origin]);

  // Main render pass
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.w * dpr;
    canvas.height = size.h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.direction = "ltr";

    ctx.fillStyle = "#0d0e11";
    ctx.fillRect(0, 0, size.w, size.h);

    const { stock_width_mm: sw, stock_height_mm: sh, origin } = config.machine;
    const [sxMin, syMin, sxMax, syMax] = getStockBounds(sw, sh, origin);
    const [bx0, by1] = cncToScreen(sxMin, syMin, vp);
    const [bx1, by0] = cncToScreen(sxMax, syMax, vp);

    // 1. FR4 Copper Stock
    ctx.fillStyle = showCopperView ? "#122119" : "#1c1510";
    ctx.strokeStyle = "rgba(224, 142, 54, 0.5)";
    ctx.lineWidth = 1.5;
    ctx.fillRect(bx0, by0, bx1 - bx0, by1 - by0);
    ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);

    // 10mm Grid
    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    for (let x = Math.ceil(sxMin / 10) * 10; x <= sxMax; x += 10) {
      const [gx] = cncToScreen(x, 0, vp);
      ctx.moveTo(gx, by0); ctx.lineTo(gx, by1);
    }
    for (let y = Math.ceil(syMin / 10) * 10; y <= syMax; y += 10) {
      const [, gy] = cncToScreen(0, y, vp);
      ctx.moveTo(bx0, gy); ctx.lineTo(bx1, gy);
    }
    ctx.stroke();

    // 1.5 Z-Height Heatmap
    if (showHeatmap && heightmap && heightmap.x_coords.length >= 2 && heightmap.y_coords.length >= 2) {
      const flatZ = heightmap.z_matrix.flat();
      const minZ = Math.min(...flatZ);
      const maxZ = Math.max(...flatZ);
      const spanZ = Math.max(0.001, maxZ - minZ);
      for (let iy = 0; iy < heightmap.y_coords.length - 1; iy++) {
        for (let ix = 0; ix < heightmap.x_coords.length - 1; ix++) {
          const zAvg =
            ((heightmap.z_matrix[iy]?.[ix] ?? 0) +
              (heightmap.z_matrix[iy]?.[ix + 1] ?? 0) +
              (heightmap.z_matrix[iy + 1]?.[ix] ?? 0) +
              (heightmap.z_matrix[iy + 1]?.[ix + 1] ?? 0)) / 4;
          const t = Math.max(0, Math.min(1, (zAvg - minZ) / spanZ));
          const r = Math.round(t > 0.5 ? 255 : t * 2 * 255);
          const g = Math.round(t < 0.5 ? t * 2 * 220 : (1 - t) * 2 * 220);
          const b = Math.round(t < 0.5 ? (1 - t * 2) * 255 : 40);
          const [x0s, y1s] = cncToScreen(heightmap.x_coords[ix], heightmap.y_coords[iy], vp);
          const [x1s, y0s] = cncToScreen(heightmap.x_coords[ix + 1], heightmap.y_coords[iy + 1], vp);
          ctx.fillStyle = `rgba(${r},${g},${b},0.26)`;
          ctx.fillRect(x0s, y0s, x1s - x0s, y1s - y0s);
        }
      }
      ctx.font = "9px monospace";
      for (let iy = 0; iy < heightmap.y_coords.length; iy++) {
        for (let ix = 0; ix < heightmap.x_coords.length; ix++) {
          const [px, py] = cncToScreen(heightmap.x_coords[ix], heightmap.y_coords[iy], vp);
          const zv = heightmap.z_matrix[iy]?.[ix] ?? 0;
          ctx.fillStyle = "#fde047";
          ctx.beginPath(); ctx.arc(px, py, 2.5, 0, Math.PI * 2); ctx.fill();
          ctx.fillText(zv >= 0 ? `+${zv.toFixed(3)}` : zv.toFixed(3), px + 4, py - 3);
        }
      }
    }

    // 2. Flip Axis, Centerline, Screws & Cutout
    if (plan) {
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
      ctx.lineWidth = 1;
      const [fx] = cncToScreen(plan.flip_axis_x, 0, vp);
      ctx.beginPath(); ctx.moveTo(fx, by0); ctx.lineTo(fx, by1); ctx.stroke();
      const [, cy] = cncToScreen(0, plan.centerline_y, vp);
      ctx.beginPath(); ctx.moveTo(bx0, cy); ctx.lineTo(bx1, cy); ctx.stroke();
      ctx.restore();

      for (const [label, pt] of [["East Screw", plan.screw_east], ["West Screw", plan.screw_west]] as const) {
        const [px, py] = cncToScreen(pt[0], pt[1], vp);
        ctx.beginPath();
        ctx.arc(px, py, config.machine.screw_safe_clearance_mm * vp.scale, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(239, 68, 68, 0.35)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(px, py, Math.max(4, (config.machine.screw_diameter_mm / 2) * vp.scale), 0, Math.PI * 2);
        ctx.fillStyle = "#ef4444";
        ctx.fill();
        ctx.fillStyle = "#fca5a5";
        ctx.font = "10px monospace";
        const labelX = label.startsWith("West") ? px + 8 : px - 68;
        ctx.fillText(label, labelX, py - 10);
      }

      // Realistic Copper Traces, Pads & Custom Solid Copper Zones
      if (showCopperView || mode === "draw_trace" || mode === "edit_copper" || mode === "add_pad" || mode === "add_zone" || mode === "wipe_copper") {
        ctx.save();
        // Custom Solid Copper Zones
        for (const z of config.staging.copper_edits?.added_zones || []) {
          if (z.face !== activeFace) continue;
          const [zx0, zy1] = cncToScreen(Math.min(z.x1, z.x2), Math.min(z.y1, z.y2), vp);
          const [zx1, zy0] = cncToScreen(Math.max(z.x1, z.x2), Math.max(z.y1, z.y2), vp);
          ctx.fillStyle = "rgba(217, 119, 6, 0.72)";
          ctx.strokeStyle = "#fbbf24";
          ctx.lineWidth = 1;
          ctx.fillRect(zx0, zy0, zx1 - zx0, zy1 - zy0);
          ctx.strokeRect(zx0, zy0, zx1 - zx0, zy1 - zy0);
        }
        // Copper Wipe / Rub-Out Area Boxes
        for (const w of config.staging.copper_edits?.wipe_areas || []) {
          if (w.face !== activeFace) continue;
          const [wx0, wy1] = cncToScreen(Math.min(w.x1, w.x2), Math.min(w.y1, w.y2), vp);
          const [wx1, wy0] = cncToScreen(Math.max(w.x1, w.x2), Math.max(w.y1, w.y2), vp);
          ctx.fillStyle = "rgba(217, 70, 239, 0.14)";
          ctx.strokeStyle = "#e879f9";
          ctx.setLineDash([5, 4]);
          ctx.lineWidth = 1.4;
          ctx.fillRect(wx0, wy0, wx1 - wx0, wy1 - wy0);
          ctx.strokeRect(wx0, wy0, wx1 - wx0, wy1 - wy0);
        }
        ctx.setLineDash([]);
        ctx.lineCap = "round";
        for (const tr of copperTracks) {
          const [x1, y1] = cncToScreen(tr.x1, tr.y1, vp);
          const [x2, y2] = cncToScreen(tr.x2, tr.y2, vp);
          ctx.strokeStyle = tr.deleted ? "rgba(239, 68, 68, 0.35)" : tr.custom ? "#fbbf24" : "#d97706";
          if (tr.deleted) ctx.setLineDash([4, 4]);
          else ctx.setLineDash([]);
          ctx.lineWidth = Math.max(1.8, tr.width * vp.scale);
          ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        }
        ctx.setLineDash([]);
        for (const p of padOverlays) {
          if (p.deleted) continue;
          const [px, py] = cncToScreen(p.x, p.y, vp);
          ctx.fillStyle = "#f59e0b";
          ctx.beginPath();
          ctx.ellipse(px, py, Math.max(2, (p.w / 2) * vp.scale), Math.max(2, (p.h / 2) * vp.scale), (-p.angle * Math.PI) / 180, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // NCC Copper Rub-Out Hatch Paths (violet/magenta — FlatCAM NCC / CopperCAM)
      if (activeFace === "face1" && nccBlocks.length > 0) {
        ctx.save();
        ctx.strokeStyle = "rgba(217, 70, 239, 0.65)";
        ctx.lineWidth = 1.25;
        for (const nb of nccBlocks) {
          if (nb.points.length < 2) continue;
          const [x1, y1] = cncToScreen(nb.points[0][0], nb.points[0][1], vp);
          const [x2, y2] = cncToScreen(nb.points[1][0], nb.points[1][1], vp);
          ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        }
        ctx.restore();
      }

      // Cutout & Holding Tabs
      if (showCutout && config.cutout.enabled) {
        const [wx0, wy0, wx1, wy1] = plan.work_bbox;
        const [cx0, cy1] = cncToScreen(wx0, wy0, vp);
        const [cx1, cy0] = cncToScreen(wx1, wy1, vp);
        ctx.strokeStyle = mode === "move_board" ? "#22c55e" : "#f59e0b";
        ctx.lineWidth = mode === "move_board" ? 2.4 : 1.6;
        ctx.strokeRect(cx0, cy0, cx1 - cx0, cy1 - cy0);

        if (config.panel.rows > 1 && Math.abs((config.placement?.rotation_deg ?? 0) % 180) < 1) {
          const singleH = (plan.board_height_mm - config.panel.gap_mm * (config.panel.rows - 1)) / config.panel.rows;
          for (let r = 1; r < config.panel.rows; r++) {
            const yd = wy0 + r * singleH + (r - 0.5) * config.panel.gap_mm;
            const [, sy] = cncToScreen(0, yd, vp);
            ctx.beginPath(); ctx.moveTo(cx0, sy); ctx.lineTo(cx1, sy); ctx.stroke();
          }
        }

        // Custom tabs (clickable to delete in add_tab mode)
        for (const t of config.cutout.custom_tabs) {
          let tx = (wx0 + wx1) / 2, ty = (wy0 + wy1) / 2;
          if (t.edge === "bottom") { tx = t.position_mm; ty = wy0; }
          else if (t.edge === "top") { tx = t.position_mm; ty = wy1; }
          else if (t.edge === "left") { tx = wx0; ty = t.position_mm; }
          else if (t.edge === "right") { tx = wx1; ty = t.position_mm; }
          const [tsx, tsy] = cncToScreen(tx, ty, vp);
          ctx.fillStyle = "#fde047";
          ctx.fillRect(tsx - 5, tsy - 5, 10, 10);
          ctx.strokeStyle = "#78350f";
          ctx.lineWidth = 1;
          ctx.strokeRect(tsx - 5, tsy - 5, 10, 10);
        }
      }
    }

    // 3. Milling Contours (bCNC Blocks) + Rapid G0 Travel Lines
    const blocks = activeFace === "face1" ? face1Blocks : face2Blocks;
    const selectedSet = new Set(selectedBlockIds);
    const limit = scrubIndex !== null ? scrubIndex + 1 : blocks.length;

    if (showRapids) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = "rgba(248, 113, 113, 0.45)";
      ctx.lineWidth = 0.9;
      let prevEnd: [number, number] = [0, 0];
      blocks.forEach((b, idx) => {
        if (idx >= limit || b.deleted || !b.enabled || b.points.length < 2) return;
        const [sx0, sy0] = cncToScreen(prevEnd[0], prevEnd[1], vp);
        const [sx1, sy1] = cncToScreen(b.points[0][0], b.points[0][1], vp);
        ctx.beginPath(); ctx.moveTo(sx0, sy0); ctx.lineTo(sx1, sy1); ctx.stroke();
        prevEnd = b.points[b.points.length - 1];
      });
      ctx.restore();
    }

    blocks.forEach((b, idx) => {
      if (idx >= limit || b.deleted || b.points.length < 2) return;
      const isSelected = selectedSet.has(b.id);
      ctx.beginPath();
      const [p0x, p0y] = cncToScreen(b.points[0][0], b.points[0][1], vp);
      ctx.moveTo(p0x, p0y);
      for (let i = 1; i < b.points.length; i++) {
        const [px, py] = cncToScreen(b.points[i][0], b.points[i][1], vp);
        ctx.lineTo(px, py);
      }
      if (isSelected) {
        ctx.strokeStyle = "#facc15";
        ctx.lineWidth = 2.5;
      } else if (!b.enabled) {
        ctx.strokeStyle = "rgba(100, 116, 139, 0.35)";
        ctx.lineWidth = 1;
      } else {
        ctx.strokeStyle = activeFace === "face1" ? "#38bdf8" : "#34d399";
        ctx.lineWidth = 1.3;
      }
      ctx.stroke();
    });

    // 4. Drills (show deleted holes in red X when in edit_drills mode!)
    if (showDrills) {
      if (padOverlays.length > 0) {
        for (const p of padOverlays) {
          if (p.drill <= 0) continue;
          const [px, py] = cncToScreen(p.x, p.y, vp);
          const rad = Math.max(2.3, (p.drill / 2) * vp.scale);
          if (p.deleted) {
            if (mode === "edit_drills") {
              ctx.strokeStyle = "#ef4444";
              ctx.lineWidth = 1.5;
              ctx.beginPath(); ctx.moveTo(px - 4, py - 4); ctx.lineTo(px + 4, py + 4); ctx.moveTo(px + 4, py - 4); ctx.lineTo(px - 4, py + 4); ctx.stroke();
            }
            continue;
          }
          ctx.beginPath(); ctx.arc(px, py, rad, 0, Math.PI * 2);
          ctx.fillStyle = showCopperView ? "#0b1120" : "#e2e8f0";
          ctx.fill();
          if (mode === "edit_drills") {
            ctx.strokeStyle = "#38bdf8";
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
        // Custom added drills in cyan-green
        for (const cd of config.staging.drill_edits?.added_drills || []) {
          const [px, py] = cncToScreen(cd.x, cd.y, vp);
          ctx.beginPath(); ctx.arc(px, py, Math.max(3, (cd.drill_mm / 2) * vp.scale), 0, Math.PI * 2);
          ctx.fillStyle = "#4ade80";
          ctx.fill();
        }
      } else {
        for (const [dx, dy] of drillPoints) {
          const [px, py] = cncToScreen(dx, dy, vp);
          ctx.beginPath(); ctx.arc(px, py, Math.max(2.2, 0.55 * vp.scale), 0, Math.PI * 2);
          ctx.fillStyle = "#e2e8f0";
          ctx.fill();
        }
      }

      if (config.staging.test_hole_xy) {
        const [tx, ty] = cncToScreen(config.staging.test_hole_xy[0], config.staging.test_hole_xy[1], vp);
        ctx.beginPath(); ctx.arc(tx, ty, 8, 0, Math.PI * 2);
        ctx.strokeStyle = "#22c55e"; ctx.lineWidth = 2.2; ctx.stroke();
        ctx.fillStyle = "#4ade80"; ctx.font = "bold 10px monospace";
        ctx.fillText("STAGE 00", tx + 10, ty + 3);
      }
    }

    // 5. Problem Finder (Tight Clearances!)
    if (showProblems && clearanceProblems.length > 0) {
      for (const prob of clearanceProblems) {
        const [px, py] = cncToScreen(prob.x, prob.y, vp);
        ctx.beginPath(); ctx.arc(px, py, 9, 0, Math.PI * 2);
        ctx.strokeStyle = "#ef4444"; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = "rgba(239, 68, 68, 0.25)"; ctx.fill();
      }
    }

    // 6. Ruler / Caliper measurement overlay
    if (rulerPts[0]) {
      const p1 = rulerPts[0];
      const p2 = rulerPts[1] || cursorCnc;
      const [s1x, s1y] = cncToScreen(p1[0], p1[1], vp);
      ctx.fillStyle = "#22d3ee";
      ctx.beginPath(); ctx.arc(s1x, s1y, 4, 0, Math.PI * 2); ctx.fill();
      if (p2) {
        const [s2x, s2y] = cncToScreen(p2[0], p2[1], vp);
        ctx.strokeStyle = "#22d3ee";
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.moveTo(s1x, s1y); ctx.lineTo(s2x, s2y); ctx.stroke();
        ctx.beginPath(); ctx.arc(s2x, s2y, 4, 0, Math.PI * 2); ctx.fill();
        const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
        const dist = Math.hypot(dx, dy);
        const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
        const midX = (s1x + s2x) / 2, midY = (s1y + s2y) / 2;
        const lbl = `D=${dist.toFixed(2)}mm (dX=${dx.toFixed(2)}, dY=${dy.toFixed(2)}, ${ang.toFixed(1)}°)`;
        ctx.fillStyle = "rgba(2,6,23,0.92)";
        ctx.fillRect(midX - 4, midY - 18, lbl.length * 6.4 + 10, 18);
        ctx.fillStyle = "#22d3ee";
        ctx.font = "bold 11px monospace";
        ctx.fillText(lbl, midX + 1, midY - 5);
      }
    }

    // 7. Box-Select Marquee Rectangle
    if (marquee) {
      ctx.fillStyle = "rgba(56, 189, 248, 0.16)";
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1.2;
      const rx = Math.min(marquee.x0, marquee.x1), ry = Math.min(marquee.y0, marquee.y1);
      const rw = Math.abs(marquee.x1 - marquee.x0), rh = Math.abs(marquee.y1 - marquee.y0);
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
    }

    // 7a-1. Live Draw Copper Trace Preview
    if (mode === "draw_trace" && traceStart && cursorCnc) {
      const [s1x, s1y] = cncToScreen(traceStart[0], traceStart[1], vp);
      const [s2x, s2y] = cncToScreen(cursorCnc[0], cursorCnc[1], vp);
      ctx.save();
      ctx.lineCap = "round";
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = Math.max(2.5, drawTraceWidthMm * vp.scale);
      ctx.beginPath(); ctx.moveTo(s1x, s1y); ctx.lineTo(s2x, s2y); ctx.stroke();
      ctx.restore();
    }

    // 7a-2. Live Scissors Cut Drag Line
    if (scissorsDrag) {
      ctx.save();
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(scissorsDrag.x0, scissorsDrag.y0);
      ctx.lineTo(scissorsDrag.x1, scissorsDrag.y1);
      ctx.stroke();
      ctx.restore();
    }

    // 7a-3. Live Ghost Preview for Add Pad / Add Copper Zone / Area Copper Wipe
    if (mode === "add_pad" && cursorCnc) {
      const [px, py] = cncToScreen(cursorCnc[0], cursorCnc[1], vp);
      const r = Math.max(4, (addPadDiaMm / 2) * vp.scale);
      ctx.save();
      ctx.fillStyle = "rgba(251, 191, 36, 0.45)";
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.restore();
    }
    if (rectDrag) {
      const rx = Math.min(rectDrag.x0, rectDrag.x1), ry = Math.min(rectDrag.y0, rectDrag.y1);
      const rw = Math.abs(rectDrag.x1 - rectDrag.x0), rh = Math.abs(rectDrag.y1 - rectDrag.y0);
      ctx.save();
      ctx.fillStyle = rectDrag.kind === "zone" ? "rgba(251, 191, 36, 0.28)" : "rgba(217, 70, 239, 0.25)";
      ctx.strokeStyle = rectDrag.kind === "zone" ? "#fbbf24" : "#e879f9";
      ctx.lineWidth = 1.8;
      if (rectDrag.kind === "wipe") ctx.setLineDash([5, 4]);
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
    }

    // 7b. Live Probing Point Indicator (during Live Copper Autolevel Scan)
    if (liveProbePoint) {
      const [px, py] = cncToScreen(liveProbePoint[0], liveProbePoint[1], vp);
      ctx.strokeStyle = "#4ade80";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(px, py, 10, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = "rgba(74, 222, 128, 0.35)";
      ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fill();
    }

    // 7c. Live CNC Spindle Bit / Simulation Cutter Crosshair
    const toolXY = simToolPos ?? (spindlePos ? [spindlePos[0], spindlePos[1]] as [number, number] : null);
    if (toolXY) {
      const [tx, ty] = cncToScreen(toolXY[0], toolXY[1], vp);
      const isCuttingZ = simToolPos ? true : (spindlePos ? spindlePos[2] <= 0.01 : false);
      ctx.strokeStyle = isCuttingZ ? "#f97316" : "#38bdf8";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(tx - 12, ty); ctx.lineTo(tx + 12, ty);
      ctx.moveTo(tx, ty - 12); ctx.lineTo(tx, ty + 12);
      ctx.stroke();
      ctx.fillStyle = isCuttingZ ? "#f97316" : "#38bdf8";
      ctx.beginPath(); ctx.arc(tx, ty, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(tx, ty, 8, 0, Math.PI * 2); ctx.stroke();
    }

    // 8. Origin (0,0) Marker
    const [ox, oy] = cncToScreen(0, 0, vp);
    ctx.strokeStyle = "#ef4444"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox + 22, oy); ctx.stroke();
    ctx.strokeStyle = "#22c55e";
    ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox, oy - 22); ctx.stroke();
    ctx.fillStyle = "#f8fafc"; ctx.font = "bold 10px monospace";
    ctx.fillText("(0,0)", ox + 4, oy + 12);
  }, [
    size, vp, config, plan, face1Blocks, face2Blocks, nccBlocks, drillPoints, padOverlays, copperTracks,
    clearanceProblems, heightmap, showHeatmap, showCopperView, showRapids, showProblems,
    activeFace, showDrills, showCutout, mode, selectedBlockIds, scrubIndex, rulerPts, cursorCnc, marquee,
    spindlePos, liveProbePoint, simToolPos, traceStart, drawTraceWidthMm, addPadDiaMm, scissorsDrag, rectDrag,
  ]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    const [cx, cy] = screenToCnc(sx, sy, vp);
    const newScale = Math.max(0.5, Math.min(45, vp.scale * (e.deltaY < 0 ? 1.15 : 0.87)));
    setVp({ scale: newScale, offsetX: sx - cx * newScale, offsetY: sy + cy * newScale });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    const [cx, cy] = screenToCnc(sx, sy, vp);

    if (e.button === 1 || e.button === 2 || e.shiftKey) {
      panRef.current = { active: true, sx: e.clientX, sy: e.clientY, ox: vp.offsetX, oy: vp.offsetY };
      return;
    }
    if (mode === "move_board" && plan) {
      boardDragRef.current = { active: true, startCncX: cx, startCncY: cy, origXMin: plan.work_bbox[0], origYMin: plan.work_bbox[1] };
      return;
    }
    if (mode === "select_block") {
      marqueeStartRef.current = { active: true, sx, sy };
    }
    if (mode === "scissors_cut") {
      scissorsStartRef.current = { active: true, sx, sy };
    }
    if (mode === "add_zone") {
      rectStartRef.current = { active: true, sx, sy, kind: "zone" };
    }
    if (mode === "wipe_copper") {
      rectStartRef.current = { active: true, sx, sy, kind: "wipe" };
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    const cnc = screenToCnc(sx, sy, vp);
    setCursorCnc(cnc);

    if (panRef.current.active) {
      setVp((prev) => ({
        ...prev,
        offsetX: panRef.current.ox + (e.clientX - panRef.current.sx),
        offsetY: panRef.current.oy + (e.clientY - panRef.current.sy),
      }));
      return;
    }
    if (boardDragRef.current.active) {
      const dx = cnc[0] - boardDragRef.current.startCncX;
      const dy = cnc[1] - boardDragRef.current.startCncY;
      onMoveBoardCustomXY(
        Number((boardDragRef.current.origXMin + dx).toFixed(2)),
        Number((boardDragRef.current.origYMin + dy).toFixed(2))
      );
      return;
    }
    if (marqueeStartRef.current.active) {
      const distPx = Math.hypot(sx - marqueeStartRef.current.sx, sy - marqueeStartRef.current.sy);
      if (distPx > 6) {
        setMarquee({ x0: marqueeStartRef.current.sx, y0: marqueeStartRef.current.sy, x1: sx, y1: sy });
      }
      return;
    }
    if (scissorsStartRef.current.active) {
      setScissorsDrag({ x0: scissorsStartRef.current.sx, y0: scissorsStartRef.current.sy, x1: sx, y1: sy });
      return;
    }
    if (rectStartRef.current.active) {
      setRectDrag({ x0: rectStartRef.current.sx, y0: rectStartRef.current.sy, x1: sx, y1: sy, kind: rectStartRef.current.kind });
      return;
    }

    // Hover pad inspector
    let found: PadOverlay | null = null;
    for (const p of padOverlays) {
      if (Math.hypot(p.x - cnc[0], p.y - cnc[1]) < Math.max(1.5, Math.max(p.w, p.h) / 2)) {
        found = p;
        break;
      }
    }
    setHoverPad(found);
  };

  const handleMouseUp = () => {
    panRef.current.active = false;
    boardDragRef.current.active = false;
    if (marqueeStartRef.current.active && marquee) {
      const [c0x, c0y] = screenToCnc(Math.min(marquee.x0, marquee.x1), Math.max(marquee.y0, marquee.y1), vp);
      const [c1x, c1y] = screenToCnc(Math.max(marquee.x0, marquee.x1), Math.min(marquee.y0, marquee.y1), vp);
      const blocks = activeFace === "face1" ? face1Blocks : face2Blocks;
      const hitIds = blocks
        .filter((b) => !b.deleted && b.bbox[2] >= c0x && b.bbox[0] <= c1x && b.bbox[3] >= c0y && b.bbox[1] <= c1y)
        .map((b) => b.id);
      onSelectBlocks(hitIds);
      setMarquee(null);
    }
    if (scissorsStartRef.current.active && scissorsDrag) {
      const [c0x, c0y] = screenToCnc(scissorsDrag.x0, scissorsDrag.y0, vp);
      const [c1x, c1y] = screenToCnc(scissorsDrag.x1, scissorsDrag.y1, vp);
      if (Math.hypot(c1x - c0x, c1y - c0y) > 0.5) {
        onScissorsCut?.(Number(c0x.toFixed(3)), Number(c0y.toFixed(3)), Number(c1x.toFixed(3)), Number(c1y.toFixed(3)));
      }
      setScissorsDrag(null);
    }
    if (rectStartRef.current.active && rectDrag) {
      const [c0x, c0y] = screenToCnc(Math.min(rectDrag.x0, rectDrag.x1), Math.max(rectDrag.y0, rectDrag.y1), vp);
      const [c1x, c1y] = screenToCnc(Math.max(rectDrag.x0, rectDrag.x1), Math.min(rectDrag.y0, rectDrag.y1), vp);
      if (Math.abs(c1x - c0x) > 0.8 && Math.abs(c1y - c0y) > 0.8) {
        if (rectDrag.kind === "zone") {
          onAddCustomZone?.(Number(c0x.toFixed(3)), Number(c0y.toFixed(3)), Number(c1x.toFixed(3)), Number(c1y.toFixed(3)));
        } else {
          onAddWipeArea?.(Number(c0x.toFixed(3)), Number(c0y.toFixed(3)), Number(c1x.toFixed(3)), Number(c1y.toFixed(3)));
        }
      }
      setRectDrag(null);
    }
    marqueeStartRef.current.active = false;
    scissorsStartRef.current.active = false;
    rectStartRef.current.active = false;
  };

  const handleClick = (e: React.MouseEvent) => {
    if (e.shiftKey || !plan || marquee) return;
    const rect = canvasRef.current!.getBoundingClientRect();
    const [cx, cy] = screenToCnc(e.clientX - rect.left, e.clientY - rect.top, vp);

    if (mode === "ruler") {
      setRulerPts((prev) => (!prev[0] || prev[1] ? [[cx, cy], null] : [prev[0], [cx, cy]]));
      return;
    }

    if (mode === "draw_trace") {
      if (!traceStart) {
        setTraceStart([Number(cx.toFixed(3)), Number(cy.toFixed(3))]);
      } else {
        onAddCustomTrack?.(traceStart[0], traceStart[1], Number(cx.toFixed(3)), Number(cy.toFixed(3)));
        setTraceStart(null);
      }
      return;
    }

    if (mode === "add_pad") {
      onAddCustomPad?.(Number(cx.toFixed(3)), Number(cy.toFixed(3)));
      return;
    }

    if (mode === "edit_copper") {
      // Find closest copper track segment
      let bestIdx = -1;
      let bestDist = 3.0;
      for (const tr of copperTracks) {
        if (tr.index === undefined || tr.index < 0) continue;
        const dx = tr.x2 - tr.x1, dy = tr.y2 - tr.y1;
        const len2 = dx * dx + dy * dy;
        const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((cx - tr.x1) * dx + (cy - tr.y1) * dy) / len2)) : 0;
        const px = tr.x1 + t * dx, py = tr.y1 + t * dy;
        const d = Math.hypot(cx - px, cy - py);
        if (d < bestDist) { bestDist = d; bestIdx = tr.index; }
      }
      if (bestIdx >= 0) {
        if (e.altKey || e.ctrlKey) onWidenTrack?.(bestIdx);
        else onToggleDeleteTrack?.(bestIdx);
      }
      return;
    }

    if (mode === "edit_drills") {
      if (e.ctrlKey || e.altKey) {
        onAddCustomDrill(Number(cx.toFixed(3)), Number(cy.toFixed(3)));
        return;
      }
      let bestPad: PadOverlay | null = null;
      let bestDist = 3.5;
      for (const p of padOverlays) {
        if (p.drill <= 0 || p.index < 0) continue;
        const d = Math.hypot(p.x - cx, p.y - cy);
        if (d < bestDist) { bestDist = d; bestPad = p; }
      }
      if (bestPad) onToggleDeleteDrill(bestPad.index);
      return;
    }

    if (mode === "pick_test_hole" && drillPoints.length > 0) {
      let best = drillPoints[0], bestDist = Infinity;
      for (const pt of drillPoints) {
        const d = Math.hypot(pt[0] - cx, pt[1] - cy);
        if (d < bestDist) { bestDist = d; best = pt; }
      }
      if (bestDist < 12) onPickTestHole(best);
      return;
    }

    if (mode === "add_tab") {
      const [wx0, wy0, wx1, wy1] = plan.work_bbox;
      // Check if clicking an existing tab to delete it
      for (let i = 0; i < config.cutout.custom_tabs.length; i++) {
        const t = config.cutout.custom_tabs[i];
        let tx = (wx0 + wx1) / 2, ty = (wy0 + wy1) / 2;
        if (t.edge === "bottom") { tx = t.position_mm; ty = wy0; }
        else if (t.edge === "top") { tx = t.position_mm; ty = wy1; }
        else if (t.edge === "left") { tx = wx0; ty = t.position_mm; }
        else if (t.edge === "right") { tx = wx1; ty = t.position_mm; }
        if (Math.hypot(tx - cx, ty - cy) < 5.0) {
          onDeleteCustomTab(i);
          return;
        }
      }
      const dists: Array<{ edge: CustomTab["edge"]; d: number; pos: number }> = [
        { edge: "bottom", d: Math.abs(cy - wy0), pos: cx },
        { edge: "top", d: Math.abs(cy - wy1), pos: cx },
        { edge: "left", d: Math.abs(cx - wx0), pos: cy },
        { edge: "right", d: Math.abs(cx - wx1), pos: cy },
      ];
      dists.sort((a, b) => a.d - b.d);
      if (dists[0].d < 15) {
        onAddCustomTab({ edge: dists[0].edge, position_mm: Number(dists[0].pos.toFixed(2)), width_mm: config.cutout.tab_width_mm });
      }
      return;
    }

    if (mode === "select_block") {
      const blocks = activeFace === "face1" ? face1Blocks : face2Blocks;
      let bestId: number | null = null, bestDist = 4.5;
      for (const b of blocks) {
        if (b.deleted) continue;
        for (const [px, py] of b.points) {
          const d = Math.hypot(px - cx, py - cy);
          if (d < bestDist) { bestDist = d; bestId = b.id; }
        }
      }
      if (bestId !== null) onToggleBlockSelect(bestId);
    }
  };

  const cursorStyle =
    mode === "move_board" ? "grab" : mode === "ruler" ? "crosshair" : mode === "select_block" ? "crosshair" : "pointer";

  return (
    <div ref={containerRef} style={{ position: "relative", flex: 1, minHeight: 0 }}>
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block", cursor: cursorStyle }}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onClick={handleClick}
        onContextMenu={(e) => e.preventDefault()}
      />

      {hoverPad && (
        <div
          dir="ltr"
          style={{
            position: "absolute",
            top: 10,
            left: 12,
            background: "rgba(2, 6, 23, 0.92)",
            border: "1px solid #38bdf8",
            borderRadius: 7,
            padding: "4px 9px",
            fontSize: 11,
            fontFamily: "monospace",
            color: "#e2e8f0",
            pointerEvents: "none",
          }}
        >
          <b>{hoverPad.ref}.{hoverPad.pad}</b> | Net: <span style={{ color: "#4ade80" }}>{hoverPad.net || "NC"}</span> | Pad: {hoverPad.w}×{hoverPad.h}mm | Drill: {hoverPad.drill}mm | ({hoverPad.x.toFixed(2)}, {hoverPad.y.toFixed(2)})
        </div>
      )}

      <div
        dir="ltr"
        style={{
          position: "absolute",
          top: 14,
          left: 14,
          background: "rgba(20, 22, 26, 0.92)",
          backdropFilter: "blur(8px)",
          border: "1px solid rgba(255, 255, 255, 0.08)",
          borderRadius: 9,
          padding: "5px 10px",
          fontSize: 11.5,
          fontFamily: "var(--font-mono)",
          color: "#9aa2b1",
          display: "flex",
          gap: 8,
          alignItems: "center",
          zIndex: 14,
        }}
      >
        <span>
          {cursorCnc ? `X: ${cursorCnc[0].toFixed(2)} mm | Y: ${cursorCnc[1].toFixed(2)} mm` : "Shift+Drag Pan | Scroll Zoom"}
        </span>
        {rulerPts[0] && (
          <button className="btn btn-sm" style={{ padding: "1px 6px" }} onClick={() => setRulerPts([null, null])}>
            Clear Ruler
          </button>
        )}
        <button
          className="btn btn-sm"
          style={{ padding: "1px 6px" }}
          onClick={() =>
            setVp(fitStockToCanvas(size.w, size.h, config.machine.stock_width_mm, config.machine.stock_height_mm, config.machine.origin))
          }
        >
          Fit Bed
        </button>
      </div>
    </div>
  );
};
