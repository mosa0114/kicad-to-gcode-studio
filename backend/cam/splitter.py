"""bCNC-inspired Block Editor, TSP Optimizer, Staged Drills, Stage_00 Test Hole, Single-Track Repair & Resume."""
from __future__ import annotations
import math
import re
from pydantic import BaseModel
from backend.models.machine import MachineProfile


class MillingBlock(BaseModel):
    id: int
    name: str
    enabled: bool = True
    start_xy: tuple[float, float]
    end_xy: tuple[float, float]
    bbox: tuple[float, float, float, float]  # (x_min, y_min, x_max, y_max)
    points: list[tuple[float, float]]
    lines: list[str]


def _safe_cmt(text: str) -> str:
    """Strip any inner parentheses so GRBL 1.1 / Candle never sees nested comments."""
    return re.sub(r"\s+", " ", text.replace("(", "[").replace(")", "]")).strip()


def _wrap_program(title: str, desc: str, body_lines: list[str], machine: MachineProfile) -> str:
    header = [
        f"( {_safe_cmt(title)} )\n",
        f"( {_safe_cmt(desc)} )\n\n",
        "G21 (Units = mm)\n",
        "G90 (Absolute coordinates mode)\n",
        "G94 (Feedrate mm/min)\n",
        f"{machine.wcs} (Work Coordinate System)\n",
        f"M3 S{machine.spindle_rpm} (Spindle on)\n",
        f"G4 P{machine.spindle_dwell_s:g} (Dwell for spin-up)\n",
        f"G0 Z{machine.safe_z_mm:.3f} (Safe clearance)\n\n",
    ]
    footer = [
        "\nM5 (Spindle stop)\n",
        f"G0 Z{machine.safe_z_mm:.3f} (Safe park height)\n",
        "G0 X0 Y0 (Return to origin)\n",
        "M2 (Program end)\n",
    ]
    return "".join(header + body_lines + footer)


def extract_milling_blocks(gcode: str) -> list[MillingBlock]:
    """Parse isolation/Voronoi G-code into discrete bCNC-style selectable contour blocks."""
    blocks: list[MillingBlock] = []
    cur_lines: list[str] = []
    cur_pts: list[tuple[float, float]] = []
    in_cut = False
    cur_x, cur_y = 0.0, 0.0

    def _flush() -> None:
        nonlocal cur_lines, cur_pts
        if cur_lines and cur_pts:
            xs = [p[0] for p in cur_pts]
            ys = [p[1] for p in cur_pts]
            bid = len(blocks)
            blocks.append(MillingBlock(
                id=bid,
                name=f"Contour_{bid:03d}",
                enabled=True,
                start_xy=cur_pts[0],
                end_xy=cur_pts[-1],
                bbox=(min(xs), min(ys), max(xs), max(ys)),
                points=cur_pts,
                lines=cur_lines,
            ))
        cur_lines = []
        cur_pts = []

    for raw_line in gcode.splitlines(keepends=True):
        s = raw_line.strip()
        code = s.partition("(")[0].strip()
        if not code:
            continue

        mx = re.search(r"X([-\d.]+)", code)
        my = re.search(r"Y([-\d.]+)", code)
        mz = re.search(r"Z([-\d.]+)", code)
        is_rapid = bool(re.match(r"^G0*0\b", code))
        is_feed = bool(re.match(r"^G0*1\b", code))

        if mx:
            cur_x = float(mx.group(1))
        if my:
            cur_y = float(my.group(1))

        # Ignore final park G0 X0 Y0
        if is_rapid and mx and my and cur_x == 0.0 and cur_y == 0.0:
            _flush()
            in_cut = False
            continue

        if is_rapid and (mx or my):
            _flush()
            in_cut = True
            cur_lines = [raw_line if raw_line.endswith("\n") else raw_line + "\n"]
            cur_pts = [(cur_x, cur_y)]
        elif in_cut:
            cur_lines.append(raw_line if raw_line.endswith("\n") else raw_line + "\n")
            if is_feed and (mx or my):
                cur_pts.append((cur_x, cur_y))
            if is_rapid and mz and float(mz.group(1)) > 0:
                _flush()
                in_cut = False

    _flush()
    return blocks


def optimize_blocks_tsp(blocks: list[MillingBlock], start_xy: tuple[float, float] = (0.0, 0.0)) -> list[MillingBlock]:
    """bCNC-style Nearest-Neighbor TSP ordering to minimize wasted rapid air-travel."""
    remaining = list(blocks)
    ordered: list[MillingBlock] = []
    cur = start_xy
    while remaining:
        best_idx = min(
            range(len(remaining)),
            key=lambda i: math.hypot(remaining[i].start_xy[0] - cur[0], remaining[i].start_xy[1] - cur[1]),
        )
        nxt = remaining.pop(best_idx)
        ordered.append(nxt)
        cur = nxt.end_xy
    return ordered


def export_selected_blocks(
    blocks: list[MillingBlock],
    selected_ids: list[int],
    machine: MachineProfile,
    title: str = "Selected_Tracks.nc",
    override_z: float | None = None,
) -> str:
    """Export only user-selected bCNC blocks (single-track repair or custom phase)."""
    wanted = set(selected_ids)
    body: list[str] = []
    for b in blocks:
        if b.id not in wanted or not b.enabled:
            continue
        body.append(f"(Block-name: {b.name})\n")
        for line in b.lines:
            if override_z is not None:
                code, sep, cmt = line.partition("(")
                code = re.sub(r"Z(-[\d.]+)", f"Z{override_z:.4f}", code)
                body.append(code + sep + cmt)
            else:
                body.append(line)
    desc = f"bCNC Block Export | Blocks: {len(wanted)}" + (f" | Override Z={override_z:.3f}mm" if override_z else "")
    return _wrap_program(title, desc, body, machine)


def generate_resume_from_block(
    blocks: list[MillingBlock],
    start_block_index: int,
    machine: MachineProfile,
) -> str:
    """Generate a safe resume G-code starting cleanly at contour index N."""
    subset = [b for b in blocks[start_block_index:] if b.enabled]
    body: list[str] = []
    for b in subset:
        body.append(f"(Block-name: {b.name})\n")
        body.extend(b.lines)
    return _wrap_program(
        f"RESUME_From_Block_{start_block_index:03d}.nc",
        f"Safe Resume starting at block {start_block_index} ({len(subset)} remaining blocks)",
        body,
        machine,
    )


def build_staged_milling_phases(blocks: list[MillingBlock], machine: MachineProfile) -> dict[str, str]:
    """Automatically split isolation contours into 4 manageable workshop phases."""
    if not blocks:
        return {}
    all_x = [p[0] for b in blocks for p in b.points]
    all_y = [p[1] for b in blocks for p in b.points]
    x_min, x_max = min(all_x), max(all_x)
    y_min, y_max = min(all_y), max(all_y)
    board_span = max(x_max - x_min, y_max - y_min, 1.0)
    x_mid = (x_min + x_max) / 2.0
    y_mid = (y_min + y_max) / 2.0

    groups: dict[str, list[int]] = {
        "Phase_01_Center_ICs_And_Fine_Pads.nc": [],
        "Phase_02_Right_Side_And_Terminals.nc": [],
        "Phase_03_Left_Side_And_Peripherals.nc": [],
        "Phase_04_Main_Perimeter_And_Power_Buses.nc": [],
    }
    for b in blocks:
        bx0, by0, bx1, by1 = b.bbox
        span = max(bx1 - bx0, by1 - by0)
        cx, cy = (bx0 + bx1) / 2.0, (by0 + by1) / 2.0
        if span > board_span * 0.42:
            groups["Phase_04_Main_Perimeter_And_Power_Buses.nc"].append(b.id)
        elif abs(cx - x_mid) < (x_max - x_min) * 0.28 and abs(cy - y_mid) < (y_max - y_min) * 0.30:
            groups["Phase_01_Center_ICs_And_Fine_Pads.nc"].append(b.id)
        elif cx >= x_mid:
            groups["Phase_02_Right_Side_And_Terminals.nc"].append(b.id)
        else:
            groups["Phase_03_Left_Side_And_Peripherals.nc"].append(b.id)

    return {
        fname: export_selected_blocks(blocks, ids, machine, title=fname)
        for fname, ids in groups.items()
        if ids
    }


def _parse_drill_tools(drill_gcode: str) -> list[tuple[int, str, list[list[str]]]]:
    """Parse a unified drill file into [(tool_num, dia_label, [hole_block_lines, ...])]."""
    tool_diameters: dict[int, str] = {}
    # Match both explicit mm (T1 0.90mm) and pcb2gcode tool comments like ( MSG, Change tool bit to drill size 0.90000mm ) or ( T1 0.9000 )
    last_t_for_msg: int | None = None
    for line in drill_gcode.splitlines():
        m = re.search(r"T(\d+)\s*[^\d\n]*?(\d+(?:\.\d+)?)\s*mm\b", line, re.IGNORECASE)
        if m:
            dia_val = float(m.group(2))
            if 0.1 <= dia_val <= 10.0:
                tool_diameters[int(m.group(1))] = f"{dia_val:.2f}mm"
        mt_only = re.match(r"^\s*T(\d+)\b", line)
        if mt_only:
            last_t_for_msg = int(mt_only.group(1))
        m_msg = re.search(r"drill\s+size\s+(\d+(?:\.\d+)?)\s*mm", line, re.IGNORECASE)
        if m_msg and last_t_for_msg is not None:
            tool_diameters[last_t_for_msg] = f"{float(m_msg.group(1)):.2f}mm"

    sections: dict[int, list[list[str]]] = {}
    cur_t: int | None = None
    cur_hole: list[str] = []

    for raw in drill_gcode.splitlines(keepends=True):
        s = raw.strip()
        mt = re.match(r"^T(\d+)\b", s)
        if mt:
            if cur_t is not None and cur_hole:
                sections.setdefault(cur_t, []).append(cur_hole)
                cur_hole = []
            cur_t = int(mt.group(1))
            continue
        if cur_t is None:
            continue
        if re.match(r"^(M5|M2|M30|M0)\b", s) or "Change tool bit" in s:
            continue
        if re.match(r"^G0*0\s+X0(\.0+)?\s+Y0(\.0+)?\b", s):
            continue
        if re.match(r"^G0*0\s+X", s):
            if cur_hole:
                sections.setdefault(cur_t, []).append(cur_hole)
            cur_hole = [raw if raw.endswith("\n") else raw + "\n"]
        elif cur_hole:
            cur_hole.append(raw if raw.endswith("\n") else raw + "\n")

    if cur_t is not None and cur_hole:
        sections.setdefault(cur_t, []).append(cur_hole)

    result = []
    for t_num in sorted(sections.keys()):
        dia = tool_diameters.get(t_num, f"T{t_num}")
        result.append((t_num, dia, sections[t_num]))
    return result


def split_drills_by_size(unified_drill_gcode: str, machine: MachineProfile) -> dict[str, str]:
    """Generate one clean single-bit .nc file per drill tool size (zero M6 crashes)."""
    out: dict[str, str] = {}
    for idx, (t_num, dia, holes) in enumerate(_parse_drill_tools(unified_drill_gcode), start=1):
        fname = f"Drill_Tool_{idx:02d}_{dia}_{len(holes)}Holes.nc"
        body = [line for hole in holes for line in hole]
        out[fname] = _wrap_program(fname, f"Tool T{t_num} ({dia}) | {len(holes)} Holes", body, machine)
    return out


def build_staged_drills(
    unified_drill_gcode: str,
    test_hole_xy: tuple[float, float] | None,
    machine: MachineProfile,
) -> dict[str, str]:
    """Build Stage_00_SINGLE_TEST_HOLE + ordered single-bit drill stages."""
    tools = _parse_drill_tools(unified_drill_gcode)
    out: dict[str, str] = {}

    # Find closest hole to test_hole_xy (or default to first hole of the tool with most holes)
    all_holes: list[tuple[float, float, str, list[str]]] = []
    for _, dia, holes in tools:
        for h in holes:
            mx = re.search(r"X([-\d.]+)", h[0])
            my = re.search(r"Y([-\d.]+)", h[0])
            if mx and my:
                all_holes.append((float(mx.group(1)), float(my.group(1)), dia, h))

    if all_holes:
        if test_hole_xy is not None:
            best = min(all_holes, key=lambda item: math.hypot(item[0] - test_hole_xy[0], item[1] - test_hole_xy[1]))
        else:
            # Prefer ~1.0mm IC header hole if available, else first hole
            ic_holes = [h for h in all_holes if "1.00" in h[2]]
            best = ic_holes[0] if ic_holes else all_holes[0]

        stage0_name = "Stage_00_SINGLE_TEST_HOLE_Verify_Alignment.nc"
        out[stage0_name] = _wrap_program(
            stage0_name,
            f"Single Test Hole ({best[2]}) at X={best[0]:.4f} Y={best[1]:.4f} for visual concentricity check",
            best[3],
            machine,
        )

    for idx, (t_num, dia, holes) in enumerate(tools, start=1):
        fname = f"Stage_{idx:02d}_Drills_{dia}_{len(holes)}Holes.nc"
        body = [line for hole in holes for line in hole]
        out[fname] = _wrap_program(fname, f"Stage {idx:02d}: Tool T{t_num} ({dia}) | {len(holes)} Holes", body, machine)

    return out
