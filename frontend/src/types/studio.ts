export type OriginCorner = "bottom_right" | "bottom_left" | "top_right" | "top_left";

export interface MacroSpec {
  id: string;
  name: string;
  description: string;
  gcode: string;
}

export interface MachineProfile {
  name: string;
  stock_width_mm: number;
  stock_height_mm: number;
  origin: OriginCorner;
  wcs: "G54" | "G55" | "G56" | "G57" | "G58" | "G59";
  screw_margin_mm: number;
  screw_alt_margin_mm: number;
  screw_diameter_mm: number;
  screw_depth_mm: number;
  screw_safe_clearance_mm: number;
  safe_z_mm: number;
  retract_z_mm: number;
  spindle_rpm: number;
  spindle_dwell_s: number;
  macros: MacroSpec[];
}

export interface PadUpgradeRule {
  name: string;
  match_pattern: string;
  pad_w_mm: number;
  pad_h_mm: number;
  drill_mm: number;
}

export interface UpgradeRules {
  enabled: boolean;
  min_track_width_mm: number | null;
  zone_connection: "keep" | "full" | "thermal";
  zone_clearance_mm: number;
  thermal_gap_mm: number;
  thermal_bridge_width_mm: number;
  pad_rules: PadUpgradeRule[];
}

export interface PanelConfig {
  rows: number;
  cols: number;
  gap_mm: number;
}

export interface NccClearingConfig {
  enabled: boolean;
  tool_diameter_mm: number;
  overlap_pct: number;
  angle_deg: number;
  clearance_margin_mm: number;
}

export interface MillingConfig {
  mode: "isolation" | "voronoi";
  vbit_tip_mm: number;
  vbit_angle_deg: number;
  mill_diameter_mm: number;
  isolation_width_mm: number;
  passes: number;
  overlap_pct: number;
  z_work_mm: number;
  generate_deepcut: boolean;
  deepcut_z_mm: number;
  feed_xy_mm_min: number;
  feed_z_mm_min: number;
  drill_depth_mm: number;
  drill_feed_mm_min: number;
  optimize_tsp: boolean;
  ncc_clearing?: NccClearingConfig;
}

export interface CustomTab {
  edge: "bottom" | "top" | "left" | "right" | "divider_h" | "divider_v";
  position_mm: number;
  width_mm: number;
}

export interface CutoutConfig {
  enabled: boolean;
  tool_diameter_mm: number;
  final_z_mm: number;
  passes: number;
  tab_width_mm: number;
  tab_z_mm: number;
  feed_xy_mm_min: number;
  feed_z_mm_min: number;
  custom_tabs: CustomTab[];
}

export type PlacementAnchor =
  | "center_screws"
  | "bottom_right"
  | "bottom_left"
  | "top_right"
  | "top_left"
  | "custom";

export interface PlacementConfig {
  rotation_deg: number;
  mirror_x: boolean;
  mirror_y: boolean;
  anchor: PlacementAnchor;
  custom_x_mm: number; // Left edge X in CNC coords when anchor === "custom"
  custom_y_mm: number; // Bottom edge Y in CNC coords when anchor === "custom"
}

export interface OffsetConfig {
  auto_center_between_screws: boolean;
  global_shift_x_mm: number;
  global_shift_y_mm: number;
  face2_shift_x_mm: number;
  face2_shift_y_mm: number;
}

export interface OrientPoint {
  expected_x: number;
  expected_y: number;
  actual_x: number;
  actual_y: number;
}

export interface OrientConfig {
  enabled: boolean;
  apply_to_face: "face1" | "face2" | "both";
  points: OrientPoint[];
}

export interface AutolevelConfig {
  enabled: boolean;
  grid_nx: number;
  grid_ny: number;
  probe_feed_mm_min: number;
  probe_z_min_mm: number;
  probe_z_safe_mm: number;
  max_segment_mm: number;
}

export interface BlockTransform {
  dx: number;
  dy: number;
  rotate_deg: number;
  inverted: boolean;
  deleted: boolean;
}

export interface CustomDrill {
  id: string;
  x: number;
  y: number;
  drill_mm: number;
}

export interface DrillEdits {
  deleted_indices: number[];
  added_drills: CustomDrill[];
  diameter_overrides: Record<number, number>;
}

export interface CustomCopperTrack {
  id: string;
  face: "face1" | "face2";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width_mm: number;
  net: string;
}

export interface CustomCopperPad {
  id: string;
  face: "face1" | "face2";
  x: number;
  y: number;
  w_mm: number;
  h_mm: number;
  drill_mm: number;
  shape: "circle" | "rect" | "oval";
  net: string;
}

export interface CustomCopperZone {
  id: string;
  face: "face1" | "face2";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  net: string;
}

export interface CopperWipeArea {
  id: string;
  face: "face1" | "face2";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  tool_diameter_mm: number;
  angle_deg: number;
  clear_all_copper: boolean; // true = wipe EVERYTHING (e.g. WiFi antenna keepout), false = rub-out only non-trace dead copper
}

export interface ClonedBlock {
  id: number;
  face: "face1" | "face2";
  name: string;
  points: [number, number][];
}

export interface BoardClone {
  id: string;
  offset_x_mm: number;
  offset_y_mm: number;
  rotation_deg: number;
}

export interface ScissorsCut {
  id: string;
  face: "face1" | "face2";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  gap_mm: number;
}

export interface CopperEdits {
  added_tracks: CustomCopperTrack[];
  added_pads?: CustomCopperPad[];
  added_zones?: CustomCopperZone[];
  wipe_areas?: CopperWipeArea[];
  cloned_blocks?: ClonedBlock[];
  board_clones?: BoardClone[];
  deleted_track_indices: number[];
  widened_tracks: Record<number, number>; // track index -> extra width in mm
  scissors_cuts: ScissorsCut[];
}

export interface StageConfig {
  generate_stage0_test_hole: boolean;
  test_hole_xy: [number, number] | null;
  generate_drills_by_size: boolean;
  generate_staged_drills: boolean;
  generate_staged_milling: boolean;
  disabled_block_ids: number[];
  block_transforms?: Record<number, BlockTransform>;
  block_order?: number[];
  drill_edits?: DrillEdits;
  copper_edits?: CopperEdits;
}

export interface JobConfig {
  machine: MachineProfile;
  upgrade: UpgradeRules;
  panel: PanelConfig;
  placement?: PlacementConfig;
  milling: MillingConfig;
  cutout: CutoutConfig;
  offsets: OffsetConfig;
  orient: OrientConfig;
  autolevel: AutolevelConfig;
  staging: StageConfig;
}

export interface HeightMapGrid {
  x_coords: number[];
  y_coords: number[];
  z_matrix: number[][];
}

export interface GcodeStats {
  lines: number;
  rapid_mm: number;
  cut_mm: number;
  plunges: number;
  estimated_seconds: number;
}

export interface ParsedBoard {
  file_name: string;
  width_mm: number;
  height_mm: number;
  footprint_count: number;
  perimeter_nets: string[];
  drill_histogram: Record<string, number>;
  pads: Array<{
    footprint_ref: string;
    pad_number: string;
    abs_x_mm: number;
    abs_y_mm: number;
    drill_mm: number;
    net_name: string;
  }>;
}

export interface CoordinatePlan {
  origin: OriginCorner;
  stock_width_mm: number;
  stock_height_mm: number;
  board_width_mm: number;
  board_height_mm: number;
  flip_axis_x: number;
  centerline_y: number;
  work_bbox: [number, number, number, number];
  screw_east: [number, number];
  screw_west: [number, number];
  min_screw_clearance_mm: number;
}

export interface PreflightIssue {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  file_name?: string;
}

export interface PreflightReport {
  ok: boolean;
  issues: PreflightIssue[];
  max_drill_offset_mm: number | null;
  min_screw_clearance_mm: number | null;
  perimeter_nets_verified: string[];
  drc_error_count: number | null;
}

export interface PreviewBlock {
  id: number;
  name: string;
  enabled: boolean;
  deleted?: boolean;
  inverted?: boolean;
  bbox: [number, number, number, number];
  points: [number, number][];
}

export interface ClearanceProblem {
  x: number;
  y: number;
  gap_mm: number;
  net_a: string;
  net_b: string;
  layer: string;
}

export interface CopperTrackOverlay {
  index?: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  net: string;
  deleted?: boolean;
  custom?: boolean;
}

export interface PadOverlay {
  index: number;
  ref: string;
  pad: string;
  net: string;
  x: number;
  y: number;
  w: number;
  h: number;
  drill: number;
  shape: string;
  angle: number;
  deleted?: boolean;
}

export interface GenerateResponse {
  project_id: string;
  board: ParsedBoard;
  plan: CoordinatePlan;
  preflight: PreflightReport;
  upgrade_stats: { pads_upgraded: number; tracks_upgraded: number; zones_upgraded: number };
  generated_files: string[];
  preview: {
    face1_blocks: PreviewBlock[];
    face2_blocks: PreviewBlock[];
    drill_points_face1: [number, number][];
    pad_overlays_face1?: PadOverlay[];
    pad_overlays_face2?: PadOverlay[];
    copper_tracks_face1?: CopperTrackOverlay[];
    copper_tracks_face2?: CopperTrackOverlay[];
    ncc_blocks_face1?: PreviewBlock[];
    clearance_problems?: ClearanceProblem[];
  };
}
