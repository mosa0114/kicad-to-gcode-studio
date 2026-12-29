import React, { useEffect, useRef, useState } from "react";
import type { CoordinatePlan, CustomTab, HeightMapGrid, JobConfig, PreviewBlock } from "../types/studio";
import { cncToScreen, fitStockToCanvas, getStockBounds, screenToCnc, type ViewportTransform } from "../utils/canvasMath";

export type CanvasMode = "select_block" | "pick_test_hole" | "add_tab";

interface CamCanvasProps {
  config: JobConfig;
  plan: CoordinatePlan | null;
  face1Blocks: PreviewBlock[];
  face2Blocks: PreviewBlock[];
  drillPoints: [number, number][];
  heightmap: HeightMapGrid | null;
  showHeatmap: boolean;
  activeFace: "face1" | "face2";
  showDrills: boolean;
  showCutout: boolean;
  mode: CanvasMode;
  selectedBlockIds: number[];
  scrubIndex: number | null;
  onToggleBlockSelect: (blockId: number) => void;
  onPickTestHole: (xy: [number, number]) => void;
  onAddCustomTab: (tab: CustomTab) => void;
}

export const CamCanvas: React.FC<CamCanvasProps> = ({
  config,
  plan,
  face1Blocks,
  face2Blocks,
  drillPoints,
  heightmap,
  showHeatmap,
  activeFace,
  showDrills,
  showCutout,
  mode,
  selectedBlockIds,
  scrubIndex,
  onToggleBlockSelect,
  onPickTestHole,
  onAddCustomTab,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 560 });
  const [vp, setVp] = useState<ViewportTransform>(() =>
    fitStockToCanvas(800, 560, config.machine.stock_width_mm, config.machine.stock_height_mm, config.machine.origin)
  );
  const [cursorCnc, setCursorCnc] = useState<[number, number] | null>(null);
  const dragRef = useRef<{ active: boolean; sx: number; sy: number; ox: number; oy: number }>({
    active: false, sx: 0, sy: 0, ox: 0, oy: 0,
  });

  // Resize observer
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

  // Draw viewport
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

    // Background
    ctx.fillStyle = "#060b16";
    ctx.fillRect(0, 0, size.w, size.h);

    const { stock_width_mm: sw, stock_height_mm: sh, origin } = config.machine;
    const [sxMin, syMin, sxMax, syMax] = getStockBounds(sw, sh, origin);
    const [bx0, by1] = cncToScreen(sxMin, syMin, vp);
    const [bx1, by0] = cncToScreen(sxMax, syMax, vp);

    // 1. Copper Stock FR4 Sheet
    ctx.fillStyle = "#2b1912";
    ctx.strokeStyle = "#b45309";
    ctx.lineWidth = 1.5;
    ctx.fillRect(bx0, by0, bx1 - bx0, by1 - by0);
    ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);

    // 10mm Grid
    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    for (let x = Math.ceil(sxMin / 10) * 10; x <= sxMax; x += 10) {
      const [gx] = cncToScreen(x, 0, vp);
      ctx.moveTo(gx, by0);
      ctx.lineTo(gx, by1);
    }
    for (let y = Math.ceil(syMin / 10) * 10; y <= syMax; y += 10) {
      const [, gy] = cncToScreen(0, y, vp);
      ctx.moveTo(bx0, gy);
      ctx.lineTo(bx1, gy);
    }
    ctx.stroke();

    // 1.5 bCNC Z-Height Autolevel Heatmap Overlay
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
          // Blue (low) -> Green (mid) -> Red (high)
          const r = Math.round(t > 0.5 ? 255 : t * 2 * 255);
          const g = Math.round(t < 0.5 ? t * 2 * 220 : (1 - t) * 2 * 220);
          const b = Math.round(t < 0.5 ? (1 - t * 2) * 255 : 40);
          const [x0s, y1s] = cncToScreen(heightmap.x_coords[ix], heightmap.y_coords[iy], vp);
          const [x1s, y0s] = cncToScreen(heightmap.x_coords[ix + 1], heightmap.y_coords[iy + 1], vp);
          ctx.fillStyle = `rgba(${r},${g},${b},0.28)`;
          ctx.fillRect(x0s, y0s, x1s - x0s, y1s - y0s);
        }
      }
      ctx.font = "9px monospace";
      for (let iy = 0; iy < heightmap.y_coords.length; iy++) {
        for (let ix = 0; ix < heightmap.x_coords.length; ix++) {
          const [px, py] = cncToScreen(heightmap.x_coords[ix], heightmap.y_coords[iy], vp);
          const zv = heightmap.z_matrix[iy]?.[ix] ?? 0;
          ctx.fillStyle = "#fde047";
          ctx.beginPath();
          ctx.arc(px, py, 2.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillText(zv >= 0 ? `+${zv.toFixed(3)}` : zv.toFixed(3), px + 4, py - 3);
        }
      }
    }

    // 2. Flip Axis & Centerline
    if (plan) {
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
      ctx.lineWidth = 1;
      const [fx] = cncToScreen(plan.flip_axis_x, 0, vp);
      ctx.beginPath();
      ctx.moveTo(fx, by0);
      ctx.lineTo(fx, by1);
      ctx.stroke();

      const [, cy] = cncToScreen(0, plan.centerline_y, vp);
      ctx.beginPath();
      ctx.moveTo(bx0, cy);
      ctx.lineTo(bx1, cy);
      ctx.stroke();
      ctx.restore();

      // 3. Fixing Screws + Safety Clearance Rings
      for (const [label, pt] of [
        ["East Screw", plan.screw_east],
        ["West Screw", plan.screw_west],
      ] as const) {
        const [px, py] = cncToScreen(pt[0], pt[1], vp);
        // Safe clearance halo
        ctx.beginPath();
        ctx.arc(px, py, config.machine.screw_safe_clearance_mm * vp.scale, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(239, 68, 68, 0.35)";
        ctx.lineWidth = 1;
        ctx.stroke();
        // Screw hole
        ctx.beginPath();
        ctx.arc(px, py, Math.max(4, (config.machine.screw_diameter_mm / 2) * vp.scale), 0, Math.PI * 2);
        ctx.fillStyle = "#ef4444";
        ctx.fill();
        ctx.fillStyle = "#fca5a5";
        ctx.font = "10px monospace";
        const labelX = label.startsWith("West") ? px + 8 : px - 68;
        ctx.fillText(label, labelX, py - 10);
      }

      // 4. Cutout Outline + Panel Dividing Slots + Tabs
      if (showCutout && config.cutout.enabled) {
        const [wx0, wy0, wx1, wy1] = plan.work_bbox;
        const [cx0, cy1] = cncToScreen(wx0, wy0, vp);
        const [cx1, cy0] = cncToScreen(wx1, wy1, vp);
        ctx.strokeStyle = "#f59e0b";
        ctx.lineWidth = 1.6;
        ctx.strokeRect(cx0, cy0, cx1 - cx0, cy1 - cy0);

        // Panel horizontal dividers
        if (config.panel.rows > 1) {
          const singleH = (plan.board_height_mm - config.panel.gap_mm * (config.panel.rows - 1)) / config.panel.rows;
          for (let r = 1; r < config.panel.rows; r++) {
            const yd = wy0 + r * singleH + (r - 0.5) * config.panel.gap_mm;
            const [, sy] = cncToScreen(0, yd, vp);
            ctx.beginPath();
            ctx.moveTo(cx0, sy);
            ctx.lineTo(cx1, sy);
            ctx.stroke();
          }
        }

        // Render custom tabs
        ctx.fillStyle = "#fde047";
        for (const t of config.cutout.custom_tabs) {
          let tx = (wx0 + wx1) / 2;
          let ty = (wy0 + wy1) / 2;
          if (t.edge === "bottom") { tx = t.position_mm; ty = wy0; }
          else if (t.edge === "top") { tx = t.position_mm; ty = wy1; }
          else if (t.edge === "left") { tx = wx0; ty = t.position_mm; }
          else if (t.edge === "right") { tx = wx1; ty = t.position_mm; }
          const [tsx, tsy] = cncToScreen(tx, ty, vp);
          ctx.fillRect(tsx - 4, tsy - 4, 8, 8);
        }
      }
    }

    // 5. Milling Contours (bCNC Blocks!)
    const blocks = activeFace === "face1" ? face1Blocks : face2Blocks;
    const selectedSet = new Set(selectedBlockIds);
    const disabledSet = new Set(config.staging.disabled_block_ids);
    const limit = scrubIndex !== null ? scrubIndex + 1 : blocks.length;

    blocks.forEach((b, idx) => {
      if (idx >= limit || b.points.length < 2) return;
      const isSelected = selectedSet.has(b.id);
      const isDisabled = disabledSet.has(b.id) || !b.enabled;

      ctx.beginPath();
      const [p0x, p0y] = cncToScreen(b.points[0][0], b.points[0][1], vp);
      ctx.moveTo(p0x, p0y);
      for (let i = 1; i < b.points.length; i++) {
        const [px, py] = cncToScreen(b.points[i][0], b.points[i][1], vp);
        ctx.lineTo(px, py);
      }

      if (isSelected) {
        ctx.strokeStyle = "#facc15";
        ctx.lineWidth = 2.4;
      } else if (isDisabled) {
        ctx.strokeStyle = "rgba(100, 116, 139, 0.35)";
        ctx.lineWidth = 1;
      } else {
        ctx.strokeStyle = activeFace === "face1" ? "#38bdf8" : "#34d399";
        ctx.lineWidth = 1.3;
      }
      ctx.stroke();
    });

    // 6. Drill Holes + Stage_00 Test Hole marker
    if (showDrills && drillPoints.length > 0) {
      for (const [dx, dy] of drillPoints) {
        const [px, py] = cncToScreen(dx, dy, vp);
        ctx.beginPath();
        ctx.arc(px, py, Math.max(2.2, 0.55 * vp.scale), 0, Math.PI * 2);
        ctx.fillStyle = "#e2e8f0";
        ctx.fill();
      }
      if (config.staging.test_hole_xy) {
        const [tx, ty] = cncToScreen(config.staging.test_hole_xy[0], config.staging.test_hole_xy[1], vp);
        ctx.beginPath();
        ctx.arc(tx, ty, 8, 0, Math.PI * 2);
        ctx.strokeStyle = "#22c55e";
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.fillStyle = "#4ade80";
        ctx.font = "bold 10px monospace";
        ctx.fillText("STAGE 00", tx + 10, ty + 3);
      }
    }

    // 7. Origin (0,0) Axis Marker
    const [ox, oy] = cncToScreen(0, 0, vp);
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox + 22, oy); ctx.stroke();
    ctx.strokeStyle = "#22c55e";
    ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox, oy - 22); ctx.stroke();
    ctx.fillStyle = "#f8fafc";
    ctx.font = "bold 10px monospace";
    ctx.fillText("(0,0)", ox + 4, oy + 12);
  }, [size, vp, config, plan, face1Blocks, face2Blocks, drillPoints, heightmap, showHeatmap, activeFace, showDrills, showCutout, selectedBlockIds, scrubIndex]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [cx, cy] = screenToCnc(sx, sy, vp);
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    const newScale = Math.max(0.5, Math.min(40, vp.scale * factor));
    setVp({
      scale: newScale,
      offsetX: sx - cx * newScale,
      offsetY: sy + cy * newScale,
    });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button === 1 || e.button === 2 || e.shiftKey) {
      dragRef.current = { active: true, sx: e.clientX, sy: e.clientY, ox: vp.offsetX, oy: vp.offsetY };
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    setCursorCnc(screenToCnc(sx, sy, vp));
    if (dragRef.current.active) {
      setVp((prev) => ({
        ...prev,
        offsetX: dragRef.current.ox + (e.clientX - dragRef.current.sx),
        offsetY: dragRef.current.oy + (e.clientY - dragRef.current.sy),
      }));
    }
  };

  const handleMouseUp = () => {
    dragRef.current.active = false;
  };

  const handleClick = (e: React.MouseEvent) => {
    if (e.shiftKey || !plan) return;
    const rect = canvasRef.current!.getBoundingClientRect();
    const [cx, cy] = screenToCnc(e.clientX - rect.left, e.clientY - rect.top, vp);

    if (mode === "pick_test_hole" && drillPoints.length > 0) {
      let best = drillPoints[0];
      let bestDist = Infinity;
      for (const pt of drillPoints) {
        const d = Math.hypot(pt[0] - cx, pt[1] - cy);
        if (d < bestDist) {
          bestDist = d;
          best = pt;
        }
      }
      if (bestDist < 12) onPickTestHole(best);
      return;
    }

    if (mode === "add_tab") {
      const [wx0, wy0, wx1, wy1] = plan.work_bbox;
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

    // Default: bCNC Block Selection
    const blocks = activeFace === "face1" ? face1Blocks : face2Blocks;
    let bestId: number | null = null;
    let bestDist = 5.0; // within 5mm
    for (const b of blocks) {
      for (const [px, py] of b.points) {
        const d = Math.hypot(px - cx, py - cy);
        if (d < bestDist) {
          bestDist = d;
          bestId = b.id;
        }
      }
    }
    if (bestId !== null) onToggleBlockSelect(bestId);
  };

  return (
    <div ref={containerRef} style={{ position: "relative", flex: 1, minHeight: 0 }}>
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block", cursor: mode === "select_block" ? "crosshair" : "pointer" }}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onClick={handleClick}
        onContextMenu={(e) => e.preventDefault()}
      />
      <div
        style={{
          position: "absolute",
          bottom: 10,
          left: 12,
          background: "rgba(15,23,42,0.88)",
          border: "1px solid #334155",
          borderRadius: 8,
          padding: "4px 10px",
          fontSize: 11,
          fontFamily: "monospace",
          display: "flex",
          gap: 12,
        }}
      >
        <span>
          {cursorCnc ? `X: ${cursorCnc[0].toFixed(2)} mm | Y: ${cursorCnc[1].toFixed(2)} mm` : "Shift+Drag للتحريك | Scroll للتكبير"}
        </span>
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
