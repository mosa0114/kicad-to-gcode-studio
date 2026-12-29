"""pcb2gcode backend runner (Standard Isolation, Multi-Pass, Voronoi, Dual-Side Drills)."""
from __future__ import annotations
import re
import shutil
import subprocess
from pathlib import Path
from backend.models.job import MillingConfig, CutoutConfig
from backend.models.machine import MachineProfile

ZERO_START_BORDER_MM = 2.0250


def detect_pcb2gcode_exe() -> Path:
    found = shutil.which("pcb2gcode")
    if found:
        return Path(found)
    # Search upward from this file for cnc/pcb2gcode_bin/...
    cur = Path(__file__).resolve()
    for parent in [cur.parent, *cur.parents]:
        candidate = parent / "cnc" / "pcb2gcode_bin" / "pcb2gcode-2.4.0" / ".libs" / "pcb2gcode.exe"
        if candidate.exists():
            return candidate
    raise FileNotFoundError("pcb2gcode.exe not found in PATH or workspace cnc/pcb2gcode_bin/")


def run_pcb2gcode(
    gerbers: dict[str, Path],
    drill_file: Path,
    out_dir: Path,
    board_w: float,
    milling: MillingConfig,
    cutout: CutoutConfig,
    machine: MachineProfile,
    pcb2gcode_exe: Path | None = None,
) -> dict[str, Path]:
    """Run pcb2gcode for Face 1 (back) & Face 2 (front) isolation + aligned drill files.

    NOTE: Never applies any contour-stripping heuristic so wide perimeter tracks (+3.3V) stay 100% intact.
    """
    exe = pcb2gcode_exe or detect_pcb2gcode_exe()
    out_dir.mkdir(parents=True, exist_ok=True)
    mirror_axis = ZERO_START_BORDER_MM + (board_w / 2.0)

    eff_iso_width = max(
        milling.isolation_width_mm,
        milling.mill_diameter_mm * (1.0 + (milling.passes - 1) * (1.0 - milling.overlap_pct / 100.0)),
    )
    base_cmd = [
        str(exe),
        "--front", str(gerbers["F.Cu"]),
        "--back", str(gerbers["B.Cu"]),
        "--outline", str(gerbers["Edge.Cuts"]),
        "--drill", str(drill_file),
        "--output-dir", str(out_dir),
        "--metric", "--metricoutput", "--zero-start",
        "--nog64", "--nog81", "--nog91-1",
        "--mirror-axis", f"{mirror_axis:.4f}mm",
        "--mill-diameters", f"{milling.mill_diameter_mm:.3f}mm",
        "--isolation-width", f"{eff_iso_width:.3f}mm",
        "--milling-overlap", f"{milling.overlap_pct:.1f}%",
        "--zwork", f"{milling.z_work_mm:.3f}mm",
        "--zsafe", f"{machine.retract_z_mm:.3f}mm",
        "--zchange", f"{machine.safe_z_mm:.3f}mm",
        "--mill-feed", f"{milling.feed_xy_mm_min:.1f}",
        "--mill-vertfeed", f"{milling.feed_z_mm_min:.1f}",
        "--mill-speed", str(machine.spindle_rpm),
        "--cutter-diameter", f"{cutout.tool_diameter_mm:.3f}mm",
        "--zcut", f"{cutout.final_z_mm:.3f}mm",
        "--cut-infeed", f"{abs(cutout.final_z_mm) / max(1, cutout.passes):.3f}mm",
        "--cut-feed", f"{cutout.feed_xy_mm_min:.1f}",
        "--cut-vertfeed", f"{cutout.feed_z_mm_min:.1f}",
        "--cut-speed", str(machine.spindle_rpm),
        "--bridges", f"{cutout.tab_width_mm:.2f}mm",
        "--bridgesnum", "4",
        "--zbridges", f"{cutout.tab_z_mm:.3f}mm",
        "--zdrill", f"{milling.drill_depth_mm:.3f}mm",
        "--drill-feed", f"{milling.drill_feed_mm_min:.1f}",
        "--drill-speed", str(machine.spindle_rpm),
        "--tsp-2opt", "1" if milling.optimize_tsp else "0",
    ]
    if milling.mode == "voronoi":
        base_cmd.append("--voronoi")

    # Pass 1: Back-aligned drills (matches Face 1 Bottom Copper 100%)
    cmd_back = [*base_cmd, "--drill-side", "back", "--drill-output", "drill_back.ngc"]
    subprocess.run(cmd_back, check=True, stdin=subprocess.DEVNULL, capture_output=True, text=True)

    # Pass 2: Front-aligned drills (matches Face 2 Top Copper after flip)
    cmd_front = [*base_cmd, "--drill-side", "front", "--drill-output", "drill_front.ngc"]
    subprocess.run(cmd_front, check=True, stdin=subprocess.DEVNULL, capture_output=True, text=True)

    return {
        "back": out_dir / "back.ngc",
        "front": out_dir / "front.ngc",
        "outline": out_dir / "outline.ngc",
        "drill_back": out_dir / "drill_back.ngc",
        "drill_front": out_dir / "drill_front.ngc",
    }


def apply_deepcut_depth(lines: list[str], source_z: float, target_z: float) -> list[str]:
    """Generate a deeper isolation pass (e.g., -0.05mm -> -0.08mm) for uneven copper boards."""
    out: list[str] = []
    for line in lines:
        code_part, sep, comment_part = line.partition("(")

        def _repl_z(m: re.Match[str]) -> str:
            val = float(m.group(1))
            if abs(val - source_z) < 0.005:
                return f"Z{target_z:.4f}"
            return m.group(0)

        code_part = re.sub(r"Z([-\d.]+)", _repl_z, code_part)
        out.append(code_part + sep + comment_part)
    return out
