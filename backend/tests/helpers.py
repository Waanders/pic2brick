"""Independent checks. These use only the result JSON or the .ldr text, not the tiler's own data."""
from collections import defaultdict, deque

import numpy as np

from pic2brick.export import parse_ldr

SIZES = {"3005": (1, 1), "3004": (1, 2), "3622": (1, 3), "3010": (1, 4), "3009": (1, 6), "3008": (1, 8),
         "3003": (2, 2), "3002": (2, 3), "3001": (2, 4), "2456": (2, 6), "3007": (2, 8)}


def coverage(res):
    """How many bricks cover each cell."""
    n = np.zeros(res["shape"], int)
    for b in res["bricks"]:
        assert min(b["x"], b["y"], b["z"]) >= 0
        assert b["x"] + b["w"] <= n.shape[0] and b["y"] + b["d"] <= n.shape[1] and b["z"] < n.shape[2]
        n[b["x"]:b["x"] + b["w"], b["y"]:b["y"] + b["d"], b["z"]] += 1
    return n


def reachable_from_ground(res):
    """Breadth-first search over stud contacts, from ONE brick on the ground."""
    at = {}
    for i, b in enumerate(res["bricks"]):
        for x in range(b["x"], b["x"] + b["w"]):
            for y in range(b["y"], b["y"] + b["d"]):
                at[x, y, b["z"]] = i
    adj = defaultdict(set)
    for (x, y, z), i in at.items():
        j = at.get((x, y, z + 1))
        if j is not None:
            adj[i].add(j)
            adj[j].add(i)
    start = next(i for i, b in enumerate(res["bricks"]) if b["z"] == 0)
    seen, todo = {start}, deque([start])
    while todo:
        for j in adj[todo.popleft()] - seen:
            seen.add(j)
            todo.append(j)
    return len(seen)


def cells_from_ldr(text):
    """Rebuild the occupied cells from the .ldr alone, by rotating each part's box."""
    cells = {}
    for color, pos, rot, file in parse_ldr(text):
        s, l = SIZES[file.removesuffix(".dat")]
        R = np.array(rot).reshape(3, 3)
        assert np.isclose(np.linalg.det(R), 1), "mirrored part"
        a = R @ [-10 * l, 0, -10 * s] + pos
        b = R @ [10 * l, 24, 10 * s] + pos
        lo, hi = np.minimum(a, b), np.maximum(a, b)
        assert (lo % [20, 24, 20] == 0).all() and hi[1] <= 0, "off grid or below ground"
        for x in range(int(lo[0] // 20), int(hi[0] // 20)):
            for y in range(int(lo[2] // 20), int(hi[2] // 20)):
                c = (x, y, int(-hi[1] // 24))
                assert c not in cells, f"two bricks in cell {c}"
                cells[c] = color
    return cells


def check_all(res, voxels):
    """voxels: the filled grid that stage 3 was asked to build."""
    n = coverage(res)
    assert n.max() == 1, "bricks overlap"
    support = np.zeros(n.shape, bool)
    for c in res["support_cells"]:
        support[tuple(c)] = True
    assert not (support & voxels).any()
    assert (n[voxels] == 1).all(), "a filled voxel is not covered"
    assert ((n == 1) == (voxels | support)).all(), "a brick sits outside the model without being marked as support"
    assert reachable_from_ground(res) == len(res["bricks"]), "not one grounded piece"
    assert res["stats"]["single_connected"]
