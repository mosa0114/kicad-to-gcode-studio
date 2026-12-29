from pathlib import Path
from backend.models.job import JobConfig, PanelConfig, OffsetConfig
from backend.pipeline.runner import run_full_pipeline


def test_full_pipeline_generates_verified_dual_panel_gcode_ready(tmp_path: Path):
    src = Path("tests/fixtures/sample_board.kicad_pcb")
    cfg = JobConfig(
        panel=PanelConfig(rows=2, cols=1, gap_mm=5.0),
        offsets=OffsetConfig(auto_center_between_screws=True),
    )
    out_dir = tmp_path / "GCODE_READY"
    result = run_full_pipeline(src, cfg, out_dir)

    assert result.preflight.ok, f"Preflight failed: {result.preflight.issues}"
    assert "+3.3V" in result.preflight.perimeter_nets_verified
    assert (out_dir / "00_Fixing_2_Screws_Centerline_3.175mm.nc").exists()
    assert (out_dir / "01_Face1_Bottom_Copper_Isolation.nc").exists()
    assert (out_dir / "01_Face1_Bottom_Copper_DeepCut_-0.08mm.nc").exists()
    assert (out_dir / "02_Face2_Top_Copper_Isolation.nc").exists()
    assert (out_dir / "03_ThroughHole_Drills_Unified_Face1_Setup.nc").exists()
    assert (out_dir / "04_Board_Cutout_2mm_EndMill.nc").exists()
    assert (out_dir / "Drills_By_Size").is_dir()
    assert (out_dir / "Drills_Staged_Phases" / "Stage_00_SINGLE_TEST_HOLE_Verify_Alignment.nc").exists()
    assert (out_dir / "Face1_Milling_Staged_Phases").is_dir()
    assert (out_dir / "project.k2g.json").exists()
    assert len(result.face1_blocks) >= 4
