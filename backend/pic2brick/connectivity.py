"""Stage 3b: which bricks hold on to which, by stud overlap."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components


def edges(ids: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Unique (lower, upper) brick pairs and the number of studs they share."""
    a, b = ids[:, :, :-1].ravel(), ids[:, :, 1:].ravel()
    m = (a >= 0) & (b >= 0)
    n = int(ids.max()) + 1
    code, studs = np.unique(a[m].astype(np.int64) * n + b[m], return_counts=True)
    return np.stack([code // n, code % n], 1), studs


def components(ids: np.ndarray) -> tuple[np.ndarray, int]:
    """Label per brick id (-1 for unused ids) and number of components."""
    n = int(ids.max()) + 1
    e, _ = edges(ids)
    _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
    used = np.zeros(n, bool)
    used[np.unique(ids[ids >= 0])] = True
    out = np.full(n, -1)
    _, out[used] = np.unique(lab[used], return_inverse=True)
    return out, int(out.max()) + 1


@dataclass(frozen=True)
class WeakJoint:
    """Removing the contact between two bricks would detach `cells` cells."""
    a: int
    b: int
    studs: int
    cells: int
    side: frozenset  # brick ids on the side that would come off


def is_weak(studs: int, cells: int) -> bool:
    """Heuristic, not a strength calculation: a real joint also depends on leverage."""
    return cells >= (16 if studs == 1 else 60 * studs)


def weak_joints(ids: np.ndarray) -> list[WeakJoint]:
    """Bridges of the brick graph (Tarjan, iterative) that carry too much for their studs."""
    e, studs = edges(ids)
    n = int(ids.max()) + 1
    cells = np.bincount(ids[ids >= 0], minlength=n)
    adj: dict[int, list[tuple[int, int]]] = {}
    for k, (a, b) in enumerate(e.tolist()):
        adj.setdefault(a, []).append((b, k))
        adj.setdefault(b, []).append((a, k))
    disc, low, size, order = {}, {}, {}, []
    found = []
    # Root in the largest brick of the ground layer, so subtrees are the part that comes off.
    ground = np.unique(ids[:, :, 0][ids[:, :, 0] >= 0])
    roots = sorted(ground.tolist(), key=lambda i: (-cells[i], i)) + sorted(adj)
    for root in roots:
        if root in disc or root not in adj:
            continue
        disc[root] = low[root] = len(disc)
        size[root] = int(cells[root])
        order.append(root)
        stack = [(root, -1, iter(adj[root]))]
        while stack:
            v, via, it = stack[-1]
            for w, k in it:
                if k == via:
                    continue
                if w in disc:
                    low[v] = min(low[v], disc[w])
                else:
                    disc[w] = low[w] = len(disc)
                    size[w] = int(cells[w])
                    order.append(w)
                    stack.append((w, k, iter(adj[w])))
                    break
            else:
                stack.pop()
                if stack:
                    p = stack[-1][0]
                    low[p] = min(low[p], low[v])
                    size[p] += size[v]
                    if low[v] > disc[p] and is_weak(int(studs[via]), size[v]):
                        found.append((p, v, int(studs[via]), size[v], len(order)))
    # A DFS subtree is a contiguous slice of the visit order.
    pos = {v: i for i, v in enumerate(order)}
    return [WeakJoint(p, v, s, c, frozenset(order[pos[v]:end])) for p, v, s, c, end in found]
