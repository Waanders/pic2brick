"""Stage 2: mesh to solid, colored voxels. Grid arrays are indexed [x, y, z], z up.

Occupancy is computed on a grid SUB times finer in each axis. A fine point is
inside when signed ray crossings along at least two of three axes agree. Rays
that do not close (holes in the mesh) abstain. Regions fully enclosed by surface
are filled as well, so the result is solid. A cell is filled when half of it is
inside, and thin features that this would erase are put back.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import heapq

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from .errors import PipelineError
from .meshio import ColoredMesh
from .palette import Palette, srgb_to_lab
from .units import BRICK_MM, STUD_MM

SUB = 4
EMPTY, FREE = -1, -2  # special values in a color-requirement grid
SIX = ndimage.generate_binary_structure(3, 1)
FULL = ndimage.generate_binary_structure(3, 3)
UPS = {  # rotation that brings the named axis to +Z
    "z": np.eye(3),
    "-z": np.array([[1, 0, 0], [0, -1, 0], [0, 0, -1.0]]),
    "y": np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0.0]]),
    "-y": np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0.0]]),
    "x": np.array([[0, 0, -1], [0, 1, 0], [1, 0, 0.0]]),
    "-x": np.array([[0, 0, 1], [0, 1, 0], [-1, 0, 0.0]]),
}


@dataclass
class VoxelModel:
    filled: np.ndarray            # bool [x, y, z]
    color: np.ndarray             # palette index, EMPTY, or FREE for hidden cells
    mesh_to_grid: np.ndarray      # 4x4, input mesh coordinates to grid cells
    warnings: list[str] = field(default_factory=list)


def _segments(counts: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """For counts [2, 3] return owners [0,0,1,1,1] and offsets [0,1,0,1,2]."""
    owner = np.repeat(np.arange(len(counts)), counts)
    start = np.concatenate([[0], np.cumsum(counts)[:-1]])
    return owner, np.arange(len(owner)) - start[owner]


def _axis_vote(tri: np.ndarray, shape: tuple[int, int, int], axis: int) -> np.ndarray:
    """+1 inside, -1 outside, 0 unknown, for every fine cell center, using rays along axis."""
    u, v = [a for a in range(3) if a != axis]
    nu, nv, nw = shape[u], shape[v], shape[axis]
    signed = np.zeros((nu, nv, nw + 1), np.int16)
    count = np.zeros((nu, nv, nw + 1), np.int16)
    # Irrational nudge so rays do not run exactly through vertices and edges.
    P = tri[:, :, [u, v]] + np.array([1.234567e-4 * np.sqrt(2), 1.234567e-4 * np.sqrt(3)])
    W = tri[:, :, axis]
    lo = np.ceil(P.min(1) - 0.5).astype(np.int64).clip(0, [nu, nv])
    hi = (np.floor(P.max(1) - 0.5).astype(np.int64) + 1).clip(0, [nu, nv])
    size = (hi - lo).clip(0)
    n = size[:, 0] * size[:, 1]
    keep = np.flatnonzero(n)
    if len(keep):
        budget = np.cumsum(n[keep]) // 4_000_000
        for chunk in np.split(keep, np.flatnonzero(np.diff(budget)) + 1):
            own, off = _segments(n[chunk])
            t = chunk[own]
            cu = lo[t, 0] + off // size[t, 1]
            cv = lo[t, 1] + off % size[t, 1]
            q = np.stack([cu, cv], 1) + 0.5
            a, b, c = P[t, 0], P[t, 1], P[t, 2]
            cross = lambda p, r: p[:, 0] * r[:, 1] - p[:, 1] * r[:, 0]
            area = cross(b - a, c - a)
            wa, wb, wc = cross(b - q, c - q), cross(c - q, a - q), cross(a - q, b - q)
            hit = (area != 0) & (((wa > 0) & (wb > 0) & (wc > 0)) | ((wa < 0) & (wb < 0) & (wc < 0)))
            t, cu, cv = t[hit], cu[hit], cv[hit]
            w = (wa[hit] * W[t, 0] + wb[hit] * W[t, 1] + wc[hit] * W[t, 2]) / area[hit]
            k = np.ceil(w - 0.5).astype(np.int64).clip(0, nw)
            np.add.at(signed, (cu, cv, k), np.sign(area[hit]).astype(np.int16))
            np.add.at(count, (cu, cv, k), 1)
    closed = signed.sum(2) == 0
    even = count.sum(2) % 2 == 0
    by_sign = np.cumsum(signed, 2)[..., :nw] != 0
    by_parity = np.cumsum(count, 2)[..., :nw] % 2 == 1
    inside = np.where(closed[..., None], by_sign, by_parity)
    vote = np.where(inside, 1, -1).astype(np.int8)
    vote[~(closed | even)] = 0
    return np.moveaxis(vote, 2, axis)


def _surface_samples(mesh: ColoredMesh, density: float, cap: int = 6_000_000):
    """Deterministic, evenly spread points on the surface, with colors in CIELAB."""
    areas = []
    for p in mesh.parts:
        t = p.vertices[p.faces]
        areas.append(np.linalg.norm(np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]), axis=1) / 2)
    density = min(density, cap / max(sum(a.sum() for a in areas), 1e-9))
    pts, labs = [], []
    for p, a in zip(mesh.parts, areas):
        face, j = _segments(np.ceil(a * density).astype(np.int64).clip(1))
        r1, r2 = (0.5 + j * 0.7548776662466927) % 1.0, (0.5 + j * 0.5698402909980532) % 1.0
        flip = r1 + r2 > 1
        r1[flip], r2[flip] = 1 - r1[flip], 1 - r2[flip]
        bary = np.stack([1 - r1 - r2, r1, r2], 1)
        pts.append((p.vertices[p.faces[face]] * bary[..., None]).sum(1))
        labs.append(srgb_to_lab(p.color_at(face, bary)))
    return np.concatenate(pts), np.concatenate(labs)


def _block_mean(fine: np.ndarray) -> np.ndarray:
    x, y, z = (s // SUB for s in fine.shape)
    return fine.reshape(x, SUB, y, SUB, z, SUB).mean((1, 3, 5), dtype=np.float32)


def _rescue_thin(filled: np.ndarray, frac: np.ndarray) -> np.ndarray:
    """Put back features thinner than about half a cell (legs, antennas, sheets)."""
    cand = (frac >= 0.06) & ~filled
    far = cand & ~ndimage.binary_dilation(filled, FULL) if filled.any() else cand
    # Keep only the cells that carry the feature, not its blurred edge.
    peak = np.zeros_like(frac)
    for ax in range(3):
        for d in (1, -1):
            s = np.roll(frac, d, ax)
            edge = [slice(None)] * 3
            edge[ax] = 0 if d == 1 else -1
            s[tuple(edge)] = 0
            peak = np.maximum(peak, s)
    out = filled | (far & (frac >= 0.75 * peak))
    # Reconnect every loose piece to the rest through candidate cells, smallest first.
    # This also catches a ball on a thin rod, where the ball is filled but the rod is not.
    stuck: set[tuple] = set()
    while True:
        lab, n = ndimage.label(out, SIX)
        if n < 2:
            return out
        sizes = np.bincount(lab.ravel())[1:]
        first = ndimage.find_objects(lab)
        for i in (np.argsort(sizes, kind="stable")[:-1] + 1).tolist():
            key = (int(sizes[i - 1]), *(x.start for x in first[i - 1]))
            if key in stuck:
                continue
            path = _path_through(np.argwhere(lab == i), out & (lab != i), cand, frac)
            if path:
                out[tuple(np.array(path).T)] = True
                break
            stuck.add(key)
        else:
            return out


def _path_through(src: np.ndarray, goal: np.ndarray, cand: np.ndarray, frac: np.ndarray) -> list[tuple] | None:
    """Cheapest path of candidate cells from src to goal, preferring cells the mesh fills more."""
    dist = {tuple(c): 0.0 for c in src.tolist()}
    prev, heap = {}, [(0.0, c) for c in dist]
    heapq.heapify(heap)
    while heap:
        dcur, c = heapq.heappop(heap)
        if dcur > dist[c]:
            continue
        if goal[c]:
            path = []
            while c in prev:
                path.append(c)
                c = prev[c]
            return path
        for ax in range(3):
            for s in (1, -1):
                m = list(c); m[ax] += s; m = tuple(m)
                if not 0 <= m[ax] < cand.shape[ax] or not (cand[m] or goal[m]):
                    continue
                nd = dcur + 1.0 + (0 if goal[m] else 1 - float(frac[m]))
                if nd < dist.get(m, 1e18):
                    dist[m] = nd; prev[m] = c
                    heapq.heappush(heap, (nd, m))
    return None


def exposed_cells(filled: np.ndarray) -> np.ndarray:
    """Filled cells with at least one open face. The underside counts as visible."""
    return filled & ~ndimage.binary_erosion(filled, SIX, border_value=0)


def _color_cells(filled, pts, lab, palette: Palette) -> np.ndarray:
    """Median CIELAB of the samples nearest to each visible cell, then nearest brick color."""
    surf = exposed_cells(filled)
    cells = np.argwhere(surf)
    scale = np.array([1, 1, BRICK_MM / STUD_MM])
    dist, idx = cKDTree((cells + 0.5) * scale).query(pts * scale, distance_upper_bound=1.5, workers=-1)
    ok = np.isfinite(dist)
    idx, s_lab = idx[ok], lab[ok]
    med = np.zeros((len(cells), 3))
    cnt = np.bincount(idx, minlength=len(cells))
    start = np.concatenate([[0], np.cumsum(cnt)[:-1]])
    has = cnt > 0
    for ch in range(3):
        v = s_lab[np.lexsort((s_lab[:, ch], idx)), ch]
        med[has, ch] = (v[start[has] + (cnt[has] - 1) // 2] + v[start[has] + cnt[has] // 2]) / 2
    if (~has).any():
        _, near = cKDTree(pts * scale).query((cells[~has] + 0.5) * scale, k=min(8, len(pts)))
        med[~has] = np.median(lab[near.reshape((~has).sum(), -1)], 1)
    out = np.full(filled.shape, EMPTY, np.int16)
    out[filled] = FREE
    out[tuple(cells.T)] = palette.nearest(med)
    return out


def _despeckle(color: np.ndarray) -> int:
    """Give a lone cell of a color, with no same-colored neighbor, its neighbors' main color."""
    pad = np.pad(color, 1, constant_values=EMPTY)
    offs = [(i, j, k) for i in (-1, 0, 1) for j in (-1, 0, 1) for k in (-1, 0, 1) if (i, j, k) != (0, 0, 0)]
    cells = np.argwhere(color >= 0)
    nb = np.stack([pad[tuple((cells + 1 + o).T)] for o in offs], 1)
    own = color[tuple(cells.T)]
    changed = 0
    for i in np.flatnonzero(~(nb == own[:, None]).any(1)):
        vals = nb[i][nb[i] >= 0]
        if len(vals):
            color[tuple(cells[i])] = np.bincount(vals).argmax()
            changed += 1
    return changed


def voxelize(mesh: ColoredMesh, size: int, palette: Palette, up: str = "auto", yaw: float = 0.0,
             despeckle: bool = True) -> VoxelModel:
    """size is the longest side of the model, in studs (1 stud = 8 mm), on any axis."""
    if not 4 <= size <= 96:
        raise PipelineError("Target size must be between 4 and 96 studs.")
    if up == "auto":
        up = "y" if mesh.y_up else "z"  # glTF defines +Y as up
    if up not in UPS:
        raise PipelineError(f"Unknown up axis {up!r}.")
    warnings: list[str] = []
    a = np.deg2rad(yaw)
    rot = np.array([[np.cos(a), -np.sin(a), 0], [np.sin(a), np.cos(a), 0], [0, 0, 1]]) @ UPS[up]
    M = np.eye(4); M[:3, :3] = rot
    lo, hi = mesh.transformed(M).bounds
    ext = hi - lo
    if not np.isfinite(ext).all() or ext.max() <= 0:
        raise PipelineError("The mesh has no size, so it cannot be scaled.")
    cell = np.array([STUD_MM, STUD_MM, BRICK_MM])
    k = size * STUD_MM / ext.max() / cell           # mesh units to cells
    dims = np.maximum(np.ceil(ext * k - 1e-6), 1).astype(int)
    offset = (dims - ext * k) / 2
    offset[2] = 0                                   # rest on the ground
    S = np.eye(4); S[:3, :3] = np.diag(k); S[:3, 3] = offset - lo * k
    M = S @ M
    grid_mesh = mesh.transformed(M)

    fine_shape = tuple(int(d) * SUB for d in dims)
    tri = np.concatenate([p.vertices[p.faces] for p in grid_mesh.parts]) * SUB
    votes = sum(_axis_vote(tri, fine_shape, ax) for ax in range(3))
    inside = votes > 0
    # 10 samples per unit of fine-cell area, SUB^2 of those per cell face.
    pts, lab = _surface_samples(grid_mesh, 10.0 * SUB * SUB)
    surface = np.zeros(fine_shape, bool)
    ij = np.floor(pts * SUB).astype(int).clip(0, np.array(fine_shape) - 1)
    surface[tuple(ij.T)] = True
    regions, _ = ndimage.label(np.pad(~surface, 1, constant_values=True), SIX)
    enclosed = (regions != regions[0, 0, 0])[1:-1, 1:-1, 1:-1] & ~surface
    leak = np.count_nonzero(enclosed & ~inside) / max(np.count_nonzero(enclosed | inside), 1)
    if leak > 0.05:
        warnings.append("The mesh has internal cavities or holes. Enclosed spaces were filled to make it solid.")
    inside |= enclosed

    solid_frac = _block_mean(inside)
    filled = _rescue_thin(solid_frac >= 0.5, _block_mean(inside | surface))
    if not filled.any():
        raise PipelineError("Nothing solid was left after voxelizing. Try a larger size.")

    comp, n = ndimage.label(filled, SIX)
    if n > 1:
        sizes = np.bincount(comp.ravel()); sizes[0] = 0
        small = np.flatnonzero((sizes > 0) & (sizes < max(3, 0.002 * sizes.max())))
        if len(small):
            filled &= ~np.isin(comp, small)
            warnings.append(f"Removed {len(small)} tiny loose fragment(s), {int(sizes[small].sum())} cell(s) in total.")

    box = tuple(slice(np.flatnonzero(m)[0], np.flatnonzero(m)[-1] + 1)
                for m in (filled.any((1, 2)), filled.any((0, 2)), filled.any((0, 1))))
    shift = np.array([b.start for b in box])
    filled = filled[box].copy()
    T = np.eye(4); T[:3, 3] = -shift
    color = _color_cells(filled, pts - shift, lab, palette)
    if despeckle:
        _despeckle(color)
    return VoxelModel(filled, color, T @ M, warnings)
