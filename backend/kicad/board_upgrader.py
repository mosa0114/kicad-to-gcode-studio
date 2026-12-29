"""Non-destructive AST-based KiCad PCB CNC upgrader (pads, tracks, zones)."""
from __future__ import annotations
import re
import shutil
from pathlib import Path
from typing import Any
from backend.models.job import UpgradeRules
from .sexpr_parser import parse_sexpr, dump_sexpr, find_children, find_first, QuotedStr
from .board_analyzer import _get_footprint_ref, _to_float


def _fmt_mm(val: float) -> str:
    return f"{val:.4f}".rstrip("0").rstrip(".")


def upgrade_pcb_for_cnc(src_pcb: Path, dst_pcb: Path, rules: UpgradeRules) -> dict[str, int]:
    """Upgrade a copy of a KiCad .kicad_pcb for DIY CNC isolation milling without touching src_pcb."""
    dst_pcb.parent.mkdir(parents=True, exist_ok=True)
    if not rules.enabled:
        shutil.copy2(src_pcb, dst_pcb)
        return {"pads_upgraded": 0, "tracks_upgraded": 0, "zones_upgraded": 0}

    tree = parse_sexpr(src_pcb.read_text(encoding="utf-8", errors="ignore"))
    pads_upgraded = 0
    tracks_upgraded = 0
    zones_upgraded = 0

    # 1. Upgrade Through-Hole Pads via rules
    compiled_rules = [(re.compile(r.match_pattern, re.IGNORECASE), r) for r in rules.pad_rules]
    for fp in find_children(tree, "footprint"):
        lib_id = str(fp[1]) if len(fp) >= 2 else ""
        ref = _get_footprint_ref(fp)
        matched_rule = None
        for pattern, rule in compiled_rules:
            if pattern.search(lib_id) or pattern.search(ref):
                matched_rule = rule
                break
        if not matched_rule:
            continue

        for pad in find_children(fp, "pad"):
            if len(pad) < 4 or str(pad[2]) != "thru_hole":
                continue
            size_node = find_first(pad, "size")
            if size_node and len(size_node) >= 3:
                size_node[1] = _fmt_mm(matched_rule.pad_w_mm)
                size_node[2] = _fmt_mm(matched_rule.pad_h_mm)
            drill_node = find_first(pad, "drill")
            if drill_node and len(drill_node) >= 2:
                if str(drill_node[1]) == "oval" and len(drill_node) >= 4:
                    drill_node[2] = _fmt_mm(matched_rule.drill_mm)
                    drill_node[3] = _fmt_mm(matched_rule.drill_mm)
                else:
                    drill_node[1] = _fmt_mm(matched_rule.drill_mm)
            pads_upgraded += 1

    # 2. Upscale thin copper tracks if min_track_width_mm configured
    if rules.min_track_width_mm is not None and rules.min_track_width_mm > 0:
        for seg in find_children(tree, "segment"):
            w_node = find_first(seg, "width")
            if w_node and len(w_node) >= 2:
                cur_w = _to_float(w_node[1])
                if cur_w < rules.min_track_width_mm:
                    w_node[1] = _fmt_mm(rules.min_track_width_mm)
                    tracks_upgraded += 1

    # 3. Upgrade Copper Zones (Full connect or thick thermal bridges + clearance)
    for zone in find_children(tree, "zone"):
        cp = find_first(zone, "connect_pads")
        if cp is None:
            cp = ["connect_pads", ["clearance", _fmt_mm(rules.zone_clearance_mm)]]
            zone.append(cp)

        # Remove old clearance subnode and set new one
        clr = find_first(cp, "clearance")
        if clr is not None and len(clr) >= 2:
            clr[1] = _fmt_mm(rules.zone_clearance_mm)
        else:
            cp.append(["clearance", _fmt_mm(rules.zone_clearance_mm)])

        if rules.zone_connection == "full":
            if len(cp) < 2 or str(cp[1]) != "yes":
                # Strip existing string mode token if present
                if len(cp) >= 2 and isinstance(cp[1], str) and not isinstance(cp[1], list):
                    cp[1] = "yes"
                else:
                    cp.insert(1, "yes")
        elif rules.zone_connection == "thermal":
            if len(cp) >= 2 and str(cp[1]) in ("yes", "no"):
                cp.pop(1)
            fill_node = find_first(zone, "fill")
            if fill_node:
                tg = find_first(fill_node, "thermal_gap")
                tb = find_first(fill_node, "thermal_bridge_width")
                if tg and len(tg) >= 2:
                    tg[1] = _fmt_mm(rules.thermal_gap_mm)
                if tb and len(tb) >= 2:
                    tb[1] = _fmt_mm(rules.thermal_bridge_width_mm)

        # Remove stale filled_polygon cache so kicad-cli --check-zones refills cleanly
        zone[:] = [c for c in zone if not (isinstance(c, list) and c and c[0] == "filled_polygon")]
        zones_upgraded += 1

    dst_pcb.write_text(dump_sexpr(tree) + "\n", encoding="utf-8")
    return {
        "pads_upgraded": pads_upgraded,
        "tracks_upgraded": tracks_upgraded,
        "zones_upgraded": zones_upgraded,
    }
