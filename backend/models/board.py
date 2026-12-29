from typing import Literal
from pydantic import BaseModel, Field


class PadInfo(BaseModel):
    footprint_ref: str
    footprint_lib_id: str
    pad_number: str
    pad_type: str  # thru_hole, smd, np_thru_hole
    shape: str
    abs_x_mm: float
    abs_y_mm: float
    size_x_mm: float
    size_y_mm: float
    drill_mm: float = 0.0
    net_name: str = ""


class TrackInfo(BaseModel):
    start_x: float
    start_y: float
    end_x: float
    end_y: float
    width_mm: float
    layer: str
    net_id: int
    net_name: str = ""


class ZoneInfo(BaseModel):
    net_id: int
    net_name: str
    layer: str
    clearance_mm: float | None = None
    connect_mode: str = "thermal"


class ParsedBoard(BaseModel):
    file_name: str
    min_x_mm: float
    min_y_mm: float
    max_x_mm: float
    max_y_mm: float
    width_mm: float
    height_mm: float
    nets: dict[int, str] = Field(default_factory=dict)
    footprint_count: int = 0
    pads: list[PadInfo] = Field(default_factory=list)
    tracks: list[TrackInfo] = Field(default_factory=list)
    zones: list[ZoneInfo] = Field(default_factory=list)
    perimeter_nets: list[str] = Field(default_factory=list)
    drill_histogram: dict[str, int] = Field(default_factory=dict)


class PreflightIssue(BaseModel):
    severity: Literal["error", "warning", "info"]
    code: str
    message: str
    file_name: str | None = None


class PreflightReport(BaseModel):
    ok: bool
    issues: list[PreflightIssue] = Field(default_factory=list)
    max_drill_offset_mm: float | None = None
    min_screw_clearance_mm: float | None = None
    perimeter_nets_verified: list[str] = Field(default_factory=list)
    drc_error_count: int | None = None
