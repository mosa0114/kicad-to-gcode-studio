from pathlib import Path
from backend.grbl.autoleveler import (
    HeightMapGrid,
    generate_probe_grid_gcode,
    apply_bilinear_heightmap,
    save_bcnc_probe_file,
    load_bcnc_probe_file,
)
from backend.grbl.serial_controller import parse_grbl_status, build_jog_command


def test_bilinear_heightmap_subdivides_and_adjusts_z(tmp_path: Path):
    grid = HeightMapGrid(
        x_coords=[-200.0, -100.0],
        y_coords=[0.0, 100.0],
        z_matrix=[[0.0, 0.2], [0.0, 0.2]],  # Tilted board: +0.2mm higher at X=-100
    )
    gcode = "G21\nG90\nG0 X-200.0 Y50.0\nG1 Z-0.050 F80\nG1 X-100.0 Y50.0 F200\nM2\n"
    warped = apply_bilinear_heightmap(gcode, grid, max_segment_mm=10.0)
    assert "X-150.0000" in warped
    assert "Z0.0500" in warped

    # bCNC .probe file round-trip
    probe_path = tmp_path / "board.probe"
    save_bcnc_probe_file(grid, probe_path)
    loaded = load_bcnc_probe_file(probe_path)
    assert loaded.x_coords == grid.x_coords
    assert loaded.y_coords == grid.y_coords
    assert loaded.z_matrix == grid.z_matrix


def test_probe_grid_gcode_and_grbl_helpers():
    probe_nc = generate_probe_grid_gcode((-200.0, 20.0, -100.0, 120.0), grid_nx=3, grid_ny=3)
    assert probe_nc.count("G38.2") == 9

    status = parse_grbl_status("<Idle|MPos:-10.000,20.500,-1.200|WPos:-10.000,20.500,-1.200|FS:0,10000>")
    assert status["state"] == "Idle"
    assert status["mpos"] == [-10.0, 20.5, -1.2]
    assert status["spindle_rpm"] == 10000

    jog = build_jog_command(dx=-1.0, dy=0.5, dz=0.0, feed=600.0)
    assert jog.startswith("$J=G91 G21")
    assert "X-1.000" in jog and "Y0.500" in jog and "F600" in jog
