from backend.models.machine import MachineProfile
from backend.cam.splitter import (
    extract_milling_blocks,
    optimize_blocks_tsp,
    export_selected_blocks,
    generate_resume_from_block,
    split_drills_by_size,
    build_staged_drills,
)


def test_bcnc_blocks_extract_tsp_and_resume():
    # Three blocks placed out of order: (-10,10), (-200,100), (-12,12)
    sample = "\n".join([
        "G21", "G90", "M3 S10000", "G0 Z5.000",
        "G00 X-10.0000 Y10.0000 ( rapid move to begin. )",
        "G01 Z-0.0500 F80.0", "G01 X-11.0000 Y10.0000 F200.0", "G00 Z3.0000",
        "G00 X-200.0000 Y100.0000 ( rapid move to begin. )",
        "G01 Z-0.0500 F80.0", "G01 X-205.0000 Y100.0000 F200.0", "G00 Z3.0000",
        "G00 X-12.0000 Y12.0000 ( rapid move to begin. )",
        "G01 Z-0.0500 F80.0", "G01 X-15.0000 Y12.0000 F200.0", "G00 Z3.0000",
        "M5", "M2",
    ])
    blocks = extract_milling_blocks(sample)
    assert len(blocks) == 3

    # TSP should visit (-10,10) -> (-12,12) -> (-200,100)
    ordered = optimize_blocks_tsp(blocks)
    assert [b.id for b in ordered] == [0, 2, 1]

    machine = MachineProfile.preset_cnc3018_default()
    # Single-track repair with deeper Z=-0.08
    repair = export_selected_blocks(blocks, [1], machine, title="Repair_Track_1", override_z=-0.08)
    assert "X-200.0000" in repair
    assert "X-10.0000" not in repair
    assert "Z-0.0800" in repair

    # Resume from block index 1
    resumed = generate_resume_from_block(blocks, start_block_index=1, machine=machine)
    assert "X-200.0000" in resumed
    assert "X-12.0000" in resumed
    assert "X-10.0000" not in resumed


def test_split_drills_by_size_and_stage0_test_hole():
    drill_gcode = "\n".join([
        "( Drills )",
        "G21", "G90",
        "T1 (0.90mm)",
        "G0 X-100.0000 Y50.0000", "G1 Z-2.0 F100", "G0 Z5.0",
        "G0 X-105.0000 Y50.0000", "G1 Z-2.0 F100", "G0 Z5.0",
        "T2 (1.00mm)",
        "G0 X-150.0000 Y90.0000", "G1 Z-2.0 F100", "G0 Z5.0",
        "G0 X-152.5400 Y90.0000", "G1 Z-2.0 F100", "G0 Z5.0",
        "M5", "M2",
    ])
    machine = MachineProfile.preset_cnc3018_default()
    by_size = split_drills_by_size(drill_gcode, machine)
    assert len(by_size) == 2
    assert any("0.90mm" in k for k in by_size)
    assert any("1.00mm" in k for k in by_size)

    staged = build_staged_drills(drill_gcode, test_hole_xy=(-152.54, 90.0), machine=machine)
    stage0 = [v for k, v in staged.items() if "Stage_00" in k][0]
    assert "X-152.5400" in stage0
    assert "X-150.0000" not in stage0

    # Strict GRBL safety: zero nested parentheses in any generated drill file!
    for content in list(by_size.values()) + list(staged.values()):
        for line in content.splitlines():
            assert line.count("(") <= 1 and line.count(")") <= 1, f"Nested parens: {line}"
