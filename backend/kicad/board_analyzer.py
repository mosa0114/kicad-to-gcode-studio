"""Pure S-Expression KiCad .kicad_pcb board analyzer (KiCad 8/9/10/11 compatible)."""
from __future__ import annotations
import math
from pathlib import Path
from typing import Any
from backend.models.board import ParsedBoard, PadInfo, TrackInfo, ZoneInfo
from .sexpr_parser import parse_sexpr, find_children, find_first


def _to_float(val: Any, default: float = 0.0) -> float:
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _get_footprint_ref(fp_node: list[Any]) -> str:
    # KiCad 8/9/10 uses (property "Reference" "J1" ...)
    for prop in find_children(fp_node, "property"):
        if len(prop) >= 3 and str(prop[1]) == "Reference":
            return str(prop[2])
    # Fallback for KiCad 6/7 (fp_text reference "J1" ...)
    for ft in find_children(fp_node, "fp_text"):
        if len(ft) >= 3 and str(ft[1]) == "reference":
            return str(ft[2])
    return ""


def _extract_edge_cuts_bbox(tree: list[Any]) -> tuple[float, float, float, float]:
    xs: list[float] = []
    ys: list[float] = []

    for tag in ("gr_rect", "gr_line", "gr_arc"):
        for item in find_children(tree, tag):
            layer_node = find_first(item, "layer")
            if not layer_node or str(layer_node[1]) != "Edge.Cuts":
                continue
            for pt_tag in ("start", "end", "mid"):
                pt = find_first(item, pt_tag)
                if pt and len(pt) >= 3:
                    xs.append(_to_float(pt[1]))
                    ys.append(_to_float(pt[2]))

    for poly in find_children(tree, "gr_poly"):
        layer_node = find_first(poly, "layer")
        if not layer_node or str(layer_node[1]) != "Edge.Cuts":
            continue
        pts_node = find_first(poly, "pts")
        if pts_node:
            for xy in find_children(pts_node, "xy"):
                if len(xy) >= 3:
                    xs.append(_to_float(xy[1]))
                    ys.append(_to_float(xy[2]))

    if not xs or not ys:
        # Fallback to track/pad extents if no Edge.Cuts present
        return (0.0, 0.0, 0.0, 0.0)
    return (min(xs), min(ys), max(xs), max(ys))


def analyze_board(pcb_path: Path) -> ParsedBoard:
    raw = pcb_path.read_text(encoding="utf-8", errors="ignore")
    tree = parse_sexpr(raw)

    # 1. Nets map (supports both KiCad 8/9 integer IDs and KiCad 10 string net names)
    nets: dict[int, str] = {}
    name_to_net_id: dict[str, int] = {}
    for net_node in find_children(tree, "net"):
        if len(net_node) >= 3:
            try:
                nid = int(net_node[1])
                nname = str(net_node[2])
                nets[nid] = nname
                name_to_net_id[nname] = nid
            except ValueError:
                pass

    def _resolve_net(nt_node: list[Any] | None, nn_node: list[Any] | None = None) -> tuple[int, str]:
        if nt_node and len(nt_node) >= 2:
            raw_val = str(nt_node[1])
            try:
                nid = int(raw_val)
                nname = str(nt_node[2]) if len(nt_node) >= 3 else (str(nn_node[1]) if nn_node and len(nn_node) >= 2 else nets.get(nid, ""))
                return nid, nname
            except ValueError:
                return name_to_net_id.get(raw_val, 0), raw_val
        if nn_node and len(nn_node) >= 2:
            nname = str(nn_node[1])
            return name_to_net_id.get(nname, 0), nname
        return 0, ""

    # 2. Edge.Cuts bounding box
    min_x, min_y, max_x, max_y = _extract_edge_cuts_bbox(tree)

    # 3. Footprints & Pads
    footprints = find_children(tree, "footprint")
    pads: list[PadInfo] = []
    drill_hist: dict[str, int] = {}

    for fp in footprints:
        lib_id = str(fp[1]) if len(fp) >= 2 else ""
        ref = _get_footprint_ref(fp)
        at_node = find_first(fp, "at")
        fp_x = _to_float(at_node[1]) if at_node and len(at_node) >= 3 else 0.0
        fp_y = _to_float(at_node[2]) if at_node and len(at_node) >= 3 else 0.0
        fp_angle_deg = _to_float(at_node[3]) if at_node and len(at_node) >= 4 else 0.0
        # KiCad PCB coordinates: +X right, +Y down; positive angle rotates CCW in KiCad screen space
        rad = math.radians(-fp_angle_deg)
        cos_a = math.cos(rad)
        sin_a = math.sin(rad)

        for pad in find_children(fp, "pad"):
            if len(pad) < 4:
                continue
            pad_num = str(pad[1])
            pad_type = str(pad[2])
            pad_shape = str(pad[3])

            p_at = find_first(pad, "at")
            lx = _to_float(p_at[1]) if p_at and len(p_at) >= 3 else 0.0
            ly = _to_float(p_at[2]) if p_at and len(p_at) >= 3 else 0.0
            abs_x = fp_x + (lx * cos_a - ly * sin_a)
            abs_y = fp_y + (lx * sin_a + ly * cos_a)

            p_size = find_first(pad, "size")
            sx = _to_float(p_size[1]) if p_size and len(p_size) >= 3 else 0.0
            sy = _to_float(p_size[2]) if p_size and len(p_size) >= 3 else 0.0

            p_drill = find_first(pad, "drill")
            drill_mm = 0.0
            if p_drill and len(p_drill) >= 2:
                # Handle both (drill 1.0) and (drill oval 1.0 1.5)
                if str(p_drill[1]) == "oval" and len(p_drill) >= 3:
                    drill_mm = _to_float(p_drill[2])
                else:
                    drill_mm = _to_float(p_drill[1])
            if drill_mm > 0:
                key = f"{drill_mm:.2f}mm"
                drill_hist[key] = drill_hist.get(key, 0) + 1

            p_net = find_first(pad, "net")
            net_name = str(p_net[2]) if p_net and len(p_net) >= 3 else ""

            pads.append(PadInfo(
                footprint_ref=ref,
                footprint_lib_id=lib_id,
                pad_number=pad_num,
                pad_type=pad_type,
                shape=pad_shape,
                abs_x_mm=round(abs_x, 4),
                abs_y_mm=round(abs_y, 4),
                size_x_mm=sx,
                size_y_mm=sy,
                drill_mm=drill_mm,
                net_name=net_name,
            ))

    # 4. Copper Tracks & Perimeter Bus Detection
    tracks: list[TrackInfo] = []
    edge_touches: dict[str, set[str]] = {}
    margin = 3.0

    for seg in find_children(tree, "segment"):
        st = find_first(seg, "start")
        en = find_first(seg, "end")
        wd = find_first(seg, "width")
        ly = find_first(seg, "layer")
        nt = find_first(seg, "net")
        if not (st and en and wd and ly):
            continue
        x1, y1 = _to_float(st[1]), _to_float(st[2])
        x2, y2 = _to_float(en[1]), _to_float(en[2])
        width = _to_float(wd[1])
        layer = str(ly[1])
        net_id, net_name = _resolve_net(nt)

        tracks.append(TrackInfo(
            start_x=x1, start_y=y1, end_x=x2, end_y=y2,
            width_mm=width, layer=layer, net_id=net_id, net_name=net_name,
        ))

        if max_x > min_x and net_name:
            touches = edge_touches.setdefault(net_name, set())
            if min(x1, x2) <= min_x + margin:
                touches.add("left")
            if max(x1, x2) >= max_x - margin:
                touches.add("right")
            if min(y1, y2) <= min_y + margin:
                touches.add("top")
            if max(y1, y2) >= max_y - margin:
                touches.add("bottom")

    perimeter_nets = sorted([name for name, sides in edge_touches.items() if len(sides) >= 2])

    # 5. Zones
    zones: list[ZoneInfo] = []
    for z in find_children(tree, "zone"):
        nt = find_first(z, "net")
        nn = find_first(z, "net_name")
        ly = find_first(z, "layer")
        cp = find_first(z, "connect_pads")
        clr = find_first(cp, "clearance") if cp else None
        connect_mode = "thermal"
        if cp and len(cp) >= 2 and str(cp[1]) == "yes":
            connect_mode = "full"
        z_nid, z_nname = _resolve_net(nt, nn)
        zones.append(ZoneInfo(
            net_id=z_nid,
            net_name=z_nname,
            layer=str(ly[1]) if ly and len(ly) >= 2 else "",
            clearance_mm=_to_float(clr[1]) if clr and len(clr) >= 2 else None,
            connect_mode=connect_mode,
        ))

    # Fallback bbox if Edge.Cuts absent
    if max_x <= min_x and pads:
        min_x = min(p.abs_x_mm for p in pads) - 2.0
        max_x = max(p.abs_x_mm for p in pads) + 2.0
        min_y = min(p.abs_y_mm for p in pads) - 2.0
        max_y = max(p.abs_y_mm for p in pads) + 2.0

    return ParsedBoard(
        file_name=pcb_path.name,
        min_x_mm=round(min_x, 4),
        min_y_mm=round(min_y, 4),
        max_x_mm=round(max_x, 4),
        max_y_mm=round(max_y, 4),
        width_mm=round(max_x - min_x, 4),
        height_mm=round(max_y - min_y, 4),
        nets=nets,
        footprint_count=len(footprints),
        pads=pads,
        tracks=tracks,
        zones=zones,
        perimeter_nets=perimeter_nets,
        drill_histogram=drill_hist,
    )
