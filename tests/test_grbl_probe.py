from backend.grbl.serial_controller import parse_grbl_probe, parse_grbl_status


def test_parse_grbl_status_with_probe_pin_and_overrides() -> None:
    parsed = parse_grbl_status(
        "<Idle|MPos:-20.000,30.000,-1.000|WCO:-5.000,10.000,0.000|FS:250,10000|Pn:P|Ov:120,50,100>"
    )
    assert parsed["state"] == "Idle"
    assert parsed["probe_triggered"] is True
    assert parsed["pins"] == "P"
    assert parsed["wpos"] == [-15.0, 20.0, -1.0]
    assert parsed["overrides"] == [120, 50, 100]


def test_parse_grbl_probe_response() -> None:
    prb = parse_grbl_probe("[PRB:-150.000,90.000,-0.035:1]", wco=[-10.0, 0.0, 0.0])
    assert prb is not None
    assert prb["success"] is True
    assert prb["wpos"] == [-140.0, 90.0, -0.035]
