from pathlib import Path
from backend.models.machine import MachineProfile
from backend.models.job import OffsetConfig
from backend.cam.coordinates import compute_coordinate_plan
from backend.cam.sanitizer import sanitize_grbl_gcode
from backend.cam.verifier import verify_job_outputs


def test_sanitizer_strips_grbl_crashers_and_preserves_safe_footer():
    machine = MachineProfile.preset_cnc3018_default()
    dirty = "T1 M06\nG04 P0.000\n( Outer (nested) comment )\nG00 Z20.000\nG00 X-100.0000 Y90.0000\nG01 Z-0.0500 F80\nM2\n"
    clean = sanitize_grbl_gcode(dirty, machine, "test.nc", "desc")
    assert "M06" not in clean and "M6" not in clean
    assert "G04 P0" not in clean
    assert "Z20" not in clean
    assert "((" not in clean
    assert "M3 S10000" in clean
    assert "G4 P2" in clean
    assert "G0 Z5.000" in clean
    assert "M5" in clean
    assert "M2" in clean


def test_verifier_catches_screw_collision_and_envelope_violation():
    machine = MachineProfile.preset_cnc3018_default()
    plan = compute_coordinate_plan(137.050, 146.250, machine, OffsetConfig())

    bad_screw_gcode = "G21\nG90\nG0 X-8.0000 Y90.0000\nG1 Z-0.05\nM2\n"
    report = verify_job_outputs({"01_Face1.nc": bad_screw_gcode}, board=None, plan=plan, machine=machine)
    assert not report.ok
    assert any(i.code == "SCREW_COLLISION" for i in report.issues)

    oob_gcode = "G21\nG90\nG0 X-310.0000 Y90.0000\nG1 Z-0.05\nM2\n"
    report2 = verify_job_outputs({"01_Face1.nc": oob_gcode}, board=None, plan=plan, machine=machine)
    assert not report2.ok
    assert any(i.code == "OUT_OF_BOUNDS" for i in report2.issues)
