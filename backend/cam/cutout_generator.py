"""Multi-pass outer board cutout & panel dividing-slot generator with editable holding tabs."""
from __future__ import annotations
from backend.models.machine import MachineProfile
from backend.models.job import PanelConfig, CutoutConfig
from .coordinates import CoordinatePlan


def _emit_segment_with_tabs(
    lines: list[str],
    x1: float,
    y1: float,
    x2: float,
    y2: float,
    cur_z: float,
    tab_z: float,
    tab_centers: list[tuple[float, float]],
    tab_w: float,
    feed_xy: float,
    feed_z: float,
    label: str,
) -> None:
    """Emit a linear cut from (x1,y1) to (x2,y2), rising to tab_z across any tab centers."""
    horizontal = abs(y2 - y1) < 1e-6
    half_t = tab_w / 2.0

    # Sort tabs along travel direction
    if horizontal:
        direction = 1.0 if x2 >= x1 else -1.0
        sorted_tabs = sorted(tab_centers, key=lambda t: t[0] * direction)
    else:
        direction = 1.0 if y2 >= y1 else -1.0
        sorted_tabs = sorted(tab_centers, key=lambda t: t[1] * direction)

    for tx, ty in sorted_tabs:
        if horizontal:
            pre_x = tx - direction * half_t
            post_x = tx + direction * half_t
            lines.append(f"G1 X{pre_x:.4f} Y{y1:.4f} F{feed_xy:.1f}\n")
            if cur_z < tab_z:
                lines.append(f"G1 Z{tab_z:.4f} F{feed_z:.1f} (Rise for {label} Tab)\n")
            lines.append(f"G1 X{post_x:.4f} Y{y1:.4f} F{feed_xy:.1f} ({label} Tab)\n")
            if cur_z < tab_z:
                lines.append(f"G1 Z{cur_z:.4f} F{feed_z:.1f} (Plunge back)\n")
        else:
            pre_y = ty - direction * half_t
            post_y = ty + direction * half_t
            lines.append(f"G1 X{x1:.4f} Y{pre_y:.4f} F{feed_xy:.1f}\n")
            if cur_z < tab_z:
                lines.append(f"G1 Z{tab_z:.4f} F{feed_z:.1f} (Rise for {label} Tab)\n")
            lines.append(f"G1 X{x1:.4f} Y{post_y:.4f} F{feed_xy:.1f} ({label} Tab)\n")
            if cur_z < tab_z:
                lines.append(f"G1 Z{cur_z:.4f} F{feed_z:.1f} (Plunge back)\n")

    lines.append(f"G1 X{x2:.4f} Y{y2:.4f} F{feed_xy:.1f}\n")


def generate_tabbed_cutout_gcode(
    plan: CoordinatePlan,
    panel: PanelConfig,
    cutout: CutoutConfig,
    machine: MachineProfile,
) -> str:
    x_left, y_bottom, x_right, y_top = plan.work_bbox
    x_mid = (x_left + x_right) / 2.0
    y_mid = (y_bottom + y_top) / 2.0
    depth_per_pass = cutout.final_z_mm / cutout.passes

    # Determine tabs per edge (use custom_tabs if user configured them, else symmetric middle tabs)
    custom_by_edge: dict[str, list[float]] = {}
    for ct in cutout.custom_tabs:
        custom_by_edge.setdefault(ct.edge, []).append(ct.position_mm)

    bottom_tabs = [(x, y_bottom) for x in custom_by_edge.get("bottom", [x_mid])]
    top_tabs = [(x, y_top) for x in custom_by_edge.get("top", [x_mid])]
    left_tabs = [(x_left, y) for y in custom_by_edge.get("left", [y_mid])]
    right_tabs = [(x_right, y) for y in custom_by_edge.get("right", [y_mid])]

    # Compute panel internal dividing slots
    h_dividers: list[float] = []
    if panel.rows > 1:
        single_h = (plan.board_height_mm - panel.gap_mm * (panel.rows - 1)) / panel.rows
        for r in range(1, panel.rows):
            h_dividers.append(y_bottom + r * single_h + (r - 0.5) * panel.gap_mm)

    v_dividers: list[float] = []
    if panel.cols > 1:
        single_w = (plan.board_width_mm - panel.gap_mm * (panel.cols - 1)) / panel.cols
        for c in range(1, panel.cols):
            v_dividers.append(x_left + c * single_w + (c - 0.5) * panel.gap_mm)

    lines = [
        f"( 04_Board_Cutout_{cutout.tool_diameter_mm:g}mm_EndMill.nc )\n",
        f"( Centered Cutout with Holding Tabs | X=[{x_left:.2f}, {x_right:.2f}], Y=[{y_bottom:.2f}, {y_top:.2f}] )\n",
        f"( Tool: {cutout.tool_diameter_mm}mm Endmill | {cutout.passes} Passes to Z={cutout.final_z_mm:.2f}mm | Tabs Z={cutout.tab_z_mm:.2f}mm )\n\n",
        "G21 (Units = mm)\n",
        "G90 (Absolute coordinates mode)\n",
        "G94 (Feedrate mm/min)\n",
        f"{machine.wcs} (Work Coordinate System)\n",
        f"M3 S{machine.spindle_rpm} (Spindle on)\n",
        f"G4 P{machine.spindle_dwell_s:g} (Dwell for spin-up)\n",
        f"G0 Z{machine.safe_z_mm:.3f} (Safe clearance)\n\n",
    ]

    for p_idx in range(1, cutout.passes + 1):
        cur_z = p_idx * depth_per_pass
        lines.append(f"(Block-name: Cutout_Pass_{p_idx})\n")
        lines.append(f"( === PASS {p_idx}/{cutout.passes} - Cut Depth: Z={cur_z:.4f}mm === )\n")
        lines.append(f"G0 X{x_right:.4f} Y{y_bottom:.4f}\n")
        lines.append(f"G1 Z{cur_z:.4f} F{cutout.feed_z_mm_min:.1f}\n")

        _emit_segment_with_tabs(lines, x_right, y_bottom, x_left, y_bottom, cur_z, cutout.tab_z_mm, bottom_tabs, cutout.tab_width_mm, cutout.feed_xy_mm_min, cutout.feed_z_mm_min, "Bottom")
        _emit_segment_with_tabs(lines, x_left, y_bottom, x_left, y_top, cur_z, cutout.tab_z_mm, left_tabs, cutout.tab_width_mm, cutout.feed_xy_mm_min, cutout.feed_z_mm_min, "Left")
        _emit_segment_with_tabs(lines, x_left, y_top, x_right, y_top, cur_z, cutout.tab_z_mm, top_tabs, cutout.tab_width_mm, cutout.feed_xy_mm_min, cutout.feed_z_mm_min, "Top")
        _emit_segment_with_tabs(lines, x_right, y_top, x_right, y_bottom, cur_z, cutout.tab_z_mm, right_tabs, cutout.tab_width_mm, cutout.feed_xy_mm_min, cutout.feed_z_mm_min, "Right")
        lines.append(f"G0 Z{machine.safe_z_mm:.3f}\n\n")

        for idx, y_div in enumerate(h_dividers, start=1):
            lines.append(f"(Block-name: Horizontal_Divider_{idx}_Pass_{p_idx})\n")
            inset = 4.0
            lines.append(f"G0 X{x_right - inset:.4f} Y{y_div:.4f}\n")
            lines.append(f"G1 Z{cur_z:.4f} F{cutout.feed_z_mm_min:.1f}\n")
            _emit_segment_with_tabs(lines, x_right - inset, y_div, x_left + inset, y_div, cur_z, cutout.tab_z_mm, [(x_mid, y_div)], cutout.tab_width_mm, cutout.feed_xy_mm_min, cutout.feed_z_mm_min, f"HDiv{idx}")
            lines.append(f"G0 Z{machine.safe_z_mm:.3f}\n\n")

        for idx, x_div in enumerate(v_dividers, start=1):
            lines.append(f"(Block-name: Vertical_Divider_{idx}_Pass_{p_idx})\n")
            inset = 4.0
            lines.append(f"G0 X{x_div:.4f} Y{y_bottom + inset:.4f}\n")
            lines.append(f"G1 Z{cur_z:.4f} F{cutout.feed_z_mm_min:.1f}\n")
            _emit_segment_with_tabs(lines, x_div, y_bottom + inset, x_div, y_top - inset, cur_z, cutout.tab_z_mm, [(x_div, y_mid)], cutout.tab_width_mm, cutout.feed_xy_mm_min, cutout.feed_z_mm_min, f"VDiv{idx}")
            lines.append(f"G0 Z{machine.safe_z_mm:.3f}\n\n")

    lines.extend([
        "M5 (Spindle stop)\n",
        f"G0 Z{machine.safe_z_mm:.3f} (Safe park height)\n",
        "G0 X0 Y0 (Return to origin)\n",
        "M2 (Program end)\n",
    ])
    return "".join(lines)
