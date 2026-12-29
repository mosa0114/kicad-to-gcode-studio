from pathlib import Path
from backend.kicad.sexpr_parser import parse_sexpr, dump_sexpr
from backend.kicad.board_analyzer import analyze_board


def test_roundtrip_sexpr_and_analyze_board():
    fixture = Path("tests/fixtures/sample_board.kicad_pcb")
    raw = fixture.read_text(encoding="utf-8")
    tree = parse_sexpr(raw)
    reparsed = parse_sexpr(dump_sexpr(tree))
    assert reparsed == tree

    board = analyze_board(fixture)
    assert abs(board.width_mm - 60.0) < 0.01
    assert abs(board.height_mm - 40.0) < 0.01
    assert len(board.pads) == 8
    assert "+3.3V" in board.perimeter_nets

    # Check rotated footprint TB1 at (130, 110) angle 90 deg: pad 2 local (5.08, 0) -> rotated
    tb1_pad2 = [p for p in board.pads if p.footprint_ref == "TB1" and p.pad_number == "2"][0]
    assert abs(tb1_pad2.abs_x_mm - 130.0) < 0.01
    assert abs(tb1_pad2.abs_y_mm - 104.92) < 0.05 or abs(tb1_pad2.abs_y_mm - 115.08) < 0.05


def test_analyze_board_with_spaces_and_arabic_path(tmp_path: Path):
    arabic_dir = tmp_path / "بورد تجربه cnc"
    arabic_dir.mkdir()
    dst = arabic_dir / "test board.kicad_pcb"
    dst.write_text(Path("tests/fixtures/sample_board.kicad_pcb").read_text(encoding="utf-8"), encoding="utf-8")
    board = analyze_board(dst)
    assert abs(board.width_mm - 60.0) < 0.01
    assert len(board.pads) == 8


def test_analyze_kicad10_string_net_on_segments_and_zones(tmp_path: Path):
    """Regression test for KiCad 10 schema where (net \"+3.3V\") uses string name instead of integer ID."""
    raw = Path("tests/fixtures/sample_board.kicad_pcb").read_text(encoding="utf-8")
    raw_k10 = raw.replace("(net 2)", '(net "+3.3V")').replace("(net 1)", '(net "GND")')
    pcb = tmp_path / "kicad10_board.kicad_pcb"
    pcb.write_text(raw_k10, encoding="utf-8")
    board = analyze_board(pcb)
    assert "+3.3V" in board.perimeter_nets
    assert any(z.net_name == "GND" for z in board.zones)

