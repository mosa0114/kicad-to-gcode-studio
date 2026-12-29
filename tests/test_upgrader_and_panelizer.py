from pathlib import Path
from backend.models.job import UpgradeRules, PanelConfig
from backend.kicad.board_upgrader import upgrade_pcb_for_cnc
from backend.kicad.panelizer import panelize_pcb
from backend.kicad.board_analyzer import analyze_board


def test_upgrade_and_dual_panelize_preserves_source(tmp_path: Path):
    src = Path("tests/fixtures/sample_board.kicad_pcb")
    orig_bytes = src.read_bytes()
    upgraded = tmp_path / "upgraded.kicad_pcb"

    stats = upgrade_pcb_for_cnc(src, upgraded, UpgradeRules(min_track_width_mm=0.8))
    assert src.read_bytes() == orig_bytes
    assert stats["pads_upgraded"] == 8
    assert stats["tracks_upgraded"] >= 1
    assert stats["zones_upgraded"] == 1

    up_board = analyze_board(upgraded)
    tb_pad = [p for p in up_board.pads if p.footprint_ref == "TB1"][0]
    assert abs(tb_pad.size_x_mm - 3.2) < 1e-3
    assert abs(tb_pad.drill_mm - 1.4) < 1e-3
    assert up_board.zones[0].connect_mode == "full"

    panel_pcb = tmp_path / "dual_panel.kicad_pcb"
    panel_info = panelize_pcb(upgraded, panel_pcb, PanelConfig(rows=2, cols=1, gap_mm=5.0))
    assert len(panel_info.pads) == len(up_board.pads) * 2
    assert abs(panel_info.height_mm - (up_board.height_mm * 2 + 5.0)) < 0.05
    assert abs(panel_info.width_mm - up_board.width_mm) < 0.05
    assert "+3.3V" in panel_info.perimeter_nets
