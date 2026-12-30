"""Mesh in, finished brick model out. No web server, no AI."""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from typing import Callable

import numpy as np
from scipy.spatial import ConvexHull, QhullError

from . import __version__
from .connectivity import components
from .errors import PipelineError
from .export import dimensions_cm, parts_list
from .hollow import hollow
from .layout import build
from .meshio import ColoredMesh
from .palette import INTERIOR_CODE, all_solid, load_palette
from .parts import part_for
from .repair import repair
from .voxelize import FREE, VoxelModel, voxelize

Progress = Callable[[str, float], None]


@dataclass(frozen=True)
class Options:
    size: int = 32          # longest side in studs
    hollow: bool = False
    shell: int = 2          # shell thickness in cells
    up: str = "auto"
    yaw: float = 0.0
    palette: str = "common"
    seed: int = 0


def count(n: int, noun: str) -> str:
    return f"{n} {noun}" + ("" if n == 1 else "s")


def stands_up(filled: np.ndarray) -> bool:
    """Is the center of mass above the footprint of the lowest layer? Assumes equal density."""
    c = np.argwhere(filled)
    com = c[:, :2].mean(0) + 0.5
    base = np.argwhere(filled[:, :, 0])
    corners = np.unique(np.concatenate([base + o for o in ((0, 0), (0, 1), (1, 0), (1, 1))]), axis=0)
    try:
        hull = ConvexHull(corners)
    except QhullError:
        return False
    return bool((hull.equations[:, :2] @ com + hull.equations[:, 2] <= 1e-9).all())


def voxels_to_result(vox: VoxelModel, opt: Options = Options(), progress: Progress = lambda s, f: None) -> dict:
    """Stage 3. Deterministic for a given input and options."""
    if not vox.filled[:, :, 0].any():
        raise PipelineError("The model does not touch the ground.")
    warnings = list(vox.warnings)
    pillars = 0
    solid = vox.filled
    if opt.hollow:
        vox, pillars = hollow(vox, opt.shell)
        if vox.filled.sum() == solid.sum():
            warnings.append("The model is too thin to hollow at this shell thickness, so it stayed solid.")
    lay = build(vox.color.copy(), seed=opt.seed, progress=lambda f: progress("Placing bricks", f))
    progress("Checking and repairing connections", 0.0)
    report, support = repair(lay, lambda f: progress("Checking and repairing connections", f))

    palette, solid_colors = load_palette(opt.palette), all_solid()
    ids = lay.ids
    order = sorted(lay.bricks.items(), key=lambda kv: (kv[1].z, kv[1].y, kv[1].x))
    bricks, hanging = [], 0
    for i, b in order:
        hanging += b.z > 0 and not (ids[b.x:b.x + b.w, b.y:b.y + b.d, b.z - 1] >= 0).any()
        held = bool(support[b.x:b.x + b.w, b.y:b.y + b.d, b.z].any())
        code = INTERIOR_CODE if b.color == FREE else palette.colors[b.color].code
        bricks.append({"x": b.x, "y": b.y, "z": b.z, "w": b.w, "d": b.d, "part": part_for(b.w, b.d).ldraw,
                       "color": code, "interior": b.color == FREE and not held, "support": held})
    if hanging:
        warnings.append(f"{count(hanging, 'brick')} with nothing underneath. Clip these to the layer above before placing that layer.")
    stable = stands_up(ids >= 0)
    if not stable:
        warnings.append("The model may tip over: its center of mass is not above its base. Consider a baseplate or stand.")
    if report.recolored_cells:
        warnings.append(f"{count(report.recolored_cells, 'visible cell')} got a neighboring color so that a brick could lock parts together.")
    if report.support_bricks:
        warnings.append(f"{count(report.support_bricks, 'brick')} added outside the original shape, to hold loose parts up.")
    warnings += report.unresolved
    used = sorted({b["color"] for b in bricks})
    n_comp = components(ids)[1]
    result = {
        "version": __version__,
        "options": {k: getattr(opt, k) for k in Options.__dataclass_fields__},
        "shape": list(ids.shape),
        "mesh_to_grid": vox.mesh_to_grid.tolist(),
        "colors": [{"code": c, "name": solid_colors[c].name, "hex": solid_colors[c].hex} for c in used],
        "bricks": bricks,
        "support_cells": np.argwhere(support).tolist(),
        "warnings": warnings,
    }
    result["stats"] = {
        "pieces": len(bricks),
        "layers": ids.shape[2],
        "dimensions_cm": dimensions_cm(ids.shape),
        "cells": int((ids >= 0).sum()),
        "parts": parts_list(result),
        "by_part": dict(Counter(b["part"] for b in bricks).most_common()),
        "by_color": {str(k): v for k, v in Counter(b["color"] for b in bricks).most_common()},
        "single_connected": n_comp == 1,
        "components": n_comp,
        "stable": stable,
        "pillars": pillars,
        "hanging_bricks": hanging,
        "repair": {k: v for k, v in vars(report).items() if k != "unresolved"},
    }
    return result


def run(mesh: ColoredMesh, opt: Options = Options(), progress: Progress = lambda s, f: None) -> dict:
    progress("Turning the mesh into cells", 0.0)
    vox = voxelize(mesh, opt.size, load_palette(opt.palette), opt.up, opt.yaw)
    return voxels_to_result(vox, opt, progress)
