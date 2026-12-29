/**
 * Interactive 3D PCB & Toolpath Visualizer (gSender / OpenBuilds CONTROL / KiCad 3D style)
 * Zero-WebGL-crash pure hardware-accelerated 2D Canvas 3D perspective projection engine:
 * - Drag to Orbit 360° (Yaw & Pitch), Scroll to Zoom
 * - Camera presets: Isometric, Top, Front, Side
 * - Renders 1.6mm FR4 PCB slab with 3D thickness, copper traces & pads, through-hole drills,
 *   isolation contours, NCC Rub-Out hatch lines, and 3D rapid G0 lift arcs above Z!
 */

import React, { useEffect, useRef, useState } from "react";
import type { CoordinatePlan, CopperTrackOverlay, PadOverlay, PreviewBlock } from "../types/studio";

interface Pcb3DViewerProps {
  plan: CoordinatePlan | null;
  blocks: PreviewBlock[];
  nccBlocks?: PreviewBlock[];
  tracks: CopperTrackOverlay[];
  pads: PadOverlay[];
  drills: [number, number][];
  showRapids: boolean;
}

export const Pcb3DViewer: React.FC<Pcb3DViewerProps> = ({
  plan,
  blocks,
  nccBlocks = [],
  tracks,
  pads,
  drills,
  showRapids,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 900, h: 600 });
  const [yaw, setYaw] = useState(-0.55); // radians
  const [pitch, setPitch] = useState(0.72); // radians
  const [zoom, setZoom] = useState(1.0);
  const dragRef = useRef<{ active: boolean; sx: number; sy: number; y0: number; p0: number }>({
    active: false,
    sx: 0,
    sy: 0,
    y0: 0,
    p0: 0,
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setSize({ w: Math.max(300, Math.floor(r.width)), h: Math.max(300, Math.floor(r.height)) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !plan) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.w * dpr;
    canvas.height = size.h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.direction = "ltr";

    // Quiet Precision Graphite studio backdrop
    const bg = ctx.createRadialGradient(size.w * 0.5, size.h * 0.45, 40, size.w * 0.5, size.h * 0.5, size.w * 0.72);
    bg.addColorStop(0, "#171a20");
    bg.addColorStop(1, "#0d0e11");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size.w, size.h);

    const [bx0, by0, bx1, by1] = plan.work_bbox;
    const cx = (bx0 + bx1) / 2;
    const cy = (by0 + by1) / 2;
    const span = Math.max(40, bx1 - bx0, by1 - by0);
    const scaleBase = (Math.min(size.w, size.h) * 0.62 * zoom) / span;

    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch), sinP = Math.sin(pitch);

    const project = (x: number, y: number, z: number): [number, number, number] => {
      const lx = x - cx;
      const ly = y - cy;
      // Rotate around Z (yaw)
      const x1 = lx * cosY - ly * sinY;
      const y1 = lx * sinY + ly * cosY;
      // Rotate around X (pitch)
      const y2 = y1 * cosP - z * sinP;
      const z2 = y1 * sinP + z * cosP;
      const persp = 900 / (900 - z2 * scaleBase * 0.25);
      return [
        size.w / 2 + x1 * scaleBase * persp,
        size.h / 2 - y2 * scaleBase * persp,
        z2,
      ];
    };

    // 1. Subtle 3D Grid Floor
    ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
    ctx.lineWidth = 1;
    const gridPad = 30;
    for (let gx = Math.floor((bx0 - gridPad) / 10) * 10; gx <= bx1 + gridPad; gx += 10) {
      const [sx1, sy1] = project(gx, by0 - gridPad, -1.7);
      const [sx2, sy2] = project(gx, by1 + gridPad, -1.7);
      ctx.beginPath(); ctx.moveTo(sx1, sy1); ctx.lineTo(sx2, sy2); ctx.stroke();
    }
    for (let gy = Math.floor((by0 - gridPad) / 10) * 10; gy <= by1 + gridPad; gy += 10) {
      const [sx1, sy1] = project(bx0 - gridPad, gy, -1.7);
      const [sx2, sy2] = project(bx1 + gridPad, gy, -1.7);
      ctx.beginPath(); ctx.moveTo(sx1, sy1); ctx.lineTo(sx2, sy2); ctx.stroke();
    }

    // 2. 3D FR4 PCB Slab (1.6mm thickness with 4 side faces + top copper/soldermask face)
    const thickness = 1.6;
    const topCorners: [number, number, number][] = [
      [bx0, by0, 0],
      [bx1, by0, 0],
      [bx1, by1, 0],
      [bx0, by1, 0],
    ];
    const botCorners: [number, number, number][] = topCorners.map(([x, y]) => [x, y, -thickness]);

    const drawQuad = (pts: [number, number, number][], fill: string, stroke?: string) => {
      const p2 = pts.map(([x, y, z]) => project(x, y, z));
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(p2[0][0], p2[0][1]);
      for (let i = 1; i < p2.length; i++) ctx.lineTo(p2[i][0], p2[i][1]);
      ctx.closePath();
      ctx.fill();
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    };

    // Draw bottom shadow & side walls of FR4 board
    drawQuad(botCorners, "rgba(2, 6, 23, 0.55)");
    for (let i = 0; i < 4; i++) {
      const n = (i + 1) % 4;
      drawQuad([topCorners[i], topCorners[n], botCorners[n], botCorners[i]], i % 2 === 0 ? "#854d0e" : "#713f12", "#a16207");
    }
    // Draw top FR4 green-emerald substrate
    drawQuad(topCorners, "#0d3b26", "#f59e0b");

    // 3. 3D Metallic Copper Traces & Pads on top surface (z = 0.08)
    ctx.lineCap = "round";
    for (const tr of tracks) {
      if (tr.deleted) continue;
      const [sx1, sy1] = project(tr.x1, tr.y1, 0.08);
      const [sx2, sy2] = project(tr.x2, tr.y2, 0.08);
      ctx.strokeStyle = tr.custom ? "#fbbf24" : "#d97706";
      ctx.lineWidth = Math.max(1.5, tr.width * scaleBase * 0.85);
      ctx.beginPath();
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx2, sy2);
      ctx.stroke();
    }

    for (const po of pads) {
      if (po.deleted) continue;
      const [px, py] = project(po.x, po.y, 0.1);
      const pr = Math.max(2, (Math.min(po.w, po.h) / 2) * scaleBase * 0.85);
      ctx.fillStyle = "#f59e0b";
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4. NCC Rub-Out Copper Clearing Hatch Paths (magenta/purple)
    if (nccBlocks.length > 0) {
      ctx.strokeStyle = "rgba(217, 70, 239, 0.72)";
      ctx.lineWidth = 1.2;
      for (const nb of nccBlocks) {
        if (nb.points.length < 2) continue;
        const [x1, y1] = project(nb.points[0][0], nb.points[0][1], 0.14);
        const [x2, y2] = project(nb.points[1][0], nb.points[1][1], 0.14);
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }
    }

    // 5. Isolation Toolpaths (electric cyan) + Optional 3D Rapid G0 Travel Arcs at Z=+4mm
    let prevEnd: [number, number] | null = null;
    for (const blk of blocks) {
      if (!blk.enabled || blk.deleted || blk.points.length < 2) continue;
      if (showRapids && prevEnd) {
        const [a0x, a0y] = project(prevEnd[0], prevEnd[1], 0.15);
        const [a1x, a1y] = project(prevEnd[0], prevEnd[1], 4.5);
        const [b1x, b1y] = project(blk.points[0][0], blk.points[0][1], 4.5);
        const [b0x, b0y] = project(blk.points[0][0], blk.points[0][1], 0.15);
        ctx.strokeStyle = "rgba(248, 113, 113, 0.45)";
        ctx.lineWidth = 0.9;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(a0x, a0y); ctx.lineTo(a1x, a1y); ctx.lineTo(b1x, b1y); ctx.lineTo(b0x, b0y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      blk.points.forEach(([x, y], i) => {
        const [sx, sy] = project(x, y, 0.18);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();
      prevEnd = blk.points[blk.points.length - 1];
    }

    // 6. Through-Hole Drill Barrels (white top ring + dark center down through FR4)
    for (const [dx, dy] of drills) {
      const [tx, ty] = project(dx, dy, 0.15);
      const [bx, by] = project(dx, dy, -thickness);
      ctx.strokeStyle = "rgba(226, 232, 240, 0.35)";
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(bx, by); ctx.stroke();
      ctx.fillStyle = "#020617";
      ctx.beginPath(); ctx.arc(tx, ty, Math.max(1.5, 0.45 * scaleBase), 0, Math.PI * 2); ctx.fill();
    }

    // 7. 3D XYZ Axis Triad at Board Origin
    const [ox, oy] = project(bx0 - 6, by0 - 6, 0);
    const [xx, xy] = project(bx0 + 12, by0 - 6, 0);
    const [yx, yy] = project(bx0 - 6, by0 + 12, 0);
    const [zx, zy] = project(bx0 - 6, by0 - 6, 14);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ef4444"; ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(xx, xy); ctx.stroke();
    ctx.strokeStyle = "#22c55e"; ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(yx, yy); ctx.stroke();
    ctx.strokeStyle = "#38bdf8"; ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(zx, zy); ctx.stroke();
    ctx.font = "bold 11px monospace";
    ctx.fillStyle = "#ef4444"; ctx.fillText("X", xx + 3, xy);
    ctx.fillStyle = "#22c55e"; ctx.fillText("Y", yx + 3, yy);
    ctx.fillStyle = "#38bdf8"; ctx.fillText("Z", zx + 3, zy);
  }, [size, yaw, pitch, zoom, plan, blocks, nccBlocks, tracks, pads, drills, showRapids]);

  return (
    <div
      ref={containerRef}
      style={{ position: "relative", flex: 1, minHeight: 0, cursor: "grab" }}
      onMouseDown={(e) => {
        dragRef.current = { active: true, sx: e.clientX, sy: e.clientY, y0: yaw, p0: pitch };
      }}
      onMouseMove={(e) => {
        if (!dragRef.current.active) return;
        setYaw(dragRef.current.y0 + (e.clientX - dragRef.current.sx) * 0.008);
        setPitch(Math.max(0.05, Math.min(1.52, dragRef.current.p0 + (e.clientY - dragRef.current.sy) * 0.008)));
      }}
      onMouseUp={() => { dragRef.current.active = false; }}
      onMouseLeave={() => { dragRef.current.active = false; }}
      onWheel={(e) => {
        e.preventDefault();
        setZoom((z) => Math.max(0.4, Math.min(4.0, z * (e.deltaY < 0 ? 1.12 : 0.89))));
      }}
    >
      <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block" }} />
      <div
        dir="ltr"
        style={{
          position: "absolute",
          bottom: 16,
          left: 14,
          display: "flex",
          gap: 5,
          background: "rgba(20, 22, 26, 0.92)",
          backdropFilter: "blur(8px)",
          border: "1px solid rgba(255, 255, 255, 0.08)",
          borderRadius: 9,
          padding: "5px 10px",
          fontSize: 11.5,
          alignItems: "center",
          zIndex: 14,
        }}
      >
        <span style={{ color: "#94a3b8" }}>3D Orbit: Drag | Scroll Zoom</span>
        <button className="btn btn-sm" onClick={() => { setYaw(-0.55); setPitch(0.72); setZoom(1); }}>Iso</button>
        <button className="btn btn-sm" onClick={() => { setYaw(0); setPitch(0.05); setZoom(1.1); }}>Top</button>
        <button className="btn btn-sm" onClick={() => { setYaw(0); setPitch(1.35); setZoom(1.1); }}>Front</button>
        <button className="btn btn-sm" onClick={() => { setYaw(-1.57); setPitch(1.25); setZoom(1.1); }}>Side</button>
      </div>
    </div>
  );
};
