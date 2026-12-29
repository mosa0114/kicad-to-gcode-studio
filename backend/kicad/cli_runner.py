"""KiCad CLI runner (KiCad 8/9/10/11+) — zero dependency on deprecated pcbnew SWIG."""
from __future__ import annotations
import json
import shutil
import subprocess
from pathlib import Path


def detect_kicad_cli() -> Path:
    found = shutil.which("kicad-cli")
    if found:
        return Path(found)
    for ver in ("11.0", "10.0", "9.0", "8.0"):
        candidate = Path(rf"C:\Program Files\KiCad\{ver}\bin\kicad-cli.exe")
        if candidate.exists():
            return candidate
    raise FileNotFoundError("kicad-cli.exe not found in PATH or C:\\Program Files\\KiCad\\*")


class KicadCliRunner:
    def __init__(self, kicad_cli_path: Path | None = None):
        self.cli = kicad_cli_path or detect_kicad_cli()

    def export_gerbers(self, pcb_path: Path, out_dir: Path, check_zones: bool = True) -> dict[str, Path]:
        out_dir.mkdir(parents=True, exist_ok=True)
        cmd = [
            str(self.cli), "pcb", "export", "gerbers",
            "--output", str(out_dir) + "/",
            "--layers", "F.Cu,B.Cu,Edge.Cuts",
            "--no-protel-ext",
            "--no-x2",
            "--no-netlist",
            "--disable-aperture-macros",
        ]
        if check_zones:
            cmd.append("--check-zones")
        cmd.append(str(pcb_path))
        subprocess.run(cmd, check=True, stdin=subprocess.DEVNULL, capture_output=True, text=True)

        stem = pcb_path.stem
        return {
            "F.Cu": out_dir / f"{stem}-F_Cu.gbr",
            "B.Cu": out_dir / f"{stem}-B_Cu.gbr",
            "Edge.Cuts": out_dir / f"{stem}-Edge_Cuts.gbr",
        }

    def export_drill(self, pcb_path: Path, out_dir: Path) -> Path:
        out_dir.mkdir(parents=True, exist_ok=True)
        cmd = [
            str(self.cli), "pcb", "export", "drill",
            "--output", str(out_dir) + "/",
            str(pcb_path),
        ]
        subprocess.run(cmd, check=True, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        stem = pcb_path.stem
        pth = out_dir / f"{stem}-PTH.drl"
        plain = out_dir / f"{stem}.drl"
        return plain if plain.exists() else pth

    def run_drc(self, pcb_path: Path, out_json: Path) -> dict:
        out_json.parent.mkdir(parents=True, exist_ok=True)
        cmd = [
            str(self.cli), "pcb", "drc",
            "--format", "json",
            "--severity-error",
            "--output", str(out_json),
            str(pcb_path),
        ]
        subprocess.run(cmd, check=False, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        if out_json.exists():
            return json.loads(out_json.read_text(encoding="utf-8", errors="ignore"))
        return {"violations": [], "unconnected_items": []}
