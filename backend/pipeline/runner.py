"""End-to-end KiCad-to-GCode Studio Pipeline Orchestrator with smart CAM caching."""
from __future__ import annotations
import hashlib
import json
import shutil
from pathlib import Path
from pydantic import BaseModel
from backend.models.job import JobConfig
from backend.models.board import ParsedBoard, PreflightReport
from backend.kicad.board_analyzer import analyze_board
from backend.kicad.board_upgrader import upgrade_pcb_for_cnc
from backend.kicad.panelizer import panelize_pcb
from backend.kicad.cli_runner import KicadCliRunner
from backend.cam.coordinates import (
    CoordinatePlan,
    compute_coordinate_plan,
    transform_pcb2gcode_lines,
    apply_orient_to_gcode,
)
from backend.cam.pcb2gcode_engine import run_pcb2gcode, apply_deepcut_depth, ZERO_START_BORDER_MM
from backend.cam.screws_generator import generate_fixing_screws_gcode
from backend.cam.cutout_generator import generate_tabbed_cutout_gcode
from backend.cam.splitter import (
    MillingBlock,
    extract_milling_blocks,
    optimize_blocks_tsp,
    export_selected_blocks,
    build_staged_milling_phases,
    split_drills_by_size,
    build_staged_drills,
)
from backend.cam.sanitizer import sanitize_grbl_gcode
from backend.cam.verifier import verify_job_outputs
from backend.grbl.autoleveler import HeightMapGrid, apply_bilinear_heightmap


class PipelineResult(BaseModel):
    board: ParsedBoard
    plan: CoordinatePlan
    preflight: PreflightReport
    upgrade_stats: dict[str, int]
    output_dir: str
    generated_files: list[str]
    face1_blocks: list[MillingBlock]
    face2_blocks: list[MillingBlock]
    drill_points_face1: list[tuple[float, float]]
    cutout_gcode: str


def _cam_cache_key(pcb_path: Path, cfg: JobConfig) -> str:
    h = hashlib.sha256()
    h.update(pcb_path.read_bytes())
    payload = {
        "upgrade": cfg.upgrade.model_dump(),
        "panel": cfg.panel.model_dump(),
        "milling_core": {
            "mode": cfg.milling.mode,
            "mill_diameter_mm": cfg.milling.mill_diameter_mm,
            "isolation_width_mm": cfg.milling.isolation_width_mm,
            "z_work_mm": cfg.milling.z_work_mm,
            "feed_xy": cfg.milling.feed_xy_mm_min,
            "feed_z": cfg.milling.feed_z_mm_min,
            "drill_depth_mm": cfg.milling.drill_depth_mm,
            "drill_feed": cfg.milling.drill_feed_mm_min,
            "optimize_tsp": cfg.milling.optimize_tsp,
        },
    }
    h.update(json.dumps(payload, sort_keys=True).encode("utf-8"))
    return h.hexdigest()[:16]


def run_full_pipeline(
    pcb_path: Path,
    cfg: JobConfig,
    output_dir: Path,
    heightmap: HeightMapGrid | None = None,
    cache_root: Path | None = None,
) -> PipelineResult:
    """Run the complete non-destructive KiCad -> verified GRBL/Candle GCODE_READY pipeline."""
    output_dir.mkdir(parents=True, exist_ok=True)
    cache_base = cache_root or (output_dir / ".cam_cache")
    key = _cam_cache_key(pcb_path, cfg)
    cache_dir = cache_base / key
    p2g_dir = cache_dir / "p2g"

    panel_pcb = cache_dir / "board_panel.kicad_pcb"
    meta_file = cache_dir / "cam_meta.json"

    if meta_file.exists() and (p2g_dir / "back.ngc").exists():
        meta = json.loads(meta_file.read_text(encoding="utf-8"))
        upgrade_stats = meta["upgrade_stats"]
        drc_errors = meta.get("drc_errors")
        board = ParsedBoard.model_validate(meta["board"])
    else:
        cache_dir.mkdir(parents=True, exist_ok=True)
        upgraded_pcb = cache_dir / "board_upgraded.kicad_pcb"
        upgrade_stats = upgrade_pcb_for_cnc(pcb_path, upgraded_pcb, cfg.upgrade)
        board = panelize_pcb(upgraded_pcb, panel_pcb, cfg.panel)

        cli = KicadCliRunner()
        gerbers = cli.export_gerbers(panel_pcb, p2g_dir, check_zones=True)
        drill_file = cli.export_drill(panel_pcb, p2g_dir)
        drc_data = cli.run_drc(panel_pcb, cache_dir / "drc.json")
        drc_errors = len(drc_data.get("violations", []))

        run_pcb2gcode(
            gerbers=gerbers,
            drill_file=drill_file,
            out_dir=p2g_dir,
            board_w=board.width_mm,
            milling=cfg.milling,
            cutout=cfg.cutout,
            machine=cfg.machine,
        )
        meta_file.write_text(
            json.dumps({
                "upgrade_stats": upgrade_stats,
                "drc_errors": drc_errors,
                "board": board.model_dump(),
            }, indent=2),
            encoding="utf-8",
        )

    # Coordinate plan (fast < 5ms — recalculates instantly on any shift/origin/screw tweak!)
    plan = compute_coordinate_plan(board.width_mm, board.height_mm, cfg.machine, cfg.offsets)

    def _process_raw_ngc(
        ngc_path: Path,
        title: str,
        desc: str,
        face: str,
        is_drill: bool = False,
        deepcut_z: float | None = None,
    ) -> str:
        raw_lines = ngc_path.read_text(encoding="utf-8", errors="ignore").splitlines(keepends=True)
        if deepcut_z is not None:
            raw_lines = apply_deepcut_depth(raw_lines, cfg.milling.z_work_mm, deepcut_z)
        shifted = transform_pcb2gcode_lines(raw_lines, plan, ZERO_START_BORDER_MM, face, cfg.offsets)
        clean = sanitize_grbl_gcode("".join(shifted), cfg.machine, title, desc, is_drill=is_drill)
        # Apply bCNC 2-point Orient rotation/translation if enabled for this face
        if cfg.orient.enabled and cfg.orient.apply_to_face in (face, "both"):
            clean = apply_orient_to_gcode(clean, cfg.orient)
        # Apply bCNC Bilinear Z-Autolevel heightmap if provided & enabled (milling passes only)
        if not is_drill and cfg.autolevel.enabled and heightmap is not None:
            clean = apply_bilinear_heightmap(clean, heightmap, cfg.autolevel.max_segment_mm)
        return clean

    files_map: dict[str, str] = {}

    # 00. Fixing Screws (Primary + 15mm Alt)
    screws_name = f"00_Fixing_2_Screws_Centerline_{cfg.machine.screw_diameter_mm:g}mm.nc"
    files_map[screws_name] = generate_fixing_screws_gcode(plan, cfg.machine)
    files_map["00_Fixing_2_Screws_Centerline_15mm_From_Edge.nc"] = generate_fixing_screws_gcode(
        plan, cfg.machine, margin_override_mm=cfg.machine.screw_alt_margin_mm
    )

    # 01. Face 1 (Bottom Copper)
    f1_std = _process_raw_ngc(
        p2g_dir / "back.ngc",
        "01_Face1_Bottom_Copper_Isolation.nc",
        f"Bottom Copper ({cfg.milling.mode}) | Z={cfg.milling.z_work_mm:.2f}mm | Centered between screws",
        face="face1",
    )
    face1_blocks = extract_milling_blocks(f1_std)
    if cfg.milling.optimize_tsp and len(face1_blocks) > 1:
        face1_blocks = optimize_blocks_tsp(face1_blocks)
    disabled_set = set(cfg.staging.disabled_block_ids)
    for b in face1_blocks:
        if b.id in disabled_set:
            b.enabled = False
    if disabled_set:
        active_ids = [b.id for b in face1_blocks if b.enabled]
        f1_std = export_selected_blocks(face1_blocks, active_ids, cfg.machine, title="01_Face1_Bottom_Copper_Isolation.nc")

    files_map["01_Face1_Bottom_Copper_Isolation.nc"] = f1_std
    if cfg.milling.generate_deepcut:
        deep_name = f"01_Face1_Bottom_Copper_DeepCut_{cfg.milling.deepcut_z_mm:.2f}mm.nc"
        files_map[deep_name] = _process_raw_ngc(
            p2g_dir / "back.ngc", deep_name,
            f"Bottom Copper DeepCut | Z={cfg.milling.deepcut_z_mm:.2f}mm",
            face="face1", deepcut_z=cfg.milling.deepcut_z_mm,
        )

    # 02. Face 2 (Top Copper)
    f2_std = _process_raw_ngc(
        p2g_dir / "front.ngc",
        "02_Face2_Top_Copper_Isolation.nc",
        f"Top Copper ({cfg.milling.mode}) | Flip Axis X={plan.flip_axis_x:.2f}mm",
        face="face2",
    )
    face2_blocks = extract_milling_blocks(f2_std)
    files_map["02_Face2_Top_Copper_Isolation.nc"] = f2_std
    if cfg.milling.generate_deepcut:
        deep_f2_name = f"02_Face2_Top_Copper_DeepCut_{cfg.milling.deepcut_z_mm:.2f}mm.nc"
        files_map[deep_f2_name] = _process_raw_ngc(
            p2g_dir / "front.ngc", deep_f2_name,
            f"Top Copper DeepCut | Z={cfg.milling.deepcut_z_mm:.2f}mm",
            face="face2", deepcut_z=cfg.milling.deepcut_z_mm,
        )

    # 03. Drills (Face 1 & Face 2 aligned)
    drill_f1 = _process_raw_ngc(
        p2g_dir / "drill_back.ngc",
        "03_ThroughHole_Drills_Unified_Face1_Setup.nc",
        "Unified Through-Hole Drills (100% aligned to Face 1)",
        face="face1", is_drill=True,
    )
    drill_f2 = _process_raw_ngc(
        p2g_dir / "drill_front.ngc",
        "03_ThroughHole_Drills_Unified_Face2_Setup.nc",
        "Unified Through-Hole Drills (aligned to Face 2 after flip)",
        face="face2", is_drill=True,
    )
    files_map["03_ThroughHole_Drills_Unified_Face1_Setup.nc"] = drill_f1
    files_map["03_ThroughHole_Drills_Unified_Face2_Setup.nc"] = drill_f2

    # 04. Cutout with holding tabs
    cutout_name = f"04_Board_Cutout_{cfg.cutout.tool_diameter_mm:g}mm_EndMill.nc"
    cutout_gcode = generate_tabbed_cutout_gcode(plan, cfg.panel, cfg.cutout, cfg.machine)
    if cfg.cutout.enabled:
        files_map[cutout_name] = cutout_gcode

    # Pre-flight safety verification
    preflight = verify_job_outputs(files_map, board=board, plan=plan, machine=cfg.machine, drc_error_count=drc_errors)

    # Write main files to output_dir
    generated_paths: list[str] = []
    for fname, content in files_map.items():
        dst = output_dir / fname
        dst.write_text(content, encoding="utf-8")
        generated_paths.append(fname)

    # Subfolder: Drills_By_Size
    if cfg.staging.generate_drills_by_size:
        d_size_dir = output_dir / "Drills_By_Size"
        if d_size_dir.exists():
            shutil.rmtree(d_size_dir)
        d_size_dir.mkdir(parents=True, exist_ok=True)
        for fname, content in split_drills_by_size(drill_f1, cfg.machine).items():
            (d_size_dir / fname).write_text(content, encoding="utf-8")
            generated_paths.append(f"Drills_By_Size/{fname}")

    # Subfolder: Drills_Staged_Phases (includes Stage_00_SINGLE_TEST_HOLE)
    if cfg.staging.generate_staged_drills:
        d_stage_dir = output_dir / "Drills_Staged_Phases"
        if d_stage_dir.exists():
            shutil.rmtree(d_stage_dir)
        d_stage_dir.mkdir(parents=True, exist_ok=True)
        for fname, content in build_staged_drills(drill_f1, cfg.staging.test_hole_xy, cfg.machine).items():
            (d_stage_dir / fname).write_text(content, encoding="utf-8")
            generated_paths.append(f"Drills_Staged_Phases/{fname}")

    # Subfolder: Face1_Milling_Staged_Phases
    if cfg.staging.generate_staged_milling:
        m_stage_dir = output_dir / "Face1_Milling_Staged_Phases"
        if m_stage_dir.exists():
            shutil.rmtree(m_stage_dir)
        m_stage_dir.mkdir(parents=True, exist_ok=True)
        for fname, content in build_staged_milling_phases(face1_blocks, cfg.machine).items():
            (m_stage_dir / fname).write_text(content, encoding="utf-8")
            generated_paths.append(f"Face1_Milling_Staged_Phases/{fname}")

    # Save reproducible project config & working PCB copy
    cfg.save_json(output_dir / "project.k2g.json")
    generated_paths.append("project.k2g.json")
    shutil.copy2(panel_pcb, output_dir / f"{pcb_path.stem}_CNC_Panel.kicad_pcb")

    # Collect drill points for canvas overlay
    from backend.cam.verifier import _extract_xy_moves
    drill_pts_f1 = _extract_xy_moves(drill_f1)

    return PipelineResult(
        board=board,
        plan=plan,
        preflight=preflight,
        upgrade_stats=upgrade_stats,
        output_dir=str(output_dir),
        generated_files=sorted(generated_paths),
        face1_blocks=face1_blocks,
        face2_blocks=face2_blocks,
        drill_points_face1=drill_pts_f1,
        cutout_gcode=cutout_gcode,
    )
