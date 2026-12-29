import math
from backend.models.machine import MachineProfile, OriginCorner
from backend.models.job import OffsetConfig, OrientConfig, OrientPoint
from backend.cam.coordinates import compute_coordinate_plan, solve_orient_transform, apply_orient_to_gcode
from backend.cam.screws_generator import generate_fixing_screws_gcode


def test_dual_walkie_talkie_exact_centering_between_screws():
    machine = MachineProfile.preset_cnc3018_default()
    plan = compute_coordinate_plan(137.050, 146.250, machine, OffsetConfig())
    assert abs(plan.flip_axis_x - (-150.0)) < 1e-4
    assert abs(plan.centerline_y - 90.0) < 1e-4
    assert abs(plan.work_bbox[0] - (-218.525)) < 1e-3
    assert abs(plan.work_bbox[2] - (-81.475)) < 1e-3
    assert abs(plan.work_bbox[1] - 16.875) < 1e-3
    assert abs(plan.work_bbox[3] - 163.125) < 1e-3
    assert abs(plan.min_screw_clearance_mm - 75.475) < 1e-3

    gcode = generate_fixing_screws_gcode(plan, machine)
    assert "G0 X-6.0000 Y90.0000" in gcode
    assert "G0 X-294.0000 Y90.0000" in gcode
    assert "G1 Z-6.000" in gcode


def test_micro_shift_and_bottom_left_origin():
    machine = MachineProfile(stock_width_mm=200.0, stock_height_mm=150.0, origin=OriginCorner.BOTTOM_LEFT)
    plan = compute_coordinate_plan(100.0, 50.0, machine, OffsetConfig(global_shift_x_mm=2.0, global_shift_y_mm=-1.0))
    assert abs(plan.flip_axis_x - 100.0) < 1e-4
    assert abs(plan.work_bbox[0] - 52.0) < 1e-3
    assert abs(plan.work_bbox[2] - 152.0) < 1e-3
    assert abs(plan.work_bbox[1] - 49.0) < 1e-3


def test_bcnc_two_point_orient_rotation_and_translation():
    # Simulate a flipped board shifted by (+1.0, -0.5) and rotated by +2 degrees around origin
    angle_deg = 2.0
    rad = math.radians(angle_deg)
    tx, ty = 1.0, -0.5

    def fwd(x, y):
        return (x * math.cos(rad) - y * math.sin(rad) + tx, x * math.sin(rad) + y * math.cos(rad) + ty)

    p1_exp = (-100.0, 50.0)
    p2_exp = (-200.0, 130.0)
    p1_act = fwd(*p1_exp)
    p2_act = fwd(*p2_exp)

    orient = OrientConfig(
        enabled=True,
        points=[
            OrientPoint(expected_x=p1_exp[0], expected_y=p1_exp[1], actual_x=p1_act[0], actual_y=p1_act[1]),
            OrientPoint(expected_x=p2_exp[0], expected_y=p2_exp[1], actual_x=p2_act[0], actual_y=p2_act[1]),
        ],
    )
    tf = solve_orient_transform(orient)
    assert abs(tf.angle_deg - angle_deg) < 1e-4

    # Apply to a third test point
    p3_exp = (-150.0, 90.0)
    p3_expected_actual = fwd(*p3_exp)
    gcode = f"G0 X{p3_exp[0]:.4f} Y{p3_exp[1]:.4f}\n"
    warped = apply_orient_to_gcode(gcode, orient)
    import re
    got_x = float(re.search(r"X([-\d.]+)", warped).group(1))
    got_y = float(re.search(r"Y([-\d.]+)", warped).group(1))
    assert abs(got_x - p3_expected_actual[0]) < 1e-3
    assert abs(got_y - p3_expected_actual[1]) < 1e-3
