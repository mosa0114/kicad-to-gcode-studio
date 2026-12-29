from pathlib import Path
from fastapi.testclient import TestClient
from backend.main import app


def test_api_upload_generate_subset_and_download_zip():
    client = TestClient(app)
    fixture = Path("tests/fixtures/sample_board.kicad_pcb")

    with fixture.open("rb") as f:
        r_up = client.post("/api/projects/upload", files={"file": ("sample_board.kicad_pcb", f, "application/octet-stream")})
    assert r_up.status_code == 200
    data = r_up.json()
    pid = data["project_id"]
    assert data["board"]["width_mm"] == 60.0

    # Generate with -1.0mm shift
    cfg = data["config"]
    cfg["offsets"]["global_shift_x_mm"] = -1.0
    r_gen = client.post(f"/api/projects/{pid}/generate", json=cfg)
    assert r_gen.status_code == 200
    gen = r_gen.json()
    assert gen["preflight"]["ok"] is True
    assert len(gen["preview"]["face1_blocks"]) >= 2

    # Export a single-track repair subset
    first_block_id = gen["preview"]["face1_blocks"][0]["id"]
    r_sub = client.post(
        f"/api/projects/{pid}/export-subset",
        json={"mode": "selected", "face": "face1", "block_ids": [first_block_id], "override_z": -0.08},
    )
    assert r_sub.status_code == 200
    assert "Z-0.0800" in r_sub.json()["gcode"]

    # Download ZIP
    r_zip = client.get(f"/api/projects/{pid}/download-zip")
    assert r_zip.status_code == 200
    assert r_zip.headers["content-type"] == "application/zip"
    assert len(r_zip.content) > 500
