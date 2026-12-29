"""bCNC-compatible Z-Probe Grid Generator, .probe File Persistence, and Bilinear Heightmap Warper."""
from __future__ import annotations
import math
import re
from pathlib import Path
from pydantic import BaseModel


class HeightMapGrid(BaseModel):
    x_coords: list[float]  # Ascending X values (len = nx)
    y_coords: list[float]  # Ascending Y values (len = ny)
    z_matrix: list[list[float]]  # shape [ny][nx]: z_matrix[iy][ix]


def generate_probe_grid_gcode(
    bbox: tuple[float, float, float, float],
    grid_nx: int = 5,
    grid_ny: int = 4,
    probe_feed: float = 25.0,
    z_safe: float = 2.0,
    z_min: float = -3.0,
) -> str:
    """Generate a snake-pattern G38.2 Z-probe grid across the board bounding box."""
    x_min, y_min, x_max, y_max = bbox
    nx = max(2, grid_nx)
    ny = max(2, grid_ny)
    dx = (x_max - x_min) / (nx - 1)
    dy = (y_max - y_min) / (ny - 1)

    lines = [
        "( bCNC-Style Autolevel Z-Probe Grid )\n",
        f"( Area: X=[{x_min:.2f}, {x_max:.2f}] Y=[{y_min:.2f}, {y_max:.2f}] | Grid: {nx}x{ny} = {nx*ny} points )\n\n",
        "G21 (Units = mm)\n",
        "G90 (Absolute mode)\n",
        f"G0 Z{z_safe:.3f}\n\n",
    ]
    for iy in range(ny):
        y = y_min + iy * dy
        xs_iter = range(nx) if iy % 2 == 0 else range(nx - 1, -1, -1)
        for ix in xs_iter:
            x = x_min + ix * dx
            lines.append(f"G0 X{x:.4f} Y{y:.4f}\n")
            lines.append(f"G38.2 Z{z_min:.3f} F{probe_feed:.1f}\n")
            lines.append(f"G0 Z{z_safe:.3f}\n")

    lines.extend(["G0 Z5.000\n", "G0 X0 Y0\n", "M2\n"])
    return "".join(lines)


def interpolate_z(grid: HeightMapGrid, x: float, y: float) -> float:
    """Bilinear interpolation of probed copper surface height Z(x, y)."""
    xs = grid.x_coords
    ys = grid.y_coords
    if not xs or not ys or not grid.z_matrix:
        return 0.0

    # Clamp to grid bounds
    cx = max(xs[0], min(xs[-1], x))
    cy = max(ys[0], min(ys[-1], y))

    ix = 0
    for i in range(len(xs) - 1):
        if xs[i] <= cx <= xs[i + 1]:
            ix = i
            break
    else:
        ix = max(0, len(xs) - 2)

    iy = 0
    for j in range(len(ys) - 1):
        if ys[j] <= cy <= ys[j + 1]:
            iy = j
            break
    else:
        iy = max(0, len(ys) - 2)

    x0, x1 = xs[ix], xs[min(ix + 1, len(xs) - 1)]
    y0, y1 = ys[iy], ys[min(iy + 1, len(ys) - 1)]
    tx = (cx - x0) / (x1 - x0) if abs(x1 - x0) > 1e-9 else 0.0
    ty = (cy - y0) / (y1 - y0) if abs(y1 - y0) > 1e-9 else 0.0

    z00 = grid.z_matrix[iy][ix]
    z10 = grid.z_matrix[iy][min(ix + 1, len(xs) - 1)]
    z01 = grid.z_matrix[min(iy + 1, len(ys) - 1)][ix]
    z11 = grid.z_matrix[min(iy + 1, len(ys) - 1)][min(ix + 1, len(xs) - 1)]

    z0 = z00 + (z10 - z00) * tx
    z1 = z01 + (z11 - z01) * tx
    return z0 + (z1 - z0) * ty


def apply_bilinear_heightmap(gcode: str, grid: HeightMapGrid, max_segment_mm: float = 2.0) -> str:
    """Subdivide long G1 cutting moves and offset Z by bilinear surface height Z(x,y)."""
    cur_x = 0.0
    cur_y = 0.0
    cur_z = 5.0
    cur_f: str | None = None
    out: list[str] = []

    for raw in gcode.splitlines(keepends=True):
        code, sep, cmt = raw.partition("(")
        s = code.strip()
        if not s:
            out.append(raw)
            continue

        mx = re.search(r"X([-\d.]+)", s)
        my = re.search(r"Y([-\d.]+)", s)
        mz = re.search(r"Z([-\d.]+)", s)
        mf = re.search(r"F([-\d.]+)", s)
        if mf:
            cur_f = mf.group(1)

        nxt_x = float(mx.group(1)) if mx else cur_x
        nxt_y = float(my.group(1)) if my else cur_y
        nxt_z = float(mz.group(1)) if mz else cur_z

        is_g1 = bool(re.match(r"^G0*1\b", s))
        if is_g1 and (nxt_z <= 0.0 or cur_z <= 0.0):
            dist_xy = math.hypot(nxt_x - cur_x, nxt_y - cur_y)
            steps = max(1, int(math.ceil(dist_xy / max(0.2, max_segment_mm))))
            for k in range(1, steps + 1):
                t = k / steps
                px = cur_x + (nxt_x - cur_x) * t
                py = cur_y + (nxt_y - cur_y) * t
                pz = cur_z + (nxt_z - cur_z) * t
                adj_z = pz + interpolate_z(grid, px, py)
                f_part = f" F{cur_f}" if (k == 1 and mf) else ""
                out.append(f"G1 X{px:.4f} Y{py:.4f} Z{adj_z:.4f}{f_part}\n")
        else:
            out.append(raw)

        cur_x, cur_y, cur_z = nxt_x, nxt_y, nxt_z

    return "".join(out)


def save_bcnc_probe_file(grid: HeightMapGrid, path: Path) -> None:
    """Save heightmap in bCNC-compatible .probe text format."""
    path.parent.mkdir(parents=True, exist_ok=True)
    nx = len(grid.x_coords)
    ny = len(grid.y_coords)
    lines = [
        f"{grid.x_coords[0]:.4f} {grid.x_coords[-1]:.4f} {nx}\n",
        f"{grid.y_coords[0]:.4f} {grid.y_coords[-1]:.4f} {ny}\n",
        "0.0000 0.0000 0.0000\n\n",
    ]
    for iy, y in enumerate(grid.y_coords):
        for ix, x in enumerate(grid.x_coords):
            lines.append(f"{x:.4f} {y:.4f} {grid.z_matrix[iy][ix]:.4f}\n")
        lines.append("\n")
    path.write_text("".join(lines), encoding="utf-8")


def load_bcnc_probe_file(path: Path) -> HeightMapGrid:
    """Load a bCNC-compatible .probe text file into a HeightMapGrid."""
    non_empty = [l.strip() for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]
    nx = int(non_empty[0].split()[2])
    ny = int(non_empty[1].split()[2])
    pts = [tuple(map(float, line.split()[:3])) for line in non_empty[3:]]

    x_coords = sorted({round(p[0], 4) for p in pts})
    y_coords = sorted({round(p[1], 4) for p in pts})
    z_map = {(round(p[0], 4), round(p[1], 4)): p[2] for p in pts}
    z_matrix = [[z_map.get((x, y), 0.0) for x in x_coords] for y in y_coords]
    return HeightMapGrid(x_coords=x_coords[:nx], y_coords=y_coords[:ny], z_matrix=z_matrix[:ny])
