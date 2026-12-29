from pathlib import Path
from backend.models.machine import MachineProfile, OriginCorner, MacroSpec
from backend.models.job import JobConfig, OrientConfig, OrientPoint, AutolevelConfig


def test_default_cnc3018_preset_matches_workshop_setup(tmp_path: Path):
    machine = MachineProfile.preset_cnc3018_default()
    assert machine.stock_width_mm == 300.0
    assert machine.stock_height_mm == 180.0
    assert machine.origin == OriginCorner.BOTTOM_RIGHT
    assert machine.screw_margin_mm == 6.0
    assert machine.safe_z_mm == 5.0
    assert machine.spindle_rpm == 10000
    assert machine.spindle_dwell_s == 2.0
    assert machine.wcs == "G54"
    assert len(machine.macros) >= 2  # bCNC-style built-in macros (Z-probe, Park)

    cfg = JobConfig(machine=machine)
    out = tmp_path / "project.k2g.json"
    cfg.save_json(out)
    reloaded = JobConfig.load_json(out)
    assert reloaded == cfg


def test_bcnc_orient_and_autolevel_config_defaults():
    cfg = JobConfig()
    assert cfg.orient.enabled is False
    assert cfg.orient.points == []
    assert cfg.autolevel.enabled is False
    assert cfg.autolevel.grid_nx >= 3
    assert cfg.autolevel.grid_ny >= 3
    assert cfg.milling.optimize_tsp is True

    orient = OrientConfig(
        enabled=True,
        points=[
            OrientPoint(expected_x=-100.0, expected_y=50.0, actual_x=-101.0, actual_y=50.2),
            OrientPoint(expected_x=-200.0, expected_y=130.0, actual_x=-201.1, actual_y=130.0),
        ],
    )
    assert len(orient.points) == 2
