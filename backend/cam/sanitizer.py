"""GRBL 1.1 / Candle G-code Sanitizer — strips crashers & enforces safe preamble/footer."""
from __future__ import annotations
import re
from backend.models.machine import MachineProfile


def _clean_comments(line: str) -> str:
    if "(" not in line or ")" not in line:
        return line
    s = line.strip()
    if s.startswith("(") and s.endswith(")"):
        inner = re.sub(r"\s+", " ", s[1:-1].replace("(", " ").replace(")", " ")).strip()
        return f"( {inner} )\n"

    def _clean_inline(m: re.Match[str]) -> str:
        inner = re.sub(r"\s+", " ", m.group(1).replace("(", " ").replace(")", " ")).strip()
        return f"({inner})"

    # Collapse any nested parens inside first '(' .. last ')'
    first = line.find("(")
    last = line.rfind(")")
    if first != -1 and last > first:
        before = line[:first]
        inner = re.sub(r"\s+", " ", line[first + 1 : last].replace("(", " ").replace(")", " ")).strip()
        after = line[last + 1 :]
        return f"{before}({inner}){after}"
    return re.sub(r"\((.*?)\)", _clean_inline, line)


def sanitize_grbl_gcode(
    gcode: str,
    machine: MachineProfile,
    title: str,
    description: str,
    is_drill: bool = False,
) -> str:
    """Clean raw pcb2gcode or edited G-code for 100% crash-free GRBL 1.1 / Candle execution."""
    safe_title = title.replace("(", " ").replace(")", " ")
    safe_desc = description.replace("(", " ").replace(")", " ")
    out: list[str] = [
        f"( {safe_title} )\n",
        f"( Stock: {machine.stock_width_mm}x{machine.stock_height_mm}mm | Origin: {machine.origin.value} | WCS: {machine.wcs} )\n",
        f"( {safe_desc} )\n\n",
        "G21 (Units = mm)\n",
        "G90 (Absolute coordinates mode)\n",
        "G94 (Feedrate mm/min)\n",
        f"{machine.wcs} (Work Coordinate System)\n",
        f"M3 S{machine.spindle_rpm} (Spindle on clockwise)\n",
        f"G4 P{machine.spindle_dwell_s:g} (Dwell for spindle spin-up)\n",
        f"G0 Z{machine.safe_z_mm:.3f} (Safe clearance height)\n\n",
    ]

    in_preamble = True
    for raw in gcode.splitlines(keepends=True):
        s = raw.strip()
        if not s:
            continue
        # Strip GRBL unsupported/dangerous commands (keep T-number from "T1 M6" for drills!)
        if re.match(r"^\s*G0*4\s+P0(\.0*)?\b", s):
            continue
        if re.search(r"\bM0*6\b", s):
            if is_drill:
                mt = re.match(r"^\s*(T\d+)\b", s)
                if mt:
                    out.append(f"{mt.group(1)}\n")
            continue
        if re.match(r"^\s*(G21|G90|G94|G5[4-9]|M2|M30)\b", s):
            continue
        if not is_drill and in_preamble:
            if re.match(r"^(G0*0|G0*1)\s+[XY]", s):
                in_preamble = False
            elif re.match(r"^(T\d+|M5|M0|M3|G0*4|G0*0\s+Z)", s) or "Change tool bit" in s:
                continue

        line = _clean_comments(raw if raw.endswith("\n") else raw + "\n")
        # Clamp dangerous high retracts (e.g. Z20) to safe_z_mm
        line = re.sub(r"Z20(\.0+)?\b", f"Z{machine.safe_z_mm:.3f}", line)
        out.append(line)

    out.extend([
        "\nM5 (Spindle stop)\n",
        f"G0 Z{machine.safe_z_mm:.3f} (Safe park height)\n",
        "G0 X0 Y0 (Return to origin)\n",
        "M2 (Program end)\n",
    ])
    return "".join(out)
