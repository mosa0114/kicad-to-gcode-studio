from enum import Enum
from typing import Literal
from pydantic import BaseModel, Field


class OriginCorner(str, Enum):
    BOTTOM_RIGHT = "bottom_right"  # -X, +Y (our proven CNC 3018 setup)
    BOTTOM_LEFT = "bottom_left"    # +X, +Y (standard)
    TOP_RIGHT = "top_right"        # -X, -Y
    TOP_LEFT = "top_left"          # +X, -Y


class MacroSpec(BaseModel):
    """bCNC-style user-configurable G-code macro button."""
    id: str
    name: str
    description: str = ""
    gcode: str


class ToolSpec(BaseModel):
    name: str
    tool_type: Literal["vbit", "endmill", "drill"]
    diameter_mm: float
    angle_deg: float | None = None
    feed_xy_mm_min: float = 200.0
    feed_z_mm_min: float = 80.0
    spindle_rpm: int = 10000


class MachineProfile(BaseModel):
    name: str = "CNC 3018 Workshop (300x180 Bottom-Right)"
    stock_width_mm: float = 300.0
    stock_height_mm: float = 180.0
    origin: OriginCorner = OriginCorner.BOTTOM_RIGHT
    wcs: Literal["G54", "G55", "G56", "G57", "G58", "G59"] = "G54"
    screw_margin_mm: float = 6.0
    screw_alt_margin_mm: float = 15.0
    screw_diameter_mm: float = 3.175
    screw_depth_mm: float = -6.0
    screw_safe_clearance_mm: float = 10.0
    safe_z_mm: float = 5.0
    retract_z_mm: float = 3.0
    spindle_rpm: int = 10000
    spindle_dwell_s: float = 2.0
    tools: list[ToolSpec] = Field(default_factory=lambda: [
        ToolSpec(name="30° V-Bit 0.1mm", tool_type="vbit", diameter_mm=0.20, angle_deg=30.0, feed_xy_mm_min=200.0, feed_z_mm_min=80.0),
        ToolSpec(name="2.0mm Flat Endmill", tool_type="endmill", diameter_mm=2.0, feed_xy_mm_min=150.0, feed_z_mm_min=60.0),
        ToolSpec(name="0.9mm PCB Drill", tool_type="drill", diameter_mm=0.9, feed_xy_mm_min=100.0, feed_z_mm_min=100.0),
        ToolSpec(name="1.0mm PCB Drill", tool_type="drill", diameter_mm=1.0, feed_xy_mm_min=100.0, feed_z_mm_min=100.0),
        ToolSpec(name="1.4mm PCB Drill", tool_type="drill", diameter_mm=1.4, feed_xy_mm_min=100.0, feed_z_mm_min=100.0),
    ])
    macros: list[MacroSpec] = Field(default_factory=lambda: [
        MacroSpec(
            id="z_probe",
            name="Z-Probe Copper Surface",
            description="bCNC-style Z-Probe on copper foil (0mm thickness)",
            gcode="G21\nG91\nG38.2 Z-15 F25\nG92 Z0\nG0 Z5\nG90",
        ),
        MacroSpec(
            id="park_home",
            name="Safe Park & Return (0,0)",
            description="Stop spindle, lift to Z5, return to XY origin",
            gcode="M5\nG90\nG0 Z5.000\nG0 X0 Y0",
        ),
        MacroSpec(
            id="tool_change_probe",
            name="Manual Tool Change + Z-Rezero",
            description="Lift for bit swap then re-probe Z on copper",
            gcode="M5\nG90\nG0 Z25.000\n( Swap tool bit, attach probe clip, then resume )\nM0\nG91\nG38.2 Z-25 F25\nG92 Z0\nG0 Z5\nG90",
        ),
    ])

    @classmethod
    def preset_cnc3018_default(cls) -> "MachineProfile":
        return cls()
