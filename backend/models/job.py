from pathlib import Path
from typing import Literal
from pydantic import BaseModel, Field
from .machine import MachineProfile


class PadUpgradeRule(BaseModel):
    name: str
    match_pattern: str  # Regex matched against footprint library ID or reference
    pad_w_mm: float
    pad_h_mm: float
    drill_mm: float


class UpgradeRules(BaseModel):
    enabled: bool = True
    min_track_width_mm: float | None = None  # e.g. 1.0 to upscale thin tracks
    zone_connection: Literal["keep", "full", "thermal"] = "full"
    zone_clearance_mm: float = 0.35
    thermal_gap_mm: float = 0.8
    thermal_bridge_width_mm: float = 1.0
    pad_rules: list[PadUpgradeRule] = Field(default_factory=lambda: [
        PadUpgradeRule(name="Terminal Blocks", match_pattern=r"TerminalBlock|Screw_Terminal|MKDS", pad_w_mm=3.2, pad_h_mm=3.2, drill_mm=1.4),
        PadUpgradeRule(name="Pin Headers & ICs", match_pattern=r"PinSocket|PinHeader|Conn_0|J\d+|NRF|MAX|ESP", pad_w_mm=1.80, pad_h_mm=1.45, drill_mm=1.00),
        PadUpgradeRule(name="Resistors & Caps", match_pattern=r"R_Axial|C_Disc|C_Radial|^R\d+|^C\d+", pad_w_mm=2.20, pad_h_mm=2.20, drill_mm=0.90),
    ])


class PanelConfig(BaseModel):
    rows: int = Field(default=1, ge=1, le=6)
    cols: int = Field(default=1, ge=1, le=6)
    gap_mm: float = Field(default=5.0, ge=2.0, le=30.0)


class NccClearingConfig(BaseModel):
    enabled: bool = False
    tool_diameter_mm: float = 0.8
    overlap_pct: float = 25.0
    angle_deg: float = 45.0
    clearance_margin_mm: float = 0.25


class MillingConfig(BaseModel):
    mode: Literal["isolation", "voronoi"] = "isolation"
    vbit_tip_mm: float = 0.10
    vbit_angle_deg: float = 30.0
    mill_diameter_mm: float = 0.20
    isolation_width_mm: float = 0.20
    passes: int = Field(default=1, ge=1, le=5)
    overlap_pct: float = Field(default=20.0, ge=0.0, le=80.0)
    z_work_mm: float = -0.05
    generate_deepcut: bool = True
    deepcut_z_mm: float = -0.08
    feed_xy_mm_min: float = 200.0
    feed_z_mm_min: float = 80.0
    drill_depth_mm: float = -2.0
    drill_feed_mm_min: float = 100.0
    optimize_tsp: bool = True  # bCNC-style block nearest-neighbor TSP reordering
    ncc_clearing: NccClearingConfig = Field(default_factory=NccClearingConfig)


class CustomTab(BaseModel):
    edge: Literal["bottom", "top", "left", "right", "divider_h", "divider_v"]
    position_mm: float  # Coordinate along the edge (X for horizontal, Y for vertical)
    width_mm: float = 4.0


class CutoutConfig(BaseModel):
    enabled: bool = True
    tool_diameter_mm: float = 2.0
    final_z_mm: float = -1.80
    passes: int = Field(default=4, ge=1, le=10)
    tab_width_mm: float = 4.0
    tab_z_mm: float = -0.70
    feed_xy_mm_min: float = 150.0
    feed_z_mm_min: float = 60.0
    custom_tabs: list[CustomTab] = Field(default_factory=list)


class OffsetConfig(BaseModel):
    auto_center_between_screws: bool = True
    global_shift_x_mm: float = 0.0
    global_shift_y_mm: float = 0.0
    face2_shift_x_mm: float = 0.0
    face2_shift_y_mm: float = 0.0


class OrientPoint(BaseModel):
    """bCNC-style 2-point / N-point physical alignment reference pair."""
    expected_x: float
    expected_y: float
    actual_x: float
    actual_y: float


class OrientConfig(BaseModel):
    """bCNC Orient: rigid rotation + translation calibration for flipped boards."""
    enabled: bool = False
    apply_to_face: Literal["face1", "face2", "both"] = "face2"
    points: list[OrientPoint] = Field(default_factory=list)


class AutolevelConfig(BaseModel):
    """bCNC Autolevel: Z-probe grid and bilinear heightmap warping."""
    enabled: bool = False
    grid_nx: int = Field(default=5, ge=2, le=20)
    grid_ny: int = Field(default=4, ge=2, le=20)
    probe_feed_mm_min: float = 25.0
    probe_z_min_mm: float = -3.0
    probe_z_safe_mm: float = 2.0
    max_segment_mm: float = 2.0


class PlacementConfig(BaseModel):
    rotation_deg: float = 0.0
    mirror_x: bool = False
    mirror_y: bool = False
    anchor: Literal["center_screws", "bottom_right", "bottom_left", "top_left", "top_right", "center_origin", "custom"] = "center_screws"
    custom_x_mm: float = 0.0
    custom_y_mm: float = 0.0


class BlockTransform(BaseModel):
    dx: float = 0.0
    dy: float = 0.0
    rotate_deg: float = 0.0
    inverted: bool = False
    deleted: bool = False


class CustomDrill(BaseModel):
    id: str
    x: float
    y: float
    drill_mm: float = 1.0


class DrillEdits(BaseModel):
    deleted_indices: list[int] = Field(default_factory=list)
    added_drills: list[CustomDrill] = Field(default_factory=list)
    diameter_overrides: dict[int, float] = Field(default_factory=dict)


class CustomCopperTrack(BaseModel):
    id: str
    face: Literal["face1", "face2"] = "face1"
    x1: float
    y1: float
    x2: float
    y2: float
    width_mm: float = 1.0
    net: str = "CUSTOM"


class ScissorsCut(BaseModel):
    id: str
    face: Literal["face1", "face2"] = "face1"
    x1: float
    y1: float
    x2: float
    y2: float
    gap_mm: float = 1.0


class CustomCopperPad(BaseModel):
    id: str
    face: Literal["face1", "face2"] = "face1"
    x: float
    y: float
    w_mm: float = 2.2
    h_mm: float = 2.2
    drill_mm: float = 1.0
    shape: Literal["circle", "rect", "oval"] = "circle"
    net: str = "CUSTOM"


class CustomCopperZone(BaseModel):
    id: str
    face: Literal["face1", "face2"] = "face1"
    x1: float
    y1: float
    x2: float
    y2: float
    net: str = "GND"


class CopperWipeArea(BaseModel):
    id: str
    face: Literal["face1", "face2"] = "face1"
    x1: float
    y1: float
    x2: float
    y2: float
    tool_diameter_mm: float = 0.8
    angle_deg: float = 45.0
    clear_all_copper: bool = True


class ClonedBlock(BaseModel):
    id: int
    face: Literal["face1", "face2"] = "face1"
    name: str
    points: list[tuple[float, float]] = Field(default_factory=list)


class BoardClone(BaseModel):
    id: str
    offset_x_mm: float = 10.0
    offset_y_mm: float = 0.0
    rotation_deg: float = 0.0


class CopperEdits(BaseModel):
    added_tracks: list[CustomCopperTrack] = Field(default_factory=list)
    added_pads: list[CustomCopperPad] = Field(default_factory=list)
    added_zones: list[CustomCopperZone] = Field(default_factory=list)
    wipe_areas: list[CopperWipeArea] = Field(default_factory=list)
    cloned_blocks: list[ClonedBlock] = Field(default_factory=list)
    board_clones: list[BoardClone] = Field(default_factory=list)
    deleted_track_indices: list[int] = Field(default_factory=list)
    widened_tracks: dict[int, float] = Field(default_factory=dict)
    scissors_cuts: list[ScissorsCut] = Field(default_factory=list)


class StageConfig(BaseModel):
    generate_stage0_test_hole: bool = True
    test_hole_xy: tuple[float, float] | None = None  # User-selected pad in CNC coords
    generate_drills_by_size: bool = True
    generate_staged_drills: bool = True
    generate_staged_milling: bool = True
    disabled_block_ids: list[int] = Field(default_factory=list)
    block_transforms: dict[int, BlockTransform] = Field(default_factory=dict)
    block_order: list[int] = Field(default_factory=list)
    drill_edits: DrillEdits = Field(default_factory=DrillEdits)
    copper_edits: CopperEdits = Field(default_factory=CopperEdits)


class JobConfig(BaseModel):
    machine: MachineProfile = Field(default_factory=MachineProfile.preset_cnc3018_default)
    upgrade: UpgradeRules = Field(default_factory=UpgradeRules)
    panel: PanelConfig = Field(default_factory=PanelConfig)
    placement: PlacementConfig = Field(default_factory=PlacementConfig)
    milling: MillingConfig = Field(default_factory=MillingConfig)
    cutout: CutoutConfig = Field(default_factory=CutoutConfig)
    offsets: OffsetConfig = Field(default_factory=OffsetConfig)
    orient: OrientConfig = Field(default_factory=OrientConfig)
    autolevel: AutolevelConfig = Field(default_factory=AutolevelConfig)
    staging: StageConfig = Field(default_factory=StageConfig)

    def save_json(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(self.model_dump_json(indent=2), encoding="utf-8")

    @classmethod
    def load_json(cls, path: Path) -> "JobConfig":
        return cls.model_validate_json(path.read_text(encoding="utf-8"))
