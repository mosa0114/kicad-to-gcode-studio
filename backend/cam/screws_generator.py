"""Fixing / Registration 2-screw peck drilling G-code generator."""
from __future__ import annotations
from backend.models.machine import MachineProfile
from .coordinates import CoordinatePlan


def generate_fixing_screws_gcode(
    plan: CoordinatePlan,
    machine: MachineProfile,
    margin_override_mm: float | None = None,
) -> str:
    if margin_override_mm is not None:
        sw = machine.stock_width_mm
        cy = plan.centerline_y
        if plan.origin.value.endswith("right"):
            east = (-margin_override_mm, cy)
            west = (-(sw - margin_override_mm), cy)
        else:
            west = (margin_override_mm, cy)
            east = (sw - margin_override_mm, cy)
        margin_lbl = f"{margin_override_mm:.1f}mm"
    else:
        east = plan.screw_east
        west = plan.screw_west
        margin_lbl = f"{machine.screw_margin_mm:.1f}mm"

    depth = abs(machine.screw_depth_mm)
    peck_passes = [-2.0, -4.0, -depth] if depth >= 5.0 else [-depth / 2.0, -depth]

    lines = [
        f"( 00_Fixing_2_Screws_Centerline_{machine.screw_diameter_mm}mm.nc )\n",
        f"( 2 Screws along Centerline Y={plan.centerline_y:.4f}mm | Margin: {margin_lbl} )\n",
        f"( Stock: {machine.stock_width_mm}x{machine.stock_height_mm}mm | Flip Axis: X={plan.flip_axis_x:.4f}mm )\n",
        f"( East: X={east[0]:.4f} Y={east[1]:.4f} | West: X={west[0]:.4f} Y={west[1]:.4f} )\n",
        f"( Work Envelope: X=[{plan.work_bbox[0]:.2f}, {plan.work_bbox[2]:.2f}], Y=[{plan.work_bbox[1]:.2f}, {plan.work_bbox[3]:.2f}] )\n\n",
        "G21 (Units = mm)\n",
        "G90 (Absolute coordinates mode)\n",
        "G94 (Feedrate mm/min)\n",
        f"{machine.wcs} (Work Coordinate System)\n",
        f"M3 S{machine.spindle_rpm} (Spindle on)\n",
        f"G4 P{machine.spindle_dwell_s:g} (Dwell for spindle spin-up)\n",
        f"G0 Z{machine.safe_z_mm:.3f} (Safe clearance)\n\n",
    ]

    for (x, y), label in [(east, "Right Screw East"), (west, "Left Screw West")]:
        lines.append(f"( {label} at X={x:.4f} Y={y:.4f} )\n")
        lines.append(f"G0 X{x:.4f} Y{y:.4f}\n")
        for idx, z in enumerate(peck_passes, start=1):
            lines.append(f"G1 Z{z:.3f} F80.0 (Peck pass {idx})\n")
            if idx < len(peck_passes):
                lines.append("G0 Z2.000 (Chip clear)\n")
        lines.append(f"G0 Z{machine.safe_z_mm:.3f}\n\n")

    lines.extend([
        "M5 (Spindle stop)\n",
        f"G0 Z{machine.safe_z_mm:.3f} (Safe park height)\n",
        "G0 X0 Y0 (Return to origin)\n",
        "M2 (Program end)\n",
    ])
    return "".join(lines)
