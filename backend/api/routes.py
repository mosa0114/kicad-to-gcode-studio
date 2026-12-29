"""FastAPI REST & WebSocket routes for KiCad-to-GCode Studio + bCNC Pendant & GRBL control."""
from __future__ import annotations
import io
import shutil
import tempfile
import uuid
import zipfile
from pathlib import Path
from typing import Literal
from fastapi import APIRouter, File, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, StreamingResponse
from pydantic import BaseModel

from backend.models.job import JobConfig
from backend.models.machine import MachineProfile
from backend.kicad.board_analyzer import analyze_board
from backend.pipeline.runner import PipelineResult, run_full_pipeline
from backend.cam.splitter import export_selected_blocks, generate_resume_from_block
from backend.grbl.autoleveler import HeightMapGrid, generate_probe_grid_gcode
from backend.grbl.serial_controller import GrblSerialController, list_serial_ports

router = APIRouter(prefix="/api", tags=["k2g-studio"])

WORKSPACES_ROOT = Path(tempfile.gettempdir()) / "k2g_studio_projects"
WORKSPACES_ROOT.mkdir(parents=True, exist_ok=True)
PRESETS_FILE = WORKSPACES_ROOT / "machine_presets.json"


class ProjectState:
    def __init__(self, project_id: str, pcb_path: Path, work_dir: Path, config: JobConfig):
        self.project_id = project_id
        self.pcb_path = pcb_path
        self.work_dir = work_dir
        self.config = config
        self.last_result: PipelineResult | None = None
        self.heightmap: HeightMapGrid | None = None


_PROJECTS: dict[str, ProjectState] = {}
_GRBL = GrblSerialController()


class SubsetExportRequest(BaseModel):
    mode: Literal["selected", "resume"] = "selected"
    face: Literal["face1", "face2"] = "face1"
    block_ids: list[int] = []
    start_block_index: int = 0
    override_z: float | None = None
    title: str = "Custom_Repair_Selection.nc"


class LocalFolderExportRequest(BaseModel):
    destination_dir: str


class GrblConnectRequest(BaseModel):
    port: str
    baudrate: int = 115200


class GrblJogRequest(BaseModel):
    dx: float = 0.0
    dy: float = 0.0
    dz: float = 0.0
    feed: float = 600.0


class GrblCommandRequest(BaseModel):
    command: str


class GrblStreamRequest(BaseModel):
    file_name: str


@router.get("/health")
def health() -> dict:
    return {"status": "ok", "app": "KiCad-to-GCode Studio", "grbl": _GRBL.last_status}


@router.get("/presets")
def get_presets() -> list[dict]:
    defaults = [
        MachineProfile.preset_cnc3018_default().model_dump(),
        MachineProfile(
            name="CNC 3018 Standard (Bottom-Left +X,+Y)",
            stock_width_mm=300.0,
            stock_height_mm=180.0,
            origin="bottom_left",
        ).model_dump(),
        MachineProfile(
            name="Compact FR4 Stock (150x100 Bottom-Right)",
            stock_width_mm=150.0,
            stock_height_mm=100.0,
            origin="bottom_right",
            screw_margin_mm=5.0,
        ).model_dump(),
    ]
    return defaults


@router.post("/projects/upload")
async def upload_kicad_pcb(file: UploadFile = File(...)) -> dict:
    if not file.filename or not file.filename.lower().endswith(".kicad_pcb"):
        raise HTTPException(status_code=400, detail="Please upload a valid .kicad_pcb file")

    pid = uuid.uuid4().hex[:10]
    proj_dir = WORKSPACES_ROOT / pid
    proj_dir.mkdir(parents=True, exist_ok=True)
    pcb_path = proj_dir / Path(file.filename).name
    content = await file.read()
    pcb_path.write_bytes(content)

    board = analyze_board(pcb_path)
    cfg = JobConfig()
    state = ProjectState(pid, pcb_path, proj_dir, cfg)
    _PROJECTS[pid] = state

    return {
        "project_id": pid,
        "board": board.model_dump(),
        "config": cfg.model_dump(),
    }


@router.post("/projects/{project_id}/generate")
def generate_project(project_id: str, cfg: JobConfig) -> dict:
    state = _PROJECTS.get(project_id)
    if not state:
        raise HTTPException(status_code=404, detail="Project not found")

    state.config = cfg
    out_dir = state.work_dir / "GCODE_READY"
    cache_dir = state.work_dir / ".cam_cache"
    res = run_full_pipeline(state.pcb_path, cfg, out_dir, heightmap=state.heightmap, cache_root=cache_dir)
    state.last_result = res

    return {
        "project_id": project_id,
        "board": res.board.model_dump(),
        "plan": res.plan.model_dump(),
        "preflight": res.preflight.model_dump(),
        "upgrade_stats": res.upgrade_stats,
        "generated_files": res.generated_files,
        "preview": {
            "face1_blocks": [
                {"id": b.id, "name": b.name, "enabled": b.enabled, "bbox": b.bbox, "points": b.points}
                for b in res.face1_blocks
            ],
            "face2_blocks": [
                {"id": b.id, "name": b.name, "enabled": b.enabled, "bbox": b.bbox, "points": b.points}
                for b in res.face2_blocks
            ],
            "drill_points_face1": res.drill_points_face1,
        },
    }


@router.post("/projects/{project_id}/export-subset")
def export_subset(project_id: str, req: SubsetExportRequest) -> dict:
    state = _PROJECTS.get(project_id)
    if not state or not state.last_result:
        raise HTTPException(status_code=404, detail="Generate the project first before exporting a subset")

    blocks = state.last_result.face1_blocks if req.face == "face1" else state.last_result.face2_blocks
    if req.mode == "resume":
        gcode = generate_resume_from_block(blocks, req.start_block_index, state.config.machine)
        fname = f"RESUME_{req.face}_From_Block_{req.start_block_index:03d}.nc"
    else:
        gcode = export_selected_blocks(blocks, req.block_ids, state.config.machine, title=req.title, override_z=req.override_z)
        fname = req.title if req.title.endswith(".nc") else f"{req.title}.nc"

    # Also save into GCODE_READY/Custom_Repairs/
    rep_dir = state.work_dir / "GCODE_READY" / "Custom_Repairs"
    rep_dir.mkdir(parents=True, exist_ok=True)
    (rep_dir / fname).write_text(gcode, encoding="utf-8")
    return {"file_name": fname, "gcode": gcode}


@router.get("/projects/{project_id}/file/{file_path:path}")
def read_generated_file(project_id: str, file_path: str) -> dict:
    state = _PROJECTS.get(project_id)
    if not state:
        raise HTTPException(status_code=404, detail="Project not found")
    base = (state.work_dir / "GCODE_READY").resolve()
    target = (base / file_path).resolve()
    if not str(target).startswith(str(base)) or not target.exists():
        raise HTTPException(status_code=404, detail="File not found")
    return {"file_name": file_path, "content": target.read_text(encoding="utf-8", errors="ignore")}


@router.get("/projects/{project_id}/download-zip")
def download_zip(project_id: str):
    state = _PROJECTS.get(project_id)
    if not state or not state.last_result:
        raise HTTPException(status_code=404, detail="Generate the project first")
    base = state.work_dir / "GCODE_READY"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(base.rglob("*")):
            if p.is_file() and ".cam_cache" not in p.parts:
                zf.write(p, p.relative_to(base))
    buf.seek(0)
    zip_name = f"{state.pcb_path.stem}_GCODE_READY.zip"
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{zip_name}"'},
    )


@router.post("/projects/{project_id}/export-folder")
def export_to_local_folder(project_id: str, req: LocalFolderExportRequest) -> dict:
    state = _PROJECTS.get(project_id)
    if not state or not state.last_result:
        raise HTTPException(status_code=404, detail="Generate the project first")
    src = state.work_dir / "GCODE_READY"
    dst = Path(req.destination_dir)
    dst.mkdir(parents=True, exist_ok=True)
    copied = 0
    for p in src.rglob("*"):
        if ".cam_cache" in p.parts:
            continue
        rel = p.relative_to(src)
        target = dst / rel
        if p.is_dir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(p, target)
            copied += 1
    return {"destination": str(dst), "files_copied": copied}


@router.post("/projects/{project_id}/probe-grid")
def create_probe_grid(project_id: str) -> dict:
    state = _PROJECTS.get(project_id)
    if not state or not state.last_result:
        raise HTTPException(status_code=404, detail="Generate project first")
    al = state.config.autolevel
    gcode = generate_probe_grid_gcode(
        state.last_result.plan.work_bbox,
        grid_nx=al.grid_nx,
        grid_ny=al.grid_ny,
        probe_feed=al.probe_feed_mm_min,
        z_safe=al.probe_z_safe_mm,
        z_min=al.probe_z_min_mm,
    )
    return {"gcode": gcode}


@router.post("/projects/{project_id}/heightmap")
def upload_heightmap(project_id: str, grid: HeightMapGrid) -> dict:
    state = _PROJECTS.get(project_id)
    if not state:
        raise HTTPException(status_code=404, detail="Project not found")
    state.heightmap = grid
    return {"status": "stored", "nx": len(grid.x_coords), "ny": len(grid.y_coords)}


# --- Phase 3: Direct GRBL 1.1 Control & bCNC Web Pendant Endpoints ---

@router.get("/grbl/ports")
def grbl_ports() -> list[dict]:
    return list_serial_ports()


@router.get("/grbl/status")
def grbl_status() -> dict:
    return {"status": _GRBL.poll_status(), "log": _GRBL.console_log[-30:]}


@router.post("/grbl/connect")
def grbl_connect(req: GrblConnectRequest) -> dict:
    try:
        return _GRBL.connect(req.port, req.baudrate)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/grbl/disconnect")
def grbl_disconnect() -> dict:
    _GRBL.disconnect()
    return {"status": "disconnected"}


@router.post("/grbl/jog")
def grbl_jog(req: GrblJogRequest) -> dict:
    try:
        replies = _GRBL.jog(req.dx, req.dy, req.dz, req.feed)
        return {"replies": replies, "status": _GRBL.poll_status()}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/grbl/command")
def grbl_command(req: GrblCommandRequest) -> dict:
    try:
        replies = _GRBL.send_command(req.command)
        return {"replies": replies, "status": _GRBL.poll_status()}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/grbl/probe")
def grbl_probe(req: GrblCommandRequest) -> dict:
    try:
        prb = _GRBL.probe_command(req.command)
        return {"probe": prb, "status": _GRBL.poll_status()}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/grbl/realtime/{action}")
def grbl_realtime(
    action: Literal[
        "hold", "resume", "estop", "jog_cancel",
        "feed_plus", "feed_minus", "feed_reset", "feed_plus1", "feed_minus1",
        "rapid_100", "rapid_50", "rapid_25",
        "spindle_plus", "spindle_minus", "spindle_reset", "spindle_toggle",
    ]
) -> dict:
    codes = {
        "hold": b"!",
        "resume": b"~",
        "jog_cancel": b"\x85",
        "feed_reset": b"\x90",
        "feed_plus": b"\x91",
        "feed_minus": b"\x92",
        "feed_plus1": b"\x93",
        "feed_minus1": b"\x94",
        "rapid_100": b"\x95",
        "rapid_50": b"\x96",
        "rapid_25": b"\x97",
        "spindle_reset": b"\x99",
        "spindle_plus": b"\x9a",
        "spindle_minus": b"\x9b",
        "spindle_toggle": b"\x9e",
    }
    if action == "estop":
        _GRBL.emergency_stop()
    else:
        _GRBL.send_realtime(codes[action])
    return {"action": action, "status": _GRBL.last_status}


@router.post("/projects/{project_id}/grbl/stream")
def grbl_stream_file(project_id: str, req: GrblStreamRequest) -> dict:
    state = _PROJECTS.get(project_id)
    if not state:
        raise HTTPException(status_code=404, detail="Project not found")
    target = (state.work_dir / "GCODE_READY" / req.file_name).resolve()
    if not target.exists():
        raise HTTPException(status_code=404, detail="G-code file not found")
    try:
        _GRBL.stream_gcode(target.read_text(encoding="utf-8", errors="ignore"))
        return {"status": "streaming", "file_name": req.file_name}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))
