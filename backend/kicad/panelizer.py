"""Pure S-Expression KiCad Panelizer (rows x cols stacking with configurable gap)."""
from __future__ import annotations
import copy
import shutil
import uuid
from pathlib import Path
from typing import Any
from backend.models.job import PanelConfig
from backend.models.board import ParsedBoard
from .sexpr_parser import parse_sexpr, dump_sexpr, find_children, find_first, QuotedStr
from .board_analyzer import analyze_board, _to_float


def _fmt(v: float) -> str:
    return f"{v:.4f}".rstrip("0").rstrip(".")


def _refresh_uuids(node: Any) -> None:
    if isinstance(node, list):
        if len(node) == 2 and node[0] in ("uuid", "tstamp"):
            node[1] = QuotedStr(str(uuid.uuid4()))
            return
        for item in node:
            _refresh_uuids(item)


def _shift_xy_node(node: list[Any], dx: float, dy: float) -> None:
    if len(node) >= 3:
        node[1] = _fmt(_to_float(node[1]) + dx)
        node[2] = _fmt(_to_float(node[2]) + dy)


def _shift_item(item: list[Any], dx: float, dy: float, suffix: str) -> list[Any]:
    clone = copy.deepcopy(item)
    _refresh_uuids(clone)
    tag = clone[0]

    if tag == "footprint":
        at_node = find_first(clone, "at")
        if at_node:
            _shift_xy_node(at_node, dx, dy)
        # Suffix reference property so KiCad DRC sees unique designators
        for prop in find_children(clone, "property"):
            if len(prop) >= 3 and str(prop[1]) == "Reference":
                prop[2] = QuotedStr(f"{prop[2]}{suffix}")
        for ft in find_children(clone, "fp_text"):
            if len(ft) >= 3 and str(ft[1]) == "reference":
                ft[2] = QuotedStr(f"{ft[2]}{suffix}")
    elif tag in ("segment", "arc", "gr_line", "gr_rect", "gr_arc"):
        for pt_tag in ("start", "end", "mid"):
            pt = find_first(clone, pt_tag)
            if pt:
                _shift_xy_node(pt, dx, dy)
    elif tag == "via":
        at_node = find_first(clone, "at")
        if at_node:
            _shift_xy_node(at_node, dx, dy)
    elif tag == "zone":
        for poly_tag in ("polygon", "filled_polygon"):
            for poly in find_children(clone, poly_tag):
                pts = find_first(poly, "pts")
                if pts:
                    for xy in find_children(pts, "xy"):
                        _shift_xy_node(xy, dx, dy)
        # Clear cached filled_polygon so kicad-cli refills cleanly
        clone[:] = [c for c in clone if not (isinstance(c, list) and c and c[0] == "filled_polygon")]
    return clone


def panelize_pcb(src_pcb: Path, dst_pcb: Path, panel: PanelConfig) -> ParsedBoard:
    """Duplicate a single .kicad_pcb into a rows x cols panel with clean outer Edge.Cuts."""
    dst_pcb.parent.mkdir(parents=True, exist_ok=True)
    if panel.rows == 1 and panel.cols == 1:
        shutil.copy2(src_pcb, dst_pcb)
        return analyze_board(dst_pcb)

    base_info = analyze_board(src_pcb)
    tree = parse_sexpr(src_pcb.read_text(encoding="utf-8", errors="ignore"))

    step_x = base_info.width_mm + panel.gap_mm
    step_y = base_info.height_mm + panel.gap_mm

    # Collect items to duplicate (everything except Edge.Cuts drawings)
    base_items: list[list[Any]] = []
    for child in list(tree[1:]):
        if not (isinstance(child, list) and child):
            continue
        tag = child[0]
        if tag in ("footprint", "segment", "arc", "via", "zone"):
            base_items.append(child)
        elif tag in ("gr_rect", "gr_line", "gr_arc", "gr_poly"):
            ly = find_first(child, "layer")
            if ly and str(ly[1]) == "Edge.Cuts":
                tree.remove(child)

    # Duplicate across grid (skip r=0, c=0 which is the original)
    for r in range(panel.rows):
        for c in range(panel.cols):
            if r == 0 and c == 0:
                continue
            dx = c * step_x
            dy = r * step_y
            suffix = f"_R{r+1}C{c+1}" if panel.cols > 1 else f"_{r+1}"
            for item in base_items:
                tree.append(_shift_item(item, dx, dy, suffix))

    # Add unified outer Edge.Cuts rectangle for the full panel
    total_w = base_info.width_mm * panel.cols + panel.gap_mm * (panel.cols - 1)
    total_h = base_info.height_mm * panel.rows + panel.gap_mm * (panel.rows - 1)
    outer_rect = [
        "gr_rect",
        ["start", _fmt(base_info.min_x_mm), _fmt(base_info.min_y_mm)],
        ["end", _fmt(base_info.min_x_mm + total_w), _fmt(base_info.min_y_mm + total_h)],
        ["stroke", ["width", "0.1"], ["type", "solid"]],
        ["fill", "none"],
        ["layer", QuotedStr("Edge.Cuts")],
        ["uuid", QuotedStr(str(uuid.uuid4()))],
    ]
    tree.append(outer_rect)

    dst_pcb.write_text(dump_sexpr(tree) + "\n", encoding="utf-8")
    return analyze_board(dst_pcb)
