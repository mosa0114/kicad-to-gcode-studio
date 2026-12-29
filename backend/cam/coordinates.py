"""Coordinate mapping, screw auto-centering, mirror flip math, and bCNC 2-point Orient solver."""
from __future__ import annotations
import math
import re
from typing import Literal
from pydantic import BaseModel
from backend.models.machine import MachineProfile, OriginCorner
from backend.models.job import OffsetConfig, OrientConfig


class CoordinatePlan(BaseModel):
    origin: OriginCorner
    stock_width_mm: float
    stock_height_mm: float
    board_width_mm: float
    board_height_mm: float
    flip_axis_x: float
    centerline_y: float
    shift_x: float
    shift_y: float
    work_bbox: tuple[float, float, float, float]  # (x_min, y_min, x_max, y_max)
    screw_east: tuple[float, float]
    screw_west: tuple[float, float]
    min_screw_clearance_mm: float


class OrientTransform(BaseModel):
    angle_rad: float
    angle_deg: float
    tx: float
    ty: float


def compute_coordinate_plan(
    board_w: float,
    board_h: float,
    machine: MachineProfile,
    offsets: OffsetConfig,
) -> CoordinatePlan:
    sw = machine.stock_width_mm
    sh = machine.stock_height_mm
    m = machine.screw_margin_mm

    if machine.origin == OriginCorner.BOTTOM_RIGHT:
        x_sign, y_sign = -1.0, 1.0
        flip_axis_x = -sw / 2.0
        centerline_y = sh / 2.0
        screw_east = (-m, centerline_y)
        screw_west = (-(sw - m), centerline_y)
        if offsets.auto_center_between_screws:
            shift_x = flip_axis_x + (board_w / 2.0) + offsets.global_shift_x_mm
            shift_y = centerline_y - (board_h / 2.0) + offsets.global_shift_y_mm
        else:
            shift_x = offsets.global_shift_x_mm
            shift_y = offsets.global_shift_y_mm
        x_min, x_max = -board_w + shift_x, shift_x
        y_min, y_max = shift_y, board_h + shift_y

    elif machine.origin == OriginCorner.BOTTOM_LEFT:
        x_sign, y_sign = 1.0, 1.0
        flip_axis_x = sw / 2.0
        centerline_y = sh / 2.0
        screw_west = (m, centerline_y)
        screw_east = (sw - m, centerline_y)
        if offsets.auto_center_between_screws:
            shift_x = flip_axis_x - (board_w / 2.0) + offsets.global_shift_x_mm
            shift_y = centerline_y - (board_h / 2.0) + offsets.global_shift_y_mm
        else:
            shift_x = offsets.global_shift_x_mm
            shift_y = offsets.global_shift_y_mm
        x_min, x_max = shift_x, board_w + shift_x
        y_min, y_max = shift_y, board_h + shift_y

    elif machine.origin == OriginCorner.TOP_RIGHT:
        flip_axis_x = -sw / 2.0
        centerline_y = -sh / 2.0
        screw_east = (-m, centerline_y)
        screw_west = (-(sw - m), centerline_y)
        if offsets.auto_center_between_screws:
            shift_x = flip_axis_x + (board_w / 2.0) + offsets.global_shift_x_mm
            shift_y = centerline_y - (board_h / 2.0) + offsets.global_shift_y_mm
        else:
            shift_x = offsets.global_shift_x_mm
            shift_y = -board_h + offsets.global_shift_y_mm
        x_min, x_max = -board_w + shift_x, shift_x
        y_min, y_max = shift_y, board_h + shift_y

    else:  # TOP_LEFT
        flip_axis_x = sw / 2.0
        centerline_y = -sh / 2.0
        screw_west = (m, centerline_y)
        screw_east = (sw - m, centerline_y)
        if offsets.auto_center_between_screws:
            shift_x = flip_axis_x - (board_w / 2.0) + offsets.global_shift_x_mm
            shift_y = centerline_y - (board_h / 2.0) + offsets.global_shift_y_mm
        else:
            shift_x = offsets.global_shift_x_mm
            shift_y = -board_h + offsets.global_shift_y_mm
        x_min, x_max = shift_x, board_w + shift_x
        y_min, y_max = shift_y, board_h + shift_y

    # Minimum horizontal clearance from work bbox to both fixing screws
    def _dist_to_rect(px: float, py: float) -> float:
        dx = max(x_min - px, 0.0, px - x_max)
        dy = max(y_min - py, 0.0, py - y_max)
        return math.hypot(dx, dy)

    min_clr = min(_dist_to_rect(*screw_east), _dist_to_rect(*screw_west))

    return CoordinatePlan(
        origin=machine.origin,
        stock_width_mm=sw,
        stock_height_mm=sh,
        board_width_mm=board_w,
        board_height_mm=board_h,
        flip_axis_x=round(flip_axis_x, 4),
        centerline_y=round(centerline_y, 4),
        shift_x=round(shift_x, 4),
        shift_y=round(shift_y, 4),
        work_bbox=(round(x_min, 4), round(y_min, 4), round(x_max, 4), round(y_max, 4)),
        screw_east=(round(screw_east[0], 4), round(screw_east[1], 4)),
        screw_west=(round(screw_west[0], 4), round(screw_west[1], 4)),
        min_screw_clearance_mm=round(min_clr, 4),
    )


def transform_pcb2gcode_lines(
    lines: list[str],
    plan: CoordinatePlan,
    zero_start_border: float,
    face: Literal["face1", "face2"],
    offsets: OffsetConfig,
) -> list[str]:
    """Transform raw pcb2gcode --zero-start coordinates into centered machine CNC space."""
    extra_x = offsets.face2_shift_x_mm if face == "face2" else 0.0
    extra_y = offsets.face2_shift_y_mm if face == "face2" else 0.0
    neg_x = plan.origin in (OriginCorner.BOTTOM_RIGHT, OriginCorner.TOP_RIGHT)

    def repl_x(m: re.Match[str]) -> str:
        val = float(m.group(1))
        if neg_x:
            x_cnc = (-val + zero_start_border) + plan.shift_x + extra_x
        else:
            x_cnc = (val - zero_start_border) + plan.shift_x + extra_x
        return f"X{x_cnc:.4f}"

    def repl_y(m: re.Match[str]) -> str:
        val = float(m.group(1))
        y_cnc = (val - zero_start_border) + plan.shift_y + extra_y
        return f"Y{y_cnc:.4f}"

    out: list[str] = []
    for line in lines:
        if line.strip().startswith("("):
            out.append(line)
            continue
        code_part, sep, comment_part = line.partition("(")
        code_part = re.sub(r"X([-\d.]+)", repl_x, code_part)
        code_part = re.sub(r"Y([-\d.]+)", repl_y, code_part)
        out.append(code_part + sep + comment_part)
    return out


def solve_orient_transform(orient: OrientConfig) -> OrientTransform:
    """bCNC-style 2-point / N-point rigid Procrustes (rotation + translation) solver."""
    pts = orient.points
    if not orient.enabled or not pts:
        return OrientTransform(angle_rad=0.0, angle_deg=0.0, tx=0.0, ty=0.0)
    if len(pts) == 1:
        p = pts[0]
        return OrientTransform(
            angle_rad=0.0,
            angle_deg=0.0,
            tx=p.actual_x - p.expected_x,
            ty=p.actual_y - p.expected_y,
        )

    # Centroids
    n = len(pts)
    ex_c = sum(p.expected_x for p in pts) / n
    ey_c = sum(p.expected_y for p in pts) / n
    ax_c = sum(p.actual_x for p in pts) / n
    ay_c = sum(p.actual_y for p in pts) / n

    # Optimal 2D rotation angle via least-squares cross/dot sum
    num = 0.0
    den = 0.0
    for p in pts:
        ex, ey = p.expected_x - ex_c, p.expected_y - ey_c
        ax, ay = p.actual_x - ax_c, p.actual_y - ay_c
        num += ex * ay - ey * ax
        den += ex * ax + ey * ay

    angle_rad = math.atan2(num, den)
    cos_a = math.cos(angle_rad)
    sin_a = math.sin(angle_rad)
    tx = ax_c - (ex_c * cos_a - ey_c * sin_a)
    ty = ay_c - (ex_c * sin_a + ey_c * cos_a)

    return OrientTransform(
        angle_rad=angle_rad,
        angle_deg=math.degrees(angle_rad),
        tx=tx,
        ty=ty,
    )


def apply_orient_to_gcode(gcode: str, orient: OrientConfig) -> str:
    """Apply bCNC rigid rotation + translation transform to all XY motion commands."""
    if not orient.enabled or not orient.points:
        return gcode
    tf = solve_orient_transform(orient)
    cos_a = math.cos(tf.angle_rad)
    sin_a = math.sin(tf.angle_rad)

    cur_x = 0.0
    cur_y = 0.0
    out_lines: list[str] = []

    for line in gcode.splitlines(keepends=True):
        code_part, sep, comment_part = line.partition("(")
        mx = re.search(r"X([-\d.]+)", code_part)
        my = re.search(r"Y([-\d.]+)", code_part)
        if not (mx or my):
            out_lines.append(line)
            continue

        # Do not warp final park return G0 X0 Y0
        if mx and my and float(mx.group(1)) == 0.0 and float(my.group(1)) == 0.0 and "G0" in code_part:
            out_lines.append(line)
            continue

        if mx:
            cur_x = float(mx.group(1))
        if my:
            cur_y = float(my.group(1))

        nx = cur_x * cos_a - cur_y * sin_a + tf.tx
        ny = cur_x * sin_a + cur_y * cos_a + tf.ty

        # Ensure both X and Y are emitted when rotating
        new_code = re.sub(r"X[-\d.]+", f"X{nx:.4f}", code_part)
        new_code = re.sub(r"Y[-\d.]+", f"Y{ny:.4f}", new_code)
        if not mx:
            new_code = new_code.rstrip() + f" X{nx:.4f}\n"
        if not my:
            new_code = new_code.rstrip() + f" Y{ny:.4f}\n"
        out_lines.append(new_code + sep + comment_part)

    return "".join(out_lines)
