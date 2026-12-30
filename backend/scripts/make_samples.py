"""Rebuild the bundled sample GLBs.

python scripts/make_samples.py [path/to/Avocado.glb]

duck, robot and mushroom are generated here. The avocado is the CC0 model from
KhronosGroup/glTF-Sample-Assets, with only its base color texture, at 512 px.
"""
import sys
from pathlib import Path

import numpy as np
import trimesh
from trimesh.transformations import rotation_matrix, scale_and_translate

from pic2brick.meshio import srgb_to_linear

OUT = Path(__file__).resolve().parents[1] / "pic2brick/data/samples"
TO_Y_UP = rotation_matrix(-np.pi / 2, [1, 0, 0])


def paint(m, rgb):
    # glTF vertex colors are linear
    c = np.round(srgb_to_linear(np.array(rgb) / 255.0) * 255).astype(np.uint8)
    m.visual = trimesh.visual.ColorVisuals(m, vertex_colors=np.tile([*c, 255], (len(m.vertices), 1)).astype(np.uint8))
    return m


def ball(center, radii, rgb):
    m = trimesh.creation.icosphere(subdivisions=4)
    m.apply_transform(scale_and_translate(radii, center))
    return paint(m, rgb)


def box(center, size, rgb):
    return paint(trimesh.creation.box(size, trimesh.transformations.translation_matrix(center)), rgb)


def rod(a, b, r, rgb):
    return paint(trimesh.creation.cylinder(r, segment=[a, b], sections=32), rgb)


def duck():
    y, o, k = (245, 200, 20), (225, 120, 30), (20, 25, 30)
    return [ball([0, 0, 2.6], [4, 2.8, 2.6], y), ball([-3.6, 0, 3.8], [1.4, 1.2, 1.2], y),
            ball([2.4, 0, 6.3], [2.1, 2, 2], y), ball([4.5, 0, 6.0], [1.2, 1.1, .5], o),
            ball([3.5, 1.35, 6.9], [.5, .5, .55], k), ball([3.5, -1.35, 6.9], [.5, .5, .55], k)]


def robot():
    g, b, r, w = (150, 150, 150), (30, 90, 168), (180, 0, 0), (244, 244, 244)
    return [box([0, -1.4, 1.5], [1.6, 1.4, 3], g), box([0, 1.4, 1.5], [1.6, 1.4, 3], g),
            box([.3, -1.4, .3], [2.4, 1.6, .6], b), box([.3, 1.4, .3], [2.4, 1.6, .6], b),
            box([0, 0, 5], [2.6, 4.6, 4], b), box([1.1, 0, 5.4], [.7, 2, 1.2], w),
            box([0, 3, 5], [1.2, 1.4, 3.4], g), box([0, -3, 5], [1.2, 1.4, 3.4], g),
            box([0, 0, 8.4], [2.6, 3, 2.8], g), box([1.2, .7, 8.7], [.5, .8, .8], r), box([1.2, -.7, 8.7], [.5, .8, .8], r),
            rod([0, 0, 9.5], [0, 0, 11.4], .16, w), ball([0, 0, 11.5], [.45] * 3, r)]


def mushroom():
    parts = [rod([0, 0, 0], [0, 0, 4], 1.2, (244, 235, 215)), ball([0, 0, .5], [1.7, 1.7, .7], (90, 170, 65))]
    cap = trimesh.creation.icosphere(subdivisions=5, radius=1)
    cap = trimesh.intersections.slice_mesh_plane(cap, [0, 0, 1], [0, 0, 0], cap=True, engine="earcut")
    cap.apply_transform(scale_and_translate([4, 4, 3.4], [0, 0, 3.4]))
    parts.append(paint(cap, (180, 0, 0)))
    for a, t in [(0, .35), (1.3, .75), (2.5, .5), (3.7, .8), (4.9, .5), (5.6, .9), (.6, .95)]:
        p = [4 * np.sin(t) * np.cos(a), 4 * np.sin(t) * np.sin(a), 3.4 + 3.4 * np.cos(t)]
        parts.append(ball(p, [.65, .65, .5], (244, 244, 244)))
    return parts


OUT.mkdir(parents=True, exist_ok=True)
for name, fn in {"duck": duck, "robot": robot, "mushroom": mushroom}.items():
    m = trimesh.util.concatenate(fn())
    m.apply_transform(TO_Y_UP)
    trimesh.Scene(m).export(OUT / f"{name}.glb")
if len(sys.argv) > 1:
    g = trimesh.load(sys.argv[1], process=False).to_geometry()
    img = g.visual.material.baseColorTexture.convert("RGB").resize((512, 512))
    g.visual = trimesh.visual.TextureVisuals(uv=g.visual.uv, material=trimesh.visual.material.PBRMaterial(
        baseColorTexture=img, metallicFactor=0.0, roughnessFactor=0.8))
    trimesh.Scene(g).export(OUT / "avocado.glb")
for f in sorted(OUT.glob("*.glb")):
    print(f.name, f.stat().st_size)
