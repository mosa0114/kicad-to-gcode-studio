from backend.models.machine import MachineProfile
from backend.models.job import OffsetConfig, PanelConfig, CutoutConfig, CustomTab
from backend.cam.coordinates import compute_coordinate_plan
from backend.cam.cutout_generator import generate_tabbed_cutout_gcode
from backend.cam.pcb2gcode_engine import apply_deepcut_depth


def test_dual_panel_cutout_has_outer_and_dividing_slot_tabs():
    machine = MachineProfile.preset_cnc3018_default()
    plan = compute_coordinate_plan(137.050, 146.250, machine, OffsetConfig())
    gcode = generate_tabbed_cutout_gcode(plan, PanelConfig(rows=2, cols=1, gap_mm=5.0), CutoutConfig(), machine)
    assert "PASS 4/4" in gcode
    assert "Z-0.7000" in gcode
    assert "Z-1.8000" in gcode
    assert "Y90.0000" in gcode


def test_apply_deepcut_replaces_work_z_cleanly():
    lines = ["G0 Z3.000\n", "G1 Z-0.0500 F80.0\n", "G1 X-100 Y50 F200.0\n"]
    deep = apply_deepcut_depth(lines, source_z=-0.05, target_z=-0.08)
    assert any("Z-0.0800" in l for l in deep)
    assert not any("Z-0.05" in l for l in deep)
