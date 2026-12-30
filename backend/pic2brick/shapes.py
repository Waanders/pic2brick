"""Procedural test shapes. All are built z-up."""
from __future__ import annotations

import numpy as np
import trimesh

from .meshio import ColoredMesh, from_trimesh


def _paint(m: trimesh.Trimesh, rgb) -> trimesh.Trimesh:
    m.visual = trimesh.visual.ColorVisuals(m, vertex_colors=np.tile([*rgb, 255], (len(m.vertices), 1)).astype(np.uint8))
    return m


def sphere() -> ColoredMesh:
    m = trimesh.creation.icosphere(subdivisions=4)
    rgb = np.where(m.vertices[:, 2:] > 0, [[180, 0, 0]], [[244, 244, 244]])
    m.visual = trimesh.visual.ColorVisuals(m, vertex_colors=np.c_[rgb, np.full(len(rgb), 255)].astype(np.uint8))
    return from_trimesh(m)


def torus() -> ColoredMesh:
    """Lying flat."""
    return from_trimesh(_paint(trimesh.creation.torus(3, 1, major_sections=96, minor_sections=48), (250, 200, 10)))


def torus_upright() -> ColoredMesh:
    m = trimesh.creation.torus(3, 1, major_sections=96, minor_sections=48)
    m.apply_transform(trimesh.transformations.rotation_matrix(np.pi / 2, [1, 0, 0]))
    return from_trimesh(_paint(m, (30, 90, 168)))


def tee() -> ColoredMesh:
    """A T with arms that overhang by five times the stem width on either side."""
    stem = _paint(trimesh.creation.box([1, 1, 6], trimesh.transformations.translation_matrix([0, 0, 3])), (100, 100, 100))
    arm = _paint(trimesh.creation.box([11, 1, 1.5], trimesh.transformations.translation_matrix([0, 0, 6.75])), (0, 133, 43))
    return from_trimesh(trimesh.Scene([stem, arm]))


SHAPES = {"sphere": sphere, "torus": torus, "torus-upright": torus_upright, "tee": tee}
