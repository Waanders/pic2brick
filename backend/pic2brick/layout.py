"""Stage 3a: tile each layer with bricks.

Energy of a layout, lower is better:
    1 per brick, plus SMALL per 1x1, plus SEAM per stud length of a joint that
    sits exactly above a joint in the layer below.

Each layer is tiled bottom-up with several deterministic greedy passes and the
best is kept. Then small bricks and their neighbors are repeatedly re-tiled.
"""
from __future__ import annotations

from typing import NamedTuple

import numpy as np

from .parts import footprints
from .voxelize import EMPTY, FREE

SMALL, SEAM = 0.5, 0.18
BIG = 32000


class Brick(NamedTuple):
    x: int
    y: int
    z: int
    w: int  # studs along x
    d: int  # studs along y
    color: int  # palette index, or FREE when every cell is hidden

    @property
    def cells(self):
        return [(i, j) for i in range(self.x, self.x + self.w) for j in range(self.y, self.y + self.d)]


def seams(ids: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Joints between filled neighbors in one layer, along x and along y."""
    sx = (ids[1:] != ids[:-1]) & (ids[1:] >= 0) & (ids[:-1] >= 0)
    sy = (ids[:, 1:] != ids[:, :-1]) & (ids[:, 1:] >= 0) & (ids[:, :-1] >= 0)
    return sx, sy


def tile(req: np.ndarray, joints: list[tuple[np.ndarray, np.ndarray]], z: int, ox: int, oy: int,
         rng: np.random.Generator | None = None, along: int = 0) -> list[Brick]:
    """Greedy exact cover of req (EMPTY, FREE or color per cell) by bricks.

    joints: seam maps of the layers below and/or above, cropped to the same area.
    along: 0 prefers bricks along x, 1 along y.
    """
    nx, ny = req.shape
    ok = req != EMPTY
    if not ok.any():
        return []
    hi = np.where(req >= 0, req, -1)
    lo = np.where(req >= 0, req, BIG)
    # Seam prefix sums. JX[x, y] is the joint left of cell x, for a run of cells in y.
    jx, jy = np.zeros((nx + 1, ny), np.int32), np.zeros((nx, ny + 1), np.int32)
    for sx, sy in joints:
        jx[1:nx] += sx
        jy[:, 1:ny] += sy
    cx = np.zeros((nx + 1, ny + 1), np.int32); cx[:, 1:] = np.cumsum(jx, 1)
    cy = np.zeros((nx + 1, ny + 1), np.int32); cy[1:, :] = np.cumsum(jy, 0)
    integral = np.zeros((nx + 1, ny + 1), np.int32)
    integral[1:, 1:] = ok.cumsum(0).cumsum(1)

    scores, idxs, shape_no, colors = [], [], [], []
    shapes = footprints()
    for s, (w, d) in enumerate(shapes):
        if w > nx or d > ny:
            continue
        full = (integral[w:, d:] - integral[:-w, d:] - integral[w:, :-d] + integral[:-w, :-d]) == w * d
        if not full.any():
            continue
        X, Y = np.nonzero(full)
        mx = np.full(len(X), -1, np.int32); mn = np.full(len(X), BIG, np.int32)
        for i in range(w):
            for j in range(d):
                np.maximum(mx, hi[X + i, Y + j], out=mx)
                np.minimum(mn, lo[X + i, Y + j], out=mn)
        good = mx <= mn
        X, Y, mx = X[good], Y[good], mx[good]
        if not len(X):
            continue
        rim = (cx[X, Y + d] - cx[X, Y]) + (cx[X + w, Y + d] - cx[X + w, Y]) \
            + (cy[X + w, Y] - cy[X, Y]) + (cy[X + w, Y + d] - cy[X, Y + d])
        inner = np.zeros(len(X), np.int32)
        for i in range(1, w):
            inner += cx[X + i, Y + d] - cx[X + i, Y]
        for j in range(1, d):
            inner += cy[X + w, Y + j] - cy[X, Y + j]
        sc = w * d - 0.55 * rim + 0.25 * inner
        if w != d and (w > d) == (along == 0):
            sc = sc + 0.6
        if rng is not None:
            sc = sc + rng.random(len(X)) * 1.5
        scores.append(sc); idxs.append(X * ny + Y)
        shape_no.append(np.full(len(X), s)); colors.append(mx)
    order = np.argsort(-np.concatenate(scores), kind="stable")
    idx = np.concatenate(idxs)[order].tolist()
    shp = np.concatenate(shape_no)[order].tolist()
    col = np.concatenate(colors)[order].tolist()
    # Occupancy as one big integer, bit x*ny+y. Fast overlap tests in plain Python.
    masks = [sum(((1 << d) - 1) << (i * ny) for i in range(w)) for w, d in shapes]
    todo, taken, out = int(ok.sum()), 0, []
    for i, s, c in zip(idx, shp, col):
        m = masks[s] << i
        if taken & m:
            continue
        taken |= m
        w, d = shapes[s]
        out.append(Brick(ox + i // ny, oy + i % ny, z, w, d, c if c >= 0 else FREE))
        todo -= w * d
        if not todo:
            break
    return out


class Layout:
    """Bricks plus an id grid. All edits go through swap(), which can be undone."""

    def __init__(self, req: np.ndarray):
        self.req = req                                  # required color per cell
        self.ids = np.full(req.shape, -1, np.int32)
        self.bricks: dict[int, Brick] = {}
        self.next_id = 0

    def add(self, b: Brick) -> int:
        i = self.next_id
        self.next_id += 1
        self.bricks[i] = b
        self.ids[b.x:b.x + b.w, b.y:b.y + b.d, b.z] = i
        return i

    def _drop(self, i: int) -> Brick:
        b = self.bricks.pop(i)
        self.ids[b.x:b.x + b.w, b.y:b.y + b.d, b.z] = -1
        return b

    def swap(self, remove, add) -> tuple[list[tuple[int, Brick]], list[int]]:
        old = [(i, self._drop(i)) for i in remove]
        return old, [self.add(b) for b in add]

    def undo(self, token) -> None:
        old, new = token
        for i in new:
            self._drop(i)
        for i, b in old:
            self.bricks[i] = b
            self.ids[b.x:b.x + b.w, b.y:b.y + b.d, b.z] = i

    def window(self, ids, margin: int = 0):
        bs = [self.bricks[i] for i in ids]
        x0, y0 = max(min(b.x for b in bs) - margin, 0), max(min(b.y for b in bs) - margin, 0)
        x1 = min(max(b.x + b.w for b in bs) + margin, self.req.shape[0])
        y1 = min(max(b.y + b.d for b in bs) + margin, self.req.shape[1])
        return slice(x0, x1), slice(y0, y1)

    def joints(self, win, z: int):
        out = []
        for k in (z - 1, z + 1):
            if 0 <= k < self.req.shape[2]:
                out.append(seams(self.ids[win[0], win[1], k]))
        return out

    def retile(self, ids, z: int, skip=frozenset(), rng=None, along: int = 0) -> list[Brick]:
        """New bricks for the cells of the given bricks (one layer), except cells in skip."""
        ids = list(ids)
        win = self.window(ids)
        req = np.where(np.isin(self.ids[win[0], win[1], z], ids), self.req[win[0], win[1], z], EMPTY)
        for x, y in skip:
            req[x - win[0].start, y - win[1].start] = EMPTY
        return tile(req, self.joints(win, z), z, win[0].start, win[1].start, rng, along)

    def energy(self, win, z: int) -> float:
        """Local energy of layer z in a window that includes a 1-cell margin."""
        a = self.ids[win[0], win[1], z]
        here = np.unique(a[a >= 0])
        e = float(len(here)) + SMALL * sum(self.bricks[i].w * self.bricks[i].d == 1 for i in here.tolist())
        sx, sy = seams(a)
        for jx, jy in self.joints(win, z):
            e += SEAM * (np.count_nonzero(sx & jx) + np.count_nonzero(sy & jy))
        return e


def build(req: np.ndarray, seed: int = 0, tries: int = 6, polish: int = 4000, progress=None) -> Layout:
    rng = np.random.default_rng(seed)
    lay = Layout(req)
    nz = req.shape[2]
    whole = (slice(None), slice(None))
    for z in range(nz):
        best, best_e = None, np.inf
        for t in range(tries):
            # Alternate the main direction per layer, half of the tries are jittered.
            cand = tile(req[:, :, z], lay.joints(whole, z), z, 0, 0, rng if t >= 2 else None, (z + t) % 2)
            token = lay.swap([], cand)
            e = lay.energy(whole, z)
            lay.undo(token)
            if e < best_e - 1e-9:
                best, best_e = cand, e
        lay.swap([], best)
        if progress:
            progress(0.6 * (z + 1) / nz)

    # Polish: re-tile around small bricks, keep any change that does not make it worse.
    small = [i for i, b in lay.bricks.items() if b.w * b.d <= 2]
    spent = 0
    for round_ in range(4):
        if not small or spent >= polish:
            break
        for i in small:
            if spent >= polish:
                break
            if i not in lay.bricks:
                continue
            spent += 1
            b = lay.bricks[i]
            z = b.z
            win = lay.window([i], 1)
            near = np.unique(lay.ids[win[0], win[1], z])
            group = [int(j) for j in near if j >= 0]
            if len(group) < 2:
                continue
            area = lay.window(group, 1)
            before = lay.energy(area, z)
            token = lay.swap(group, lay.retile(group, z, rng=rng, along=int(rng.integers(2))))
            if lay.energy(area, z) > before + 1e-9:
                lay.undo(token)
            if progress and spent % 200 == 0:
                progress(0.6 + 0.4 * min(spent / polish, 1))
        small = [i for i, b in lay.bricks.items() if b.w * b.d <= 2]
    return lay
