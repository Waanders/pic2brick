from importlib import resources

import numpy as np
import pytest
import trimesh
from scipy import ndimage

from pic2brick.errors import PipelineError
from pic2brick.hollow import hollow
from pic2brick.meshio import from_trimesh, load_mesh
from pic2brick.palette import all_solid, load_palette
from pic2brick.shapes import sphere, tee, torus
from pic2brick.voxelize import EMPTY, exposed_cells, voxelize

PAL = load_palette()


def names(v):
    return {PAL.colors[i].name for i in np.unique(v.color[v.color >= 0])}


def test_palette_comes_from_ldconfig():
    solid = all_solid()
    assert solid[4].name == "Red" and solid[4].hex == "#B40000"
    assert solid[71].name == "Light Bluish Grey"
    assert all(c in solid for c in (0, 15, 19, 70, 72))
    for c in PAL.colors:  # each palette color is nearest to itself
        assert PAL.colors[PAL.nearest(PAL.lab[PAL.colors.index(c)])[0]] is c


def test_sphere_is_solid_with_the_right_volume_and_proportions():
    v = voxelize(sphere(), 32, PAL)
    mm3 = v.filled.sum() * 8 * 8 * 9.6
    assert mm3 == pytest.approx(4 / 3 * np.pi * 128 ** 3, rel=0.02)
    assert not ndimage.binary_fill_holes(v.filled)[~v.filled].any()
    assert v.filled.shape[0] == 32 and v.filled.shape[2] in (26, 27)
    assert names(v) == {"Red", "White"}
    top, bottom = v.color[..., -1], v.color[..., 0]
    assert {PAL.colors[i].name for i in top[top >= 0]} == {"Red"}
    assert {PAL.colors[i].name for i in bottom[bottom >= 0]} == {"White"}


def test_torus_keeps_its_hole():
    v = voxelize(torus(), 32, PAL)
    assert not v.filled[16, 16].any()


def test_longest_side_counts_when_it_is_the_height():
    m = trimesh.creation.box([1, 1, 4])
    v = voxelize(from_trimesh(m), 24, PAL)
    assert v.filled.shape == (6, 6, 20)  # 24 studs = 192 mm = 20 bricks


def test_glb_is_y_up_and_colors_survive(tmp_path):
    base = trimesh.creation.box([4, 1, 4])
    base.visual.vertex_colors = [0, 0, 255, 255]
    pole = trimesh.creation.box([1, 5, 1], trimesh.transformations.translation_matrix([0, 3, 0]))
    pole.visual.vertex_colors = [255, 0, 0, 255]
    trimesh.Scene([base, pole]).export(tmp_path / "m.glb")
    v = voxelize(load_mesh(tmp_path / "m.glb"), 24, PAL)
    areas = v.filled.sum((0, 1))
    assert areas[0] > 4 * areas[-1]
    assert (v.color[..., -1][v.color[..., -1] >= 0] == PAL.nearest(srgb(255, 0, 0))[0]).all()


def srgb(*c):
    from pic2brick.palette import srgb_to_lab
    return srgb_to_lab(np.array([c]))


def test_texture_lookup_is_not_flipped(tmp_path):
    """Top half of the image red, bottom half blue. In glTF, v = 0 is the top row."""
    from PIL import Image
    img = np.zeros((8, 8, 3), np.uint8)
    img[:4] = (255, 0, 0)
    img[4:] = (0, 0, 255)
    m = trimesh.creation.box([1, 1, 1])
    uv = np.c_[np.full(8, 0.5), np.where(m.vertices[:, 1] > 0, 0.999, 0.001)]  # trimesh: v up
    m.visual = trimesh.visual.TextureVisuals(uv=uv, material=trimesh.visual.material.PBRMaterial(
        baseColorTexture=Image.fromarray(img)))
    m.export(tmp_path / "t.glb")
    v = voxelize(load_mesh(tmp_path / "t.glb"), 12, PAL)
    top = v.color[..., -1]
    bottom = v.color[..., 0]
    assert (top[top >= 0] == PAL.nearest(srgb(255, 0, 0))[0]).all()
    assert (bottom[bottom >= 0] == PAL.nearest(srgb(0, 0, 255))[0]).all()


@pytest.mark.parametrize("damage", ["holes", "flipped", "overlapping"])
def test_imperfect_meshes_stay_solid(damage):
    m = trimesh.creation.icosphere(subdivisions=4)
    good = voxelize(from_trimesh(m.copy()), 24, PAL).filled.sum()
    if damage == "holes":
        keep = np.ones(len(m.faces), bool)
        keep[np.random.default_rng(0).choice(len(m.faces), 60, replace=False)] = False
        m.update_faces(keep)
    elif damage == "flipped":
        f = m.faces.copy()
        f[::3] = f[::3, ::-1]
        m = trimesh.Trimesh(m.vertices, f, process=False)
    else:
        m = trimesh.util.concatenate([m, trimesh.creation.icosphere(subdivisions=3, radius=0.6)])
    assert voxelize(from_trimesh(m), 24, PAL).filled.sum() == pytest.approx(good, rel=0.03)


def test_thin_pole_is_kept_and_attached():
    body = trimesh.creation.box([10, 10, 4])
    pole = trimesh.creation.cylinder(0.12, segment=[[1.1, 1.3, 1.9], [1.1, 1.3, 10]])
    v = voxelize(from_trimesh(trimesh.util.concatenate([body, pole])), 20, PAL)
    assert v.filled[..., -2].sum() in (1, 2)
    assert ndimage.label(v.filled)[1] == 1


@pytest.mark.parametrize("size", range(16, 65, 4))
def test_robot_keeps_its_antenna_at_every_size(size):
    """The ball on top is thick enough to fill cells, the rod below it is not."""
    v = voxelize(load_mesh(str(resources.files("pic2brick") / "data/samples/robot.glb")), size, PAL)
    assert v.filled.shape[2] >= size * 8 / 9.6 - 1
    assert ndimage.label(v.filled)[1] == 1 and not v.warnings


def test_transform_maps_mesh_to_grid():
    mesh = tee()
    v = voxelize(mesh, 32, PAL)
    lo, hi = mesh.transformed(v.mesh_to_grid).bounds
    assert (np.abs(lo) <= 0.75).all() and (np.abs(hi - v.filled.shape) <= 0.75).all()


def test_only_visible_cells_carry_a_color():
    v = voxelize(sphere(), 24, PAL)
    assert ((v.color >= 0) == exposed_cells(v.filled)).all()
    assert ((v.color == EMPTY) == ~v.filled).all()


@pytest.mark.parametrize("shell", [1, 2, 3])
def test_hollow_keeps_the_outside_and_limits_ceiling_span(shell):
    v = voxelize(from_trimesh(trimesh.creation.box([4, 4, 2])), 32, PAL)
    h, pillars = hollow(v, shell)
    assert h.filled.sum() < 0.75 * v.filled.sum() and pillars > 0
    assert h.filled[exposed_cells(v.filled)].all()
    void = v.filled & ~h.filled
    for z in range(void.shape[2] - 1):
        d = ndimage.distance_transform_cdt(np.pad(void[..., z], 1), "chessboard")[1:-1, 1:-1]
        assert d[void[..., z] & ~void[..., z + 1]].max(initial=0) <= 4


def test_bad_input_gives_readable_errors(tmp_path):
    (tmp_path / "x.glb").write_bytes(b"not a glb")
    with pytest.raises(PipelineError, match="damaged"):
        load_mesh(tmp_path / "x.glb")
    with pytest.raises(PipelineError, match="Unsupported"):
        load_mesh(tmp_path / "x.txt")
    with pytest.raises(PipelineError, match="between"):
        voxelize(sphere(), 500, PAL)
