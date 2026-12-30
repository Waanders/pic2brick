import numpy as np
import pytest

from helpers import check_all
from pic2brick.connectivity import weak_joints
from pic2brick.export import parse_ldr, to_csv
from pic2brick.pipeline import voxels_to_result
from pic2brick.voxelize import EMPTY, FREE, VoxelModel, exposed_cells


def model(filled, color=0):
    c = np.where(filled, np.where(exposed_cells(filled), color, FREE), EMPTY).astype(np.int16)
    return VoxelModel(filled, c, np.eye(4))


def test_floating_island_gets_supports():
    f = np.zeros((12, 12, 10), bool)
    f[:8, :8, :3] = True
    f[2:6, 2:6, 7:9] = True
    res = voxels_to_result(model(f))
    check_all(res, f)
    assert res["stats"]["repair"]["support_bricks"] >= 4
    assert any("hold loose parts" in w for w in res["warnings"])


def test_separate_towers_on_the_ground_are_joined():
    """Both rest on the ground, but that alone does not make one model."""
    f = np.zeros((20, 6, 5), bool)
    f[:4] = True
    f[16:] = True
    res = voxels_to_result(model(f))
    check_all(res, f)


def test_color_border_is_bridged():
    """Two one-stud-thick walls, different colors, side by side: no legal brick spans them."""
    f = np.ones((8, 1, 6), bool)
    color = np.zeros(f.shape, int)
    color[4:] = 1
    res = voxels_to_result(model(f, color))
    check_all(res, f)
    assert 1 <= res["stats"]["repair"]["recolored_cells"] <= 4


def test_flat_single_layer_cannot_hold_together_without_supports():
    f = np.ones((20, 20, 1), bool)
    res = voxels_to_result(model(f))
    # A single layer has no studs in contact and no room above: this must be reported, not hidden.
    assert not res["stats"]["single_connected"]
    assert any("not attached" in w for w in res["warnings"])


def test_weak_joint_is_found():
    ids = np.full((10, 4, 4), -1, np.int32)
    ids[0:4, 0:2, 0] = 0
    ids[3:7, 1:3, 1] = 1      # 1 stud on brick 0
    ids[3:7, 1:3, 2] = 2
    w = weak_joints(ids)
    assert [(j.studs, j.cells, set(j.side)) for j in w] == [(1, 16, {1, 2})]


def test_tippy_model_is_flagged():
    f = np.zeros((16, 2, 4), bool)
    f[:2, :, :] = True
    f[:, :, 2:] = True
    res = voxels_to_result(model(f))
    assert not res["stats"]["stable"] and any("tip over" in w for w in res["warnings"])


def test_csv_adds_up():
    f = np.ones((8, 8, 4), bool)
    res = voxels_to_result(model(f))
    rows = to_csv(res).splitlines()
    assert sum(int(r.split(",")[5]) for r in rows[1:]) == res["stats"]["pieces"]


def test_ldr_parser_rejects_garbage():
    with pytest.raises(ValueError):
        parse_ldr("1 4 0 0 0 1 0 0\n")
