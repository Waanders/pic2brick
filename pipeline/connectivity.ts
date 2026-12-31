/** Stage 3b: which bricks hold on to which, by stud overlap. */
import type { Layout } from "./layout.ts";

/** Component number per brick id (-1 for unused ids), numbered in order of brick id. */
export function components(lay: Layout): { of: Int32Array; n: number } {
  const { ids, dims } = lay, parent = Int32Array.from({ length: lay.nextId }, (_, i) => i), s = dims[0] * dims[1];
  const find = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  let la = -1, lb = -1;
  for (let i = 0; i + s < ids.length; i++) {
    const a = ids[i], b = ids[i + s];
    if (a < 0 || b < 0 || (a === la && b === lb) || !lay.holds(i)) continue;
    la = a; lb = b;
    const p = find(a), q = find(b);
    if (p !== q) parent[Math.max(p, q)] = Math.min(p, q);
  }
  const of = new Int32Array(lay.nextId).fill(-1);
  let n = 0;
  for (let id = 0; id < lay.nextId; id++) {
    if (!lay.bricks.has(id)) continue;
    const root = find(id); // roots are the smallest id of their group, so they are numbered first
    of[id] = root === id ? n++ : of[root];
  }
  return { of, n };
}

/** Does the group of the brick in this cell cover more than `cells` cells? Much faster than components() for small groups. */
export function largerThan(lay: Layout, cell: number, cells: number): boolean {
  const { ids, dims, bricks } = lay, s = dims[0] * dims[1], seen = new Set([ids[cell]]);
  let n = 0;
  for (const id of seen) { // a Set also visits what is added while looping
    const b = bricks.get(id)!;
    if ((n += b.w * b.d) > cells) return true;
    for (let y = b.y; y < b.y + b.d; y++)
      for (let x = b.x; x < b.x + b.w; x++) {
        const i = lay.at(x, y, b.z);
        if (i >= s && lay.holds(i - s)) seen.add(ids[i - s]);
        if (i + s < ids.length && lay.holds(i)) seen.add(ids[i + s]);
      }
  }
  return false;
}

/** Removing the contact between bricks a and b would detach `cells` cells: the bricks in `side`. */
export interface WeakJoint { a: number; b: number; studs: number; cells: number; side: number[] }

/** Heuristic, not a strength calculation: a real joint also depends on leverage. */
export const isWeak = (studs: number, cells: number) => cells >= (studs === 1 ? 16 : 60 * studs);

/** Bridges of the brick graph (Tarjan, iterative) that carry too much for their studs. */
export function weakJoints(lay: Layout): WeakJoint[] {
  const { ids, dims, bricks } = lay, s = dims[0] * dims[1], n = lay.nextId;
  const studs = new Map<number, number>();
  for (let i = 0; i + s < ids.length; i++)
    if (lay.holds(i)) {
      const key = ids[i] * n + ids[i + s];
      studs.set(key, (studs.get(key) ?? 0) + 1);
    }
  const adj = new Map<number, { to: number; studs: number }[]>();
  const link = (a: number, b: number, k: number) => { if (!adj.has(a)) adj.set(a, []); adj.get(a)!.push({ to: b, studs: k }); };
  for (const [key, k] of studs) { const b = key % n, a = (key - b) / n; link(a, b, k); link(b, a, k); }
  // The table counts as one more brick, which every brick of the ground layer stands on. Without it, a ground brick
  // with a single brick on top would look like the one joint that carries the whole model.
  const TABLE = n;
  for (const [id, b] of bricks) if (b.z === 0) { link(TABLE, id, Infinity); link(id, TABLE, Infinity); }

  const cells = (id: number) => (id === TABLE ? 0 : bricks.get(id)!.w * bricks.get(id)!.d);
  const disc = new Map<number, number>(), low = new Map<number, number>(), size = new Map<number, number>(), order: number[] = [];
  const found: WeakJoint[] = [];
  const enter = (v: number) => { disc.set(v, order.length); low.set(v, order.length); size.set(v, cells(v)); order.push(v); };
  // Start at the table, so subtrees are the part that would come off.
  for (const root of [TABLE, ...[...adj.keys()].sort((a, b) => a - b)]) {
    if (disc.has(root) || !adj.has(root)) continue;
    enter(root);
    const stack = [{ v: root, parent: -1, studs: 0, next: 0 }];
    while (stack.length) {
      const top = stack[stack.length - 1], edges = adj.get(top.v)!;
      if (top.next < edges.length) {
        const e = edges[top.next++];
        if (e.to === top.parent) continue; // two bricks share at most one edge
        if (disc.has(e.to)) low.set(top.v, Math.min(low.get(top.v)!, disc.get(e.to)!));
        else { enter(e.to); stack.push({ v: e.to, parent: top.v, studs: e.studs, next: 0 }); }
        continue;
      }
      stack.pop();
      if (top.parent < 0) continue;
      const p = top.parent, c = size.get(top.v)!;
      low.set(p, Math.min(low.get(p)!, low.get(top.v)!));
      size.set(p, size.get(p)! + c);
      // A depth-first subtree is a contiguous slice of the visit order.
      if (low.get(top.v)! > disc.get(p)! && isWeak(top.studs, c))
        found.push({ a: p, b: top.v, studs: top.studs, cells: c, side: order.slice(disc.get(top.v)!) });
    }
  }
  return found;
}
