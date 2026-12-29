"""Automated Pre-Flight CNC Safety Verifier (Bounds, Screws, Concentricity, Perimeter Nets)."""
from __future__ import annotations
import math
import re
from backend.models.machine import MachineProfile, OriginCorner
from backend.models.board import ParsedBoard, PreflightReport, PreflightIssue
from .coordinates import CoordinatePlan


def _extract_xy_moves(gcode: str) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    cur_x: float | None = None
    cur_y: float | None = None
    for line in gcode.splitlines():
        code = line.partition("(")[0].strip()
        if not code:
            continue
        mx = re.search(r"X([-\d.]+)", code)
        my = re.search(r"Y([-\d.]+)", code)
        if mx:
            cur_x = float(mx.group(1))
        if my:
            cur_y = float(my.group(1))
        if (mx or my) and cur_x is not None and cur_y is not None:
            # Skip final home/origin return (0,0)
            if cur_x == 0.0 and cur_y == 0.0 and re.match(r"^G0*0\b", code):
                continue
            pts.append((cur_x, cur_y))
    return pts


def verify_job_outputs(
    files: dict[str, str],
    board: ParsedBoard | None,
    plan: CoordinatePlan,
    machine: MachineProfile,
    drc_error_count: int | None = None,
) -> PreflightReport:
    issues: list[PreflightIssue] = []

    # Determine valid machine travel box
    if machine.origin == OriginCorner.BOTTOM_RIGHT:
        env_x_min, env_x_max = -machine.stock_width_mm, 0.0
        env_y_min, env_y_max = 0.0, machine.stock_height_mm
    elif machine.origin == OriginCorner.BOTTOM_LEFT:
        env_x_min, env_x_max = 0.0, machine.stock_width_mm
        env_y_min, env_y_max = 0.0, machine.stock_height_mm
    elif machine.origin == OriginCorner.TOP_RIGHT:
        env_x_min, env_x_max = -machine.stock_width_mm, 0.0
        env_y_min, env_y_max = -machine.stock_height_mm, 0.0
    else:
        env_x_min, env_x_max = 0.0, machine.stock_width_mm
        env_y_min, env_y_max = -machine.stock_height_mm, 0.0

    min_screw_dist = float("inf")
    screws = [plan.screw_east, plan.screw_west]

    for fname, content in files.items():
        if "Fixing_2_Screws" in fname:
            continue
        pts = _extract_xy_moves(content)
        if not pts:
            continue

        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        # 1. Machine envelope check (allow 0.5mm numerical tolerance)
        if min(xs) < env_x_min - 0.5 or max(xs) > env_x_max + 0.5 or min(ys) < env_y_min - 0.5 or max(ys) > env_y_max + 0.5:
            issues.append(PreflightIssue(
                severity="error",
                code="OUT_OF_BOUNDS",
                file_name=fname,
                message=f"Toolpath X=[{min(xs):.2f}, {max(xs):.2f}] Y=[{min(ys):.2f}, {max(ys):.2f}] exceeds machine stock envelope.",
            ))

        # 2. Fixing screw collision check
        file_min_screw = min(
            math.hypot(px - sx, py - sy)
            for px, py in pts
            for sx, sy in screws
        )
        min_screw_dist = min(min_screw_dist, file_min_screw)
        if file_min_screw < machine.screw_safe_clearance_mm:
            issues.append(PreflightIssue(
                severity="error",
                code="SCREW_COLLISION",
                file_name=fname,
                message=f"Toolpath passes within {file_min_screw:.2f}mm of a fixing screw (minimum safe clearance: {machine.screw_safe_clearance_mm:.1f}mm).",
            ))

        # 3. GRBL syntax sanity check
        if re.search(r"\bM0*6\b", content):
            issues.append(PreflightIssue(
                severity="error",
                code="GRBL_M6_FOUND",
                file_name=fname,
                message="Unsupported M6 tool-change command found in GRBL output.",
            ))

    # 4. Perimeter bus preservation check (Review Focus #1: e.g. +3.3V bus)
    perimeter_verified: list[str] = []
    face1_name = next((k for k in files if "01_Face1" in k and "DeepCut" not in k), None)
    if board and board.perimeter_nets and face1_name:
        f1_pts = _extract_xy_moves(files[face1_name])
        if f1_pts:
            fx0, fx1 = min(p[0] for p in f1_pts), max(p[0] for p in f1_pts)
            fy0, fy1 = min(p[1] for p in f1_pts), max(p[1] for p in f1_pts)
            wx0, wy0, wx1, wy1 = plan.work_bbox
            # Check that Face 1 contours reach near the outer edges (within 4mm of work bbox)
            touches_edges = (
                abs(fx0 - wx0) <= 4.0 and abs(fx1 - wx1) <= 4.0
                and abs(fy0 - wy0) <= 4.0 and abs(fy1 - wy1) <= 4.0
            )
            if touches_edges:
                perimeter_verified = list(board.perimeter_nets)
            else:
                issues.append(PreflightIssue(
                    severity="warning",
                    code="PERIMETER_TRACK_MISSING",
                    file_name=face1_name,
                    message=f"Face 1 extents do not reach board perimeter; verify nets: {', '.join(board.perimeter_nets)}",
                ))

    # 5. Drill-to-pad concentricity check
    max_drill_offset: float | None = None
    drill_f1_name = next((k for k in files if "03_ThroughHole_Drills_Unified_Face1" in k), None)
    if board and drill_f1_name:
        drill_pts = _extract_xy_moves(files[drill_f1_name])
        pth_pads = [p for p in board.pads if p.drill_mm > 0]
        if drill_pts and pth_pads:
            wx0, wy0, wx1, wy1 = plan.work_bbox
            # Map KiCad pad positions to Face 1 CNC space (mirrored X relative to board right edge for Bottom-Right)
            neg_x = plan.origin in (OriginCorner.BOTTOM_RIGHT, OriginCorner.TOP_RIGHT)
            expected_pads: list[tuple[float, float]] = []
            for p in pth_pads:
                rel_x = p.abs_x_mm - board.min_x_mm
                rel_y = board.max_y_mm - p.abs_y_mm  # KiCad +Y is down; CNC +Y is up
                # Face 1 (back.ngc) is mirrored in X by pcb2gcode around mirror_axis
                mirrored_rel_x = board.width_mm - rel_x
                if neg_x:
                    cx = wx1 - mirrored_rel_x
                else:
                    cx = wx0 + mirrored_rel_x
                cy = wy0 + rel_y
                expected_pads.append((cx, cy))

            offsets = [
                min(math.hypot(dx - ex, dy - ey) for ex, ey in expected_pads)
                for dx, dy in drill_pts
            ]
            max_drill_offset = round(max(offsets), 4)
            if max_drill_offset > 0.25:
                issues.append(PreflightIssue(
                    severity="warning",
                    code="DRILL_CONCENTRICITY_DRIFT",
                    file_name=drill_f1_name,
                    message=f"Max drill-to-pad offset is {max_drill_offset:.3f}mm (threshold 0.25mm).",
                ))

    ok = not any(i.severity == "error" for i in issues)
    return PreflightReport(
        ok=ok,
        issues=issues,
        max_drill_offset_mm=max_drill_offset,
        min_screw_clearance_mm=round(min_screw_dist, 3) if min_screw_dist != float("inf") else plan.min_screw_clearance_mm,
        perimeter_nets_verified=perimeter_verified,
        drc_error_count=drc_error_count,
    )
