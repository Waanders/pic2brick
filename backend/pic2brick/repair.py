"""Stage 3c: make the layout one connected, grounded piece and strengthen weak joints.

For a loose or weakly held group, in this order:
  1. re-tile next to it so one brick bridges the gap,
  2. the same, but recolor a few visible cells so the brick may cross a color border,
  3. add support bricks through empty space, from below or above if possible.
Everything that changed the look, and everything that failed, is reported.
"""
from __future__ import annotations

import heapq
from dataclasses import dataclass, field

import numpy as np

from .connectivity import components, weak_joints
from .layout import Brick, Layout, tile
from .parts import catalog, footprints
from .voxelize import EMPTY, FREE

SIDES = ((1, 0), (-1, 0), (0, 1), (0, -1))


@dataclass
class RepairReport:
    components_before: int = 0
    components_after: int = 0
    weak_before: int = 0
    weak_after: int = 0
    retiled: int = 0
    recolored_cells: int = 0
    support_bricks: int = 0
    unresolved: list[str] = field(default_factory=list)


class Repairer:
    def __init__(self, lay: Layout, seed: int = 0):
        self.lay = lay
        self.original = lay.req.copy()
        self.support = np.zeros(lay.req.shape, bool)
        self.report = RepairReport()

    # -- bridging inside the model ------------------------------------------------
    def _pairs(self, group: np.ndarray, limit: int = 60):
        """Side by side cells (in the group, outside the group), spread over the border."""
        ids = self.lay.ids
        mine = (ids >= 0) & group[ids]
        other = (ids >= 0) & ~group[ids]
        found = []
        for dx, dy in SIDES:
            shifted = np.zeros_like(other)
            src = (slice(max(dx, 0), other.shape[0] + min(dx, 0)), slice(max(dy, 0), other.shape[1] + min(dy, 0)))
            dst = (slice(max(-dx, 0), other.shape[0] + min(-dx, 0)), slice(max(-dy, 0), other.shape[1] + min(-dy, 0)))
            shifted[dst] = other[src]
            for x, y, z in np.argwhere(mine & shifted).tolist():
                found.append((z, x, y, x + dx, y + dy))
        found.sort()
        step = max(1, len(found) // limit)
        return found[::step][:limit + 1]

    def _bridges(self, group, pair, recolor: bool):
        """Bricks covering both cells that would clip onto the group and onto something else."""
        z, ax, ay, bx, by = pair
        lay = self.lay
        nx, ny, nz = lay.req.shape
        out = []
        for w, d in footprints():
            for x in range(max(max(ax, bx) - w + 1, 0), min(ax, bx, nx - w) + 1):
                for y in range(max(max(ay, by) - d + 1, 0), min(ay, by, ny - d) + 1):
                    cut = (slice(x, x + w), slice(y, y + d))
                    under = lay.ids[cut[0], cut[1], z]
                    if (under < 0).any():
                        continue
                    req = lay.req[cut[0], cut[1], z]
                    vis = req[req >= 0]
                    color, cost = FREE, 0
                    if len(vis):
                        cnt = np.bincount(vis)
                        color = int(cnt.argmax())
                        cost = int(len(vis) - cnt[color])
                    if (cost > 0) != recolor:
                        continue
                    touch_in = touch_out = 0
                    for k in (z - 1, z + 1):
                        if 0 <= k < nz:
                            t = lay.ids[cut[0], cut[1], k]
                            t = t[t >= 0]
                            g = int(group[t].sum())
                            touch_in += g
                            touch_out += len(t) - g
                    own = [i for i in np.unique(under).tolist() if group[i]]
                    whole = len(own) == group.sum() and all(
                        lay.bricks[i].x >= x and lay.bricks[i].y >= y and lay.bricks[i].x + lay.bricks[i].w <= x + w
                        and lay.bricks[i].y + lay.bricks[i].d <= y + d for i in own)
                    if touch_out and (touch_in or whole):
                        strength = min(touch_out, touch_in if touch_in else 9)
                        out.append(((cost, -min(strength, 4), -w * d), Brick(x, y, z, w, d, color)))
        out.sort()
        return [b for _, b in out]

    def _force(self, b: Brick):
        """Place b, re-tile what it cuts through. Returns an undo token."""
        lay = self.lay
        cut = (slice(b.x, b.x + b.w), slice(b.y, b.y + b.d), b.z)
        hit = np.unique(lay.ids[cut]).tolist()
        saved = lay.req[cut].copy()
        rest = lay.retile(hit, b.z, skip=set(b.cells))
        if b.color >= 0:
            lay.req[cut] = np.where(saved >= 0, b.color, saved)
        return lay.swap(hit, [b] + rest), cut, saved

    def _undo(self, token):
        t, cut, saved = token
        self.lay.undo(t)
        self.lay.req[cut] = saved

    def _mask(self, members) -> np.ndarray:
        g = np.zeros(self.lay.next_id + 1, bool)
        g[list(members)] = True
        return g

    def _try_bridge(self, group: np.ndarray, accept, budget: int) -> bool:
        for recolor in (False, True):
            options = []
            for p in self._pairs(group):
                options += self._bridges(group, p, recolor)[:3]
            seen = set()
            if recolor:  # fewest recolored cells first
                lay = self.lay
                def cost(b):
                    r = lay.req[b.x:b.x + b.w, b.y:b.y + b.d, b.z]
                    return int(((r >= 0) & (r != b.color)).sum())
                options.sort(key=lambda b: (cost(b), -b.w * b.d, b))
            for b in options:
                if b in seen:
                    continue
                seen.add(b)
                if len(seen) > budget:
                    break
                token = self._force(b)
                if accept():
                    self.report.retiled += 1
                    return True
                self._undo(token)
        return False

    # -- support bricks -----------------------------------------------------------
    def _support_path(self, group: np.ndarray, sideways: bool = False):
        """Cheapest route through empty cells that starts and ends with a vertical contact.

        With sideways=True it starts and ends next to a brick instead.
        """
        ids = self.lay.ids
        nx, ny, nz = ids.shape
        filled = ids >= 0
        mine, other = filled & group[ids], filled & ~group[ids]

        def vertical(m):
            v = np.zeros_like(m)
            if sideways:
                v[:-1] |= m[1:]
                v[1:] |= m[:-1]
                v[:, :-1] |= m[:, 1:]
                v[:, 1:] |= m[:, :-1]
                return v & ~filled
            v[:, :, :-1] |= m[:, :, 1:]
            v[:, :, 1:] |= m[:, :, :-1]
            return v & ~filled
        goal = vertical(other)
        dist, prev, heap = {}, {}, []
        # Prefer hanging below the group: hidden from most angles, and it carries weight.
        for c in map(tuple, np.argwhere(vertical(mine)).tolist()):
            below = c[2] + 1 < nz and mine[c[0], c[1], c[2] + 1]
            dist[c] = 0.0 if below else 1.0
            heap.append((dist[c], c))
        heapq.heapify(heap)
        while heap:
            dc, c = heapq.heappop(heap)
            if dc > dist[c]:
                continue
            if goal[c]:
                path = [c]
                while c in prev:
                    c = prev[c]
                    path.append(c)
                return path[::-1]
            x, y, z = c
            for m, cost in (((x, y, z - 1), 1.0), ((x, y, z + 1), 1.2), *(((x + i, y + j, z), 1.6) for i, j in SIDES)):
                if 0 <= m[0] < nx and 0 <= m[1] < ny and 0 <= m[2] < nz and not filled[m]:
                    if dc + cost < dist.get(m, 1e18):
                        dist[m] = dc + cost
                        prev[m] = c
                        heapq.heappush(heap, (dc + cost, m))
        return None

    def _path_bricks(self, path) -> list[Brick] | None:
        """Turn a path into bricks: runs of up to 8, joints doubled in the next layer, 2x2 columns."""
        ids = self.lay.ids
        nx, ny, nz = ids.shape
        lengths = sorted({l for s, l in catalog() if s == 1}, reverse=True)
        out: list[Brick] = []
        used: set[tuple[int, int, int]] = set(path)

        def brick(cells) -> Brick:
            xs, ys = [c[0] for c in cells], [c[1] for c in cells]
            return Brick(min(xs), min(ys), cells[0][2], max(xs) - min(xs) + 1, max(ys) - min(ys) + 1, FREE)
        level, columns = [], []
        for c in path:
            if level and level[-1][-1][2] == c[2]:
                level[-1].append(c)
            else:
                level.append([c])
        for run in level:
            if len(run) == 1:
                columns.append(run[0])
                continue
            pieces, i = [], 0
            while i < len(run):
                j = i + 1
                if j < len(run):
                    step = (run[j][0] - run[i][0], run[j][1] - run[i][1])
                    while j < len(run) and (run[j][0] - run[j - 1][0], run[j][1] - run[j - 1][1]) == step:
                        j += 1
                n = next(l for l in lengths if l <= j - i)
                pieces.append(run[i:i + n])
                i += n
            out += [brick(p) for p in pieces]
            for p, q in zip(pieces, pieces[1:]):
                for dz in (-1, 1):
                    tie = [(p[-1][0], p[-1][1], p[-1][2] + dz), (q[0][0], q[0][1], q[0][2] + dz)]
                    if all(0 <= t[2] < nz and ids[t] < 0 and t not in used for t in tie):
                        out.append(brick(tie))
                        used.update(tie)
                        break
                else:
                    return None
        # Widen each vertical column to 2x2 where there is room.
        columns.sort()
        i = 0
        while i < len(columns):
            j = i + 1
            while j < len(columns) and columns[j][:2] == columns[i][:2] and columns[j][2] == columns[j - 1][2] + 1:
                j += 1
            x, y, zs = columns[i][0], columns[i][1], [c[2] for c in columns[i:j]]
            for ox, oy in ((0, 0), (-1, 0), (0, -1), (-1, -1)):
                quad = [(x + ox + a, y + oy + b) for a in (0, 1) for b in (0, 1)]
                if all(0 <= a < nx and 0 <= b < ny and all(ids[a, b, z] < 0 and ((a, b) == (x, y) or (a, b, z) not in used)
                                                           for z in zs) for a, b in quad):
                    out += [Brick(x + ox, y + oy, z, 2, 2, FREE) for z in zs]
                    used.update((a, b, z) for a, b in quad for z in zs)
                    break
            else:
                out += [Brick(x, y, z, 1, 1, FREE) for z in zs]
            i = j
        return out

    def _try_support(self, group: np.ndarray, accept, max_cells: int | None = None) -> bool:
        path = self._support_path(group)
        if path is None or (max_cells and len(path) > max_cells):
            return False
        new = self._path_bricks(path)
        if new is None:
            return False
        # Match the color of the part being supported.
        ids = self.lay.ids
        x, y, z = path[0]
        color = FREE
        for k in (z + 1, z - 1):
            if 0 <= k < ids.shape[2] and ids[x, y, k] >= 0 and self.lay.bricks[int(ids[x, y, k])].color >= 0:
                color = self.lay.bricks[int(ids[x, y, k])].color
                break
        new = [b._replace(color=color) for b in new]
        token = self.lay.swap([], new)
        if not accept():
            self.lay.undo(token)
            return False
        for b in new:
            cut = (slice(b.x, b.x + b.w), slice(b.y, b.y + b.d), b.z)
            self.lay.req[cut] = color
            self.support[cut] = True
        return True

    def _try_beam(self, group: np.ndarray, before: int) -> bool:
        """Last resort: a two-layer beam between side faces, locked in by re-tiling both ends."""
        path = self._support_path(group, sideways=True)
        if path is None:
            return False
        lay = self.lay
        nz = lay.req.shape[2]
        cells = set(path)
        for dz in (1, -1):
            second = [(x, y, z + dz) for x, y, z in path]
            if all(0 <= z < nz and (lay.ids[x, y, z] < 0 or (x, y, z) in cells) for x, y, z in second):
                cells.update(second)
                break
        else:
            return False
        state = (lay.ids.copy(), dict(lay.bricks), lay.req.copy(), self.support.copy(), self.report.retiled)
        for x, y, z in cells:
            lay.req[x, y, z] = FREE
            self.support[x, y, z] = True
        for z in sorted({c[2] for c in cells}):
            here = np.full(lay.req.shape[:2], EMPTY, lay.req.dtype)
            for x, y, k in cells:
                if k == z:
                    here[x, y] = FREE
            whole = (slice(None), slice(None))
            lay.swap([], tile(here, lay.joints(whole, z), z, 0, 0, along=z % 2))
        for _ in range(40):
            lab, n = components(lay.ids)
            if n < before:
                return True
            touched = {int(lab[lay.ids[c]]) for c in cells}
            for c in sorted(touched, key=lambda c: (int((lab == c).sum()), c)):
                if self._try_bridge(self._mask(np.flatnonzero(lab == c).tolist()),
                                    lambda: components(lay.ids)[1] < n, 40):
                    break
            else:
                break
        lay.ids[...], lay.req[...], self.support[...] = state[0], state[2], state[3]
        lay.bricks, self.report.retiled = state[1], state[4]
        return False

    # -- driver -------------------------------------------------------------------
    def connect(self, progress=None) -> None:
        lab, n = components(self.lay.ids)
        self.report.components_before = n
        failed: set[frozenset] = set()
        while n > 1:
            sizes = np.zeros(n, int)
            for i, b in self.lay.bricks.items():
                sizes[lab[i]] += b.w * b.d
            grounded = np.unique(lab[np.unique(self.lay.ids[:, :, 0][self.lay.ids[:, :, 0] >= 0])])
            main = max(grounded.tolist(), key=lambda c: (sizes[c], -c))
            todo = [c for c in np.argsort(sizes, kind="stable").tolist() if c != main]
            for c in todo:
                members = np.flatnonzero(lab == c).tolist()
                key = frozenset(members)
                if key in failed:
                    continue
                group = self._mask(members)
                accept = lambda: components(self.lay.ids)[1] < n
                if self._try_bridge(group, accept, 40) or self._try_support(group, accept) or self._try_beam(group, n):
                    break
                failed.add(key)
            else:
                break
            lab, n = components(self.lay.ids)
            if progress:
                progress(1 - n / max(self.report.components_before, 1))
        self.report.components_after = n
        if n > 1:
            for c in range(n):
                members = [self.lay.bricks[i] for i in np.flatnonzero(lab == c).tolist()]
                if c != main:
                    b = members[0]
                    self.report.unresolved.append(
                        f"A group of {len(members)} brick(s) near column {b.x + 1}, row {b.y + 1}, layer {b.z + 1} "
                        "is not attached to the model.")

    def strengthen(self, attempts: int = 60) -> None:
        weak = weak_joints(self.lay.ids)
        self.report.weak_before = len(weak)
        badness = lambda ws: sum(w.cells / w.studs for w in ws)
        score = badness(weak)
        skip: set[tuple] = set()
        spot = lambda w: self.lay.bricks[w.a][:5] + self.lay.bricks[w.b][:5]
        tries = 0
        while weak and tries < attempts:
            w = next((w for w in sorted(weak, key=lambda w: (-w.cells / w.studs, w.a, w.b)) if spot(w) not in skip), None)
            if w is None:
                break
            tries += 1

            def accept():
                if components(self.lay.ids)[1] > self.report.components_after:
                    return False
                return badness(weak_joints(self.lay.ids)) < score - 1e-6
            group = self._mask(w.side)
            here = spot(w)
            if self._try_bridge(group, accept, 6) or self._try_support(group, accept, max_cells=6):
                weak = weak_joints(self.lay.ids)
                score = badness(weak)
            else:
                skip.add(here)
        self.report.weak_after = len(weak)
        for w in sorted(weak, key=lambda w: -w.cells)[:10]:
            b = self.lay.bricks[w.b]
            self.report.unresolved.append(
                f"Weak spot near column {b.x + 1}, row {b.y + 1}, layer {b.z + 1}: {w.cells} cells hang on "
                f"{w.studs} stud(s). Handle with care.")
        if len(weak) > 10:
            self.report.unresolved.append(f"{len(weak) - 10} more weak spot(s) not listed.")

    def finish(self) -> RepairReport:
        r = self.report
        r.recolored_cells = int(((self.original >= 0) & (self.lay.req != self.original)).sum())
        r.support_bricks = sum(bool(self.support[b.x:b.x + b.w, b.y:b.y + b.d, b.z].any()) for b in self.lay.bricks.values())
        return r


def repair(lay: Layout, progress=None) -> tuple[RepairReport, np.ndarray]:
    r = Repairer(lay)
    r.connect(progress)
    r.strengthen()
    return r.finish(), r.support
