"""The four guarantees, on procedural shapes, the sample GLBs and random blobs."""
from functools import lru_cache
from importlib import resources

import numpy as np
import pytest
from scipy import ndimage

from helpers import cells_from_ldr, check_all
from pic2brick.export import to_ldr
from pic2brick.hollow import hollow
from pic2brick.meshio import load_mesh
from pic2brick.palette import load_palette
from pic2brick.pipeline import Options, voxels_to_result
from pic2brick.shapes import SHAPES
from pic2brick.voxelize import EMPTY, FREE, VoxelModel, exposed_cells, voxelize

SAMPLES = ["duck", "robot", "mushroom", "avocado"]


@lru_cache
def vox(name, size):
    mesh = SHAPES[name]() if name in SHAPES else load_mesh(str(resources.files("pic2brick") / f"data/samples/{name}.glb"))
    return voxelize(mesh, size, load_palette())


CASES = [(n, s, h) for n in [*SHAPES, *SAMPLES] for s in (16, 32) for h in (False, True)] + \
        [("sphere", 64, True), ("robot", 64, False), ("avocado", 48, True)]


@pytest.mark.parametrize("name,size,hollowed", CASES)
def test_guarantees(name, size, hollowed):
    v = vox(name, size)
    res = voxels_to_result(v, Options(size=size, hollow=hollowed))
    expected = hollow(v)[0].filled if hollowed else v.filled
    check_all(res, expected)
    # The .ldr parses and describes exactly the same cells and colors.
    from_ldr = cells_from_ldr(to_ldr(res))
    from_json = {(x, y, b["z"]): b["color"] for b in res["bricks"]
                 for x in range(b["x"], b["x"] + b["w"]) for y in range(b["y"], b["y"] + b["d"])}
    assert from_ldr == from_json
    # Visible colors are right, apart from the cells reported as recolored.
    codes = np.array([c.code for c in load_palette().colors])
    wrong = sum(from_json[tuple(c)] != codes[v.color[tuple(c)]] for c in np.argwhere(v.color >= 0).tolist())
    assert wrong == res["stats"]["repair"]["recolored_cells"]
    assert wrong <= 0.03 * (v.color >= 0).sum() + 2


@pytest.mark.parametrize("seed", range(24))
def test_random_blobs_with_noisy_colors(seed):
    """Ugly input: ragged shapes, several islands, and random color patches."""
    rng = np.random.default_rng(seed)
    shape = tuple(rng.integers(6, 18, 3))
    f = ndimage.gaussian_filter(rng.random(shape), 1.2)
    filled = f > np.quantile(f, 0.6)
    filled = filled[:, :, np.flatnonzero(filled.any((0, 1)))[0]:]
    noise = ndimage.gaussian_filter(rng.random((4, *filled.shape)), (0, 1, 1, 1)).argmax(0)
    color = np.where(filled, np.where(exposed_cells(filled), noise, FREE), EMPTY).astype(np.int16)
    res = voxels_to_result(VoxelModel(filled, color, np.eye(4)))
    check_all(res, filled)


def test_same_input_same_output():
    v = vox("duck", 16)
    assert voxels_to_result(v) == voxels_to_result(v)


def test_layers_interlock():
    """In a solid block, few joints may run straight through two layers."""
    filled = np.ones((16, 16, 6), bool)
    color = np.where(exposed_cells(filled), 0, FREE).astype(np.int16)
    res = voxels_to_result(VoxelModel(filled, color, np.eye(4)))
    ids = np.zeros(filled.shape, int)
    for i, b in enumerate(res["bricks"]):
        ids[b["x"]:b["x"] + b["w"], b["y"]:b["y"] + b["d"], b["z"]] = i
    aligned = total = 0
    for ax in (0, 1):
        j = np.diff(ids, axis=ax) != 0
        aligned += (j[:, :, 1:] & j[:, :, :-1]).sum()
        total += j[:, :, 1:].sum()
    assert aligned / total < 0.15
    assert len(res["bricks"]) <= 1.35 * filled.sum() / 16
