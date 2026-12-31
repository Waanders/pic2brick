/**
 * Stage 2: mesh to solid, colored voxels.
 *
 * Occupancy is computed on a grid a few times finer in each axis (see subdivisions). A fine point is inside
 * when signed ray crossings along at least two of three axes agree. Rays that do not close
 * (holes in the mesh) abstain. Regions fully enclosed by surface are filled as well, so the
 * result is solid. A cell is filled when half of it is inside, and thin features that this
 * would erase are put back.
 *
 * Two things make the result look built rather than sampled. A model that is nearly its own
 * mirror image is put with its mirror plane on a cell border, and both halves are made equal.
 * And a cell that the surface cuts through at a slant is marked as sloped, so that it can
 * become a slope part instead of a full or a missing cube. A top that ends partway up a cell
 * is marked for plates (a third of a brick each), or for a small slope where it leans.
 */
import { PipelineError } from "./errors.ts";
import { at, cellCount, coords, count, dilate, type Dims, exposed, inside as within, label, type Mask, MinHeap, SIX } from "./grid.ts";
import { bounds, colorAt, type Matrix, type Mesh, multiply, transform } from "./mesh.ts";
import { MAX_SIZE } from "./options.ts";
import { linearToLab, type Palette, type Triple } from "./palette.ts";
import { DIRS } from "./parts.ts";
import { BRICK_MM, STUD_MM } from "./units.ts";

/** How many fine cells per cell and axis. Fewer for large models, which keeps memory near 1.5 GB. */
const subdivisions = (size: number) => (size <= 128 ? 4 : size <= 170 ? 3 : 2);
/** Special values in a color grid: no cell here, or a hidden cell that may have any color. */
export const EMPTY = -1, FREE = -2;

export const UPS = ["auto", "x", "-x", "y", "-y", "z", "-z"] as const;
export type Up = (typeof UPS)[number];
const TO_Z: Record<Exclude<Up, "auto">, Matrix> = { // rotation that brings the named axis to +Z
  z: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], "-z": [[1, 0, 0], [0, -1, 0], [0, 0, -1]],
  y: [[1, 0, 0], [0, 0, -1], [0, 1, 0]], "-y": [[1, 0, 0], [0, 0, 1], [0, -1, 0]],
  x: [[0, 0, -1], [0, 1, 0], [1, 0, 0]], "-x": [[0, 0, 1], [0, 1, 0], [-1, 0, 0]],
};

/** Cell c along `axis` (0 is x, 1 is y) is the mirror image of cell sum - c. */
export interface Mirror { axis: 0 | 1; sum: number }
export interface VoxelModel {
  dims: Dims;
  filled: Mask;
  color: Int16Array;     // palette index, EMPTY or FREE
  meshToGrid: Matrix;    // input mesh coordinates to grid cells
  warnings: string[];
  /**
   * Per cell: 0, or 1 + d for a cell that slopes down toward DIRS[d], or 5 + d for one that is cut away underneath.
   * 9 + d: a small slope, two thirds of a brick high, that is a whole part by itself.
   * 13 + d: the cell diagonally across a corner slope, which goes down toward DIRS[d] and DIRS[(d + 1) % 4]. 17 + d: the same upside down.
   * The two cells beside it carry the codes of ordinary slopes.
   */
  ramp?: Uint8Array;
  /** Per cell: 0, or how many plates (1 or 2) it holds instead of a whole brick. Only at the top of a column. */
  plates?: Uint8Array;
  /** Filled cells that the mesh fills for less than 85%: a round brick fits these better than a square one. */
  soft?: Mask;
  /** Set when both halves were made equal. match: how alike they were before that, 0 to 1. */
  mirror?: Mirror & { match: number };
}

/** Adds +1 (inside), -1 (outside) or 0 (unknown) to every fine cell center, using rays along one axis. */
function vote(mesh: Mesh, d: Dims, axis: number, votes: Int8Array, SUB: number): void {
  const u = axis === 0 ? 1 : 0, v = axis === 2 ? 1 : 2;
  const step = [1, d[0], d[0] * d[1]];
  const nu = d[u], nv = d[v], nw = d[axis], su = step[u], sv = step[v], sw = step[axis];
  const signed = new Int16Array(votes.length), hits = new Uint16Array(votes.length);
  const sumSigned = new Int32Array(nu * nv), sumHits = new Int32Array(nu * nv);
  // Irrational nudge so rays do not run exactly through vertices and edges.
  const eu = 1.234567e-4 * Math.SQRT2, ev = 1.234567e-4 * Math.sqrt(3);
  for (const { positions: P, indices: F } of mesh.parts)
    for (let f = 0; f < F.length; f += 3) {
      const a = 3 * F[f], b = 3 * F[f + 1], c = 3 * F[f + 2];
      const au = P[a + u] * SUB + eu, av = P[a + v] * SUB + ev, aw = P[a + axis] * SUB;
      const bu = P[b + u] * SUB + eu, bv = P[b + v] * SUB + ev, bw = P[b + axis] * SUB;
      const cu = P[c + u] * SUB + eu, cv = P[c + v] * SUB + ev, cw = P[c + axis] * SUB;
      const area = (bu - au) * (cv - av) - (bv - av) * (cu - au);
      if (area === 0) continue;
      const i0 = Math.max(Math.ceil(Math.min(au, bu, cu) - 0.5), 0), i1 = Math.min(Math.floor(Math.max(au, bu, cu) - 0.5), nu - 1);
      const j0 = Math.max(Math.ceil(Math.min(av, bv, cv) - 0.5), 0), j1 = Math.min(Math.floor(Math.max(av, bv, cv) - 0.5), nv - 1);
      const sign = area > 0 ? 1 : -1;
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++) {
          const qu = i + 0.5, qv = j + 0.5;
          const wa = ((bu - qu) * (cv - qv) - (bv - qv) * (cu - qu)) * sign;
          const wb = ((cu - qu) * (av - qv) - (cv - qv) * (au - qu)) * sign;
          const wc = ((au - qu) * (bv - qv) - (av - qv) * (bu - qu)) * sign;
          if (wa <= 0 || wb <= 0 || wc <= 0) continue;
          const k = Math.max(Math.ceil((wa * aw + wb * bw + wc * cw) / (area * sign) - 0.5), 0), col = i + nu * j;
          sumSigned[col] += sign;
          sumHits[col]++;
          if (k < nw) { const t = i * su + j * sv + k * sw; signed[t] += sign; hits[t]++; }
        }
    }
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const closed = sumSigned[i + nu * j] === 0;
      if (!closed && sumHits[i + nu * j] % 2) continue;
      let s = 0, h = 0;
      for (let k = 0, t = i * su + j * sv; k < nw; k++, t += sw) {
        s += signed[t];
        h += hits[t];
        votes[t] += (closed ? s !== 0 : h % 2 === 1) ? 1 : -1;
      }
    }
}

interface Samples { points: Float32Array; lab: Float32Array; n: number }

/** Deterministic, evenly spread points on the surface, with colors in CIELAB. */
function sampleSurface(mesh: Mesh, density: number, cap = 6_000_000): Samples {
  const areas = mesh.parts.map(({ positions: P, indices: F }) => {
    const out = new Float64Array(F.length / 3);
    for (let f = 0; f < out.length; f++) {
      const [a, b, c] = [3 * F[3 * f], 3 * F[3 * f + 1], 3 * F[3 * f + 2]];
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      out[f] = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    }
    return out;
  });
  const total = areas.reduce((s, a) => s + a.reduce((x, y) => x + y, 0), 0);
  density = Math.min(density, cap / Math.max(total, 1e-9));
  const per = (area: number) => Math.max(Math.ceil(area * density), 1);
  let n = 0;
  for (const a of areas) for (const v of a) n += per(v);
  const points = new Float32Array(3 * n), lab = new Float32Array(3 * n), rgb: Triple = [0, 0, 0];
  let o = 0;
  mesh.parts.forEach((p, k) => {
    const { positions: P, indices: F } = p;
    areas[k].forEach((area, f) => {
      const a = 3 * F[3 * f], b = 3 * F[3 * f + 1], c = 3 * F[3 * f + 2];
      for (let j = 0, m = per(area); j < m; j++, o += 3) {
        let r = (0.5 + j * 0.7548776662466927) % 1, s = (0.5 + j * 0.5698402909980532) % 1;
        if (r + s > 1) { r = 1 - r; s = 1 - s; }
        const t = 1 - r - s;
        for (let q = 0; q < 3; q++) points[o + q] = P[a + q] * t + P[b + q] * r + P[c + q] * s;
        colorAt(p, f, t, r, s, rgb);
        lab.set(linearToLab(rgb[0], rgb[1], rgb[2]), o);
      }
    });
  });
  return { points, lab, n };
}

/** Cells that cannot be reached from outside without crossing the surface. */
function enclosedBy(surface: Mask, d: Dims): Mask {
  const seen = Uint8Array.from(surface), stack = new Int32Array(surface.length), [nx, ny, nz] = d, sz = nx * ny;
  let top = 0;
  const visit = (i: number) => { if (!seen[i]) { seen[i] = 1; stack[top++] = i; } };
  for (let i = 0; i < seen.length; i++) {
    const x = i % nx, y = Math.floor(i / nx) % ny;
    if (x === 0 || y === 0 || x === nx - 1 || y === ny - 1 || i < sz || i >= sz * (nz - 1)) visit(i);
  }
  while (top) {
    const i = stack[--top], x = i % nx, y = Math.floor(i / nx) % ny;
    if (x > 0) visit(i - 1);
    if (x < nx - 1) visit(i + 1);
    if (y > 0) visit(i - nx);
    if (y < ny - 1) visit(i + nx);
    if (i >= sz) visit(i - sz);
    if (i < sz * (nz - 1)) visit(i + sz);
  }
  for (let i = 0; i < seen.length; i++) seen[i] ^= 1;
  return seen;
}

function blockMean(fine: Mask, f: Dims, d: Dims, SUB: number): Float32Array {
  const out = new Float32Array(d[0] * d[1] * d[2]);
  for (let z = 0, i = 0; z < f[2]; z++)
    for (let y = 0; y < f[1]; y++)
      for (let x = 0; x < f[0]; x++, i++) if (fine[i]) out[at(d, (x / SUB) | 0, (y / SUB) | 0, (z / SUB) | 0)]++;
  for (let i = 0; i < out.length; i++) out[i] /= SUB ** 3;
  return out;
}

/** Put back features thinner than about half a cell (legs, antennas, sheets). */
function rescueThin(filled: Mask, frac: Float32Array, d: Dims): Mask {
  const cand = filled.map((f, i) => +(!f && frac[i] >= 0.06));
  const near = dilate(filled, d), out = Uint8Array.from(filled);
  for (let i = 0; i < out.length; i++) {
    if (!cand[i] || near[i]) continue;
    // Keep only the cells that carry the feature, not its blurred edge.
    const [x, y, z] = coords(d, i);
    if (SIX.every(([a, b, c]) => !within(d, x + a, y + b, z + c) || frac[i] >= 0.75 * frac[at(d, x + a, y + b, z + c)])) out[i] = 1;
  }
  // Reconnect every loose piece to the rest through candidate cells, smallest first.
  // This also catches a ball on a thin rod, where the ball is filled but the rod is not.
  const stuck = new Set<string>();
  for (;;) {
    const { labels, sizes } = label(out, d);
    if (sizes.length < 3) return out;
    const first = new Map<number, number>();
    labels.forEach((l, i) => { if (l && !first.has(l)) first.set(l, i); });
    const order = [...first.keys()].sort((a, b) => sizes[a] - sizes[b] || first.get(a)! - first.get(b)!).slice(0, -1);
    let joined = false;
    for (const l of order) {
      const key = `${sizes[l]}@${first.get(l)}`;
      if (stuck.has(key)) continue;
      const path = pathThrough(labels, l, out, cand, frac, d);
      if (path) {
        for (const i of path) out[i] = 1;
        joined = true;
        break;
      }
      stuck.add(key);
    }
    if (!joined) return out;
  }
}

/** Cheapest path of candidate cells from one piece to any other, preferring cells the mesh fills more. */
function pathThrough(labels: Int32Array, from: number, out: Mask, cand: Mask, frac: Float32Array, d: Dims): number[] | null {
  const dist = new Map<number, number>(), prev = new Map<number, number>(), heap = new MinHeap();
  labels.forEach((l, i) => { if (l === from) { dist.set(i, 0); heap.push(0, i); } });
  while (heap.size) {
    const [dc, i] = heap.pop();
    if (dc > dist.get(i)!) continue;
    if (out[i] && labels[i] !== from) {
      const path: number[] = [];
      for (let c = i; prev.has(c); c = prev.get(c)!) path.push(c);
      return path;
    }
    const [x, y, z] = coords(d, i);
    for (const [a, b, c] of SIX) {
      if (!within(d, x + a, y + b, z + c)) continue;
      const j = at(d, x + a, y + b, z + c), goal = out[j] && labels[j] !== from;
      if (!cand[j] && !goal) continue;
      const nd = dc + 1 + (goal ? 0 : 1 - frac[j]);
      if (nd < (dist.get(j) ?? Infinity)) { dist.set(j, nd); prev.set(j, i); heap.push(nd, j); }
    }
  }
  return null;
}

const RATIO = BRICK_MM / STUD_MM;
/** Neighbor offsets within reach of a point in the center cell. */
const REACH = Array.from({ length: 125 }, (_, i) => [(i % 5) - 2, (Math.floor(i / 5) % 5) - 2, Math.floor(i / 25) - 2] as const);

/** Median CIELAB of the samples nearest to each visible cell, then the nearest brick color. */
function colorCells(filled: Mask, d: Dims, s: Samples, shift: Triple, palette: Palette, mirror?: Mirror, ramp?: Uint8Array): Int16Array {
  // A sloped cell does not hide its neighbors the way a full one does, so for this it counts as open. It is visible itself.
  const surf = exposed(ramp ? filled.map((f, i) => f & +!ramp[i]) : filled, d), cells: number[] = [], slot = new Int32Array(filled.length).fill(-1);
  ramp?.forEach((code, i) => { if (code) surf[i] = 1; });
  surf.forEach((v, i) => { if (v) { slot[i] = cells.length; cells.push(i); } });
  const owner = new Int32Array(s.n).fill(-1), start = new Int32Array(cells.length + 1);
  for (let i = 0; i < s.n; i++) {
    const px = s.points[3 * i] - shift[0], py = s.points[3 * i + 1] - shift[1], pz = s.points[3 * i + 2] - shift[2];
    const x = Math.floor(px), y = Math.floor(py), z = Math.floor(pz);
    // A point inside a visible cell belongs to it. Otherwise take the nearest visible cell within 1.5 studs.
    if (within(d, x, y, z)) owner[i] = slot[at(d, x, y, z)];
    if (owner[i] < 0) {
      let best = 1.5 * 1.5;
      for (const [a, b, c] of REACH) {
        if (!within(d, x + a, y + b, z + c)) continue;
        const k = slot[at(d, x + a, y + b, z + c)];
        if (k < 0) continue;
        const q = (x + a + 0.5 - px) ** 2 + (y + b + 0.5 - py) ** 2 + ((z + c + 0.5 - pz) * RATIO) ** 2;
        if (q < best) { best = q; owner[i] = k; }
      }
    }
    if (owner[i] >= 0) start[owner[i] + 1]++;
  }
  for (let k = 0; k < cells.length; k++) start[k + 1] += start[k];
  const med = Array.from(cells, (): Triple => [0, 0, 0]), sorted = new Float32Array(start[cells.length]);
  for (let ch = 0; ch < 3; ch++) {
    const fill = start.slice();
    for (let i = 0; i < s.n; i++) if (owner[i] >= 0) sorted[fill[owner[i]]++] = s.lab[3 * i + ch];
    for (let k = 0; k < cells.length; k++) {
      const v = sorted.subarray(start[k], start[k + 1]).sort();
      if (v.length) med[k][ch] = (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2;
    }
  }
  const out = new Int16Array(filled.length).fill(EMPTY);
  filled.forEach((f, i) => { if (f) out[i] = FREE; });
  const has = Uint8Array.from(cells, (_, k) => +(start[k + 1] > start[k]));
  if (mirror)
    cells.forEach((c, k) => {
      // Both cells of a mirrored pair get the color in between, unless they really differ (a logo on one side).
      const [x, y, z] = coords(d, c), tx = mirror.axis === 0 ? mirror.sum - x : x, ty = mirror.axis === 1 ? mirror.sum - y : y;
      const j = within(d, tx, ty, z) ? slot[at(d, tx, ty, z)] : -1;
      if (j <= k || (!has[k] && !has[j])) return;
      if (!has[k]) med[k] = [...med[j]];
      else if (!has[j]) med[j] = [...med[k]];
      else if (Math.hypot(med[k][0] - med[j][0], med[k][1] - med[j][1], med[k][2] - med[j][2]) < MIRROR_COLOR)
        med[k] = med[j] = [(med[k][0] + med[j][0]) / 2, (med[k][1] + med[j][1]) / 2, (med[k][2] + med[j][2]) / 2];
      has[k] = has[j] = 1;
    });
  const any = has.includes(1), reach = Math.max(...d);
  cells.forEach((c, k) => {
    let from = k;
    if (!has[k] && any) { // no surface nearby, copy the closest cell that has a color
      const [x, y, z] = coords(d, c);
      let best = Infinity;
      // Look in growing boxes around the cell. A box of r cells holds everything closer than r, so the search can stop there.
      for (let r = 1; r * r <= best && r <= reach; r++)
        for (let e = z - r; e <= z + r; e++)
          for (let b = y - r; b <= y + r; b++) {
            const shell = Math.abs(e - z) === r || Math.abs(b - y) === r; // inside the box only its two faces along x are new
            for (let a = x - r; a <= x + r; a += shell ? 1 : 2 * r) {
              if (!within(d, a, b, e)) continue;
              const j = slot[at(d, a, b, e)];
              if (j < 0 || !has[j]) continue;
              const q = (a - x) ** 2 + (b - y) ** 2 + ((e - z) * RATIO) ** 2;
              if (q < best || (q === best && j < from)) { best = q; from = j; }
            }
          }
    }
    out[c] = palette.nearest(...med[from]);
  });
  return out;
}

/** Give a cell whose color no neighbor shares the most common color around it. */
function despeckle(color: Int16Array, d: Dims): void {
  const before = color.slice(), tally = new Map<number, number>();
  for (let i = 0; i < color.length; i++) {
    if (before[i] < 0) continue;
    tally.clear();
    const [x, y, z] = coords(d, i);
    for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      if ((!a && !b && !c) || !within(d, x + a, y + b, z + c)) continue;
      const v = before[at(d, x + a, y + b, z + c)];
      if (v >= 0) tally.set(v, (tally.get(v) ?? 0) + 1);
    }
    if (tally.size && !tally.has(before[i])) color[i] = [...tally].sort((p, q) => q[1] - p[1] || p[0] - q[0])[0][0];
  }
}

export interface VoxelOptions {
  up?: Up; yaw?: number;
  /** Look for a mirror plane and make both halves equal. */
  symmetry?: boolean;
  /** Mark cells for slope parts and round bricks. */
  slopes?: boolean;
}

/** Mirrored cells whose colors are closer than this (CIELAB distance) get the same color. */
const MIRROR_COLOR = 25;
/** Below this likeness of the two halves (0 to 1) a model is left as it is. */
const MIRROR_MATCH = 0.8;
/** A cell with less of its floor area covered than this has open corners, as under a round column. With 2 to 4 samples per side, a quarter circle covers 0.75 to 0.89. */
const ROUND_COVER = 0.9;
/** A cell this full fits a slope part (58% full) better than an empty or a full cell. */
const SLOPE_FILL = [0.29, 0.79] as const;
/** The cell diagonally across a corner slope is a third full on a pyramid. With less than this in it, there is no corner there. */
const CORNER_FILL = 0.08;

/**
 * Where a mirror plane across one axis fits the surface best, from a blurred histogram of the surface points.
 * at: in cells. score: 1 when both sides are the same.
 */
function findMirror(s: Samples, dims: Dims, axis: 0 | 1): { at: number; score: number } {
  const Q = Math.max(dims[axis], 1) > 128 ? 2 : 4, nb = dims[axis] * Q, block = Math.max(1, Math.round(Math.max(...dims) / 24));
  const u = 1 - axis, nu = Math.ceil(dims[u] / block), nv = Math.ceil(dims[2] / block), slab = nu * nv;
  const raw = new Float32Array(nb * slab);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 3 * s.n; i += 3) {
    const a = s.points[i + axis];
    lo = Math.min(lo, a); hi = Math.max(hi, a);
    const b = Math.min(Math.max(Math.floor(a * Q), 0), nb - 1);
    const c = Math.min(Math.max(Math.floor(s.points[i + u] / block), 0), nu - 1), e = Math.min(Math.max(Math.floor(s.points[i + 2] / block), 0), nv - 1);
    raw[b * slab + c + nu * e]++;
  }
  // Blur along the axis, so that a surface that sits a little further out on one side still counts as the same.
  const h = new Float32Array(raw.length);
  for (let b = 0; b < nb; b++)
    for (let k = -Q; k <= Q; k++) {
      if (b + k < 0 || b + k >= nb) continue;
      const w = Q + 1 - Math.abs(k);
      for (let j = 0; j < slab; j++) h[b * slab + j] += w * raw[(b + k) * slab + j];
    }
  /** Likeness for a plane at k half-bins. */
  const score = (k: number) => {
    let both = 0, any = 0;
    for (let b = 0; b < nb; b++) {
      const t = k - 1 - b, twin = t >= 0 && t < nb;
      if (twin && t < b) continue; // every pair once
      for (let j = 0; j < slab; j++) {
        const p = h[b * slab + j], q = twin ? h[t * slab + j] : 0;
        both += Math.min(p, q); any += Math.max(p, q);
      }
    }
    return any ? both / any : 0;
  };
  const mid = (lo + hi) * Q, reach = 0.15 * (hi - lo) * 2 * Q; // in half-bins
  let best = Math.round(mid), top = -1;
  for (let k = Math.ceil(mid - reach); k <= mid + reach; k++) {
    const v = score(k);
    if (v > top) { top = v; best = k; }
  }
  // The top of a parabola through the best and its two neighbors.
  const l = score(best - 1), r = score(best + 1), bend = l - 2 * top + r;
  return { at: (best + (bend < 0 ? (0.5 * (l - r)) / bend : 0)) / (2 * Q), score: top };
}

/**
 * Which cells may be made equal to their mirror image: all, except where one side really has
 * something that the other has not. That is a cell with no material at all near its mirror
 * image (an antenna on one side), a spot where the two sides differ by more than half a
 * cell over at least 2 x 2 x 2 cells (an arm that is up on one side and down on the other),
 * or a detail one cell thick whose mirror image is empty (a knob on one side).
 * A surface that sits a little further out on one side is not such a difference.
 */
function mirrorable(frac: Float32Array, touched: Float32Array, d: Dims, twin: (i: number) => number): Mask {
  const some = Uint8Array.from(touched, (v) => +(v > 0)), near = dilate(some, d), differ = new Uint8Array(frac.length), out = new Uint8Array(frac.length).fill(1);
  for (let i = 0; i < frac.length; i++) {
    const j = twin(i);
    differ[i] = +(Math.abs(frac[i] - frac[j]) >= 0.5);
    if (some[i] && !near[j]) out[i] = out[j] = 0;
  }
  const [nx, ny, nz] = d, block = [0, 1, nx, nx + 1].flatMap((o) => [o, o + nx * ny]);
  const half = (x: number, y: number, z: number) => within(d, x, y, z) && frac[at(d, x, y, z)] >= 0.5;
  for (let i = 0; i < frac.length; i++) {
    const j = twin(i), apart = Math.abs(j - i);
    // Two cells on either side of the mirror itself are one detail in the middle, not a detail on one side.
    if (frac[i] < 0.5 || some[j] || apart === 1 || apart === nx) continue;
    const [x, y, z] = coords(d, i);
    if ((!half(x - 1, y, z) && !half(x + 1, y, z)) || (!half(x, y - 1, z) && !half(x, y + 1, z)) || (!half(x, y, z - 1) && !half(x, y, z + 1))) out[i] = out[j] = 0;
  }
  for (let z = 0; z + 1 < nz; z++)
    for (let y = 0; y + 1 < ny; y++)
      for (let x = 0; x + 1 < nx; x++) {
        const i = at(d, x, y, z);
        if (block.every((o) => differ[i + o])) for (const o of block) out[i + o] = 0;
      }
  return out;
}

/** Fill of the lower and upper half of a cell, then of its halves toward -x, +x, -y, +y. Each 0 to 1. */
function halves(solid: Uint8Array, fine: Dims, SUB: number, x: number, y: number, z: number, out: Float32Array): void {
  const h = SUB >> 1, per = h * SUB * SUB;
  out.fill(0);
  for (let c = 0; c < SUB; c++)
    for (let b = 0; b < SUB; b++)
      for (let a = 0; a < SUB; a++) {
        if (!(solid[at(fine, x * SUB + a, y * SUB + b, z * SUB + c)] & 1)) continue;
        if (c < h) out[0]++; else if (c >= SUB - h) out[1]++;
        if (a < h) out[2]++; else if (a >= SUB - h) out[3]++;
        if (b < h) out[4]++; else if (b >= SUB - h) out[5]++;
      }
  for (let k = 0; k < 6; k++) out[k] /= per;
}

/** The share of a cell's floor area that has something solid above it, 0 to 1. A round column leaves the corners of its cells open, a square one does not. */
function covered(solid: Uint8Array, fine: Dims, SUB: number, x: number, y: number, z: number): number {
  let n = 0;
  for (let b = 0; b < SUB; b++)
    for (let a = 0; a < SUB; a++)
      for (let c = 0; c < SUB; c++)
        if (solid[at(fine, x * SUB + a, y * SUB + b, z * SUB + c)] & 1) { n++; break; }
  return n / (SUB * SUB);
}

/**
 * Cells that become the sloped side of a slope part. Such a cell is about half full, its full
 * half is at the bottom (or at the top, for an upside-down slope), it has a full cell on one
 * side to share the part with, and a full cell below (above) to sit on.
 * Returns the code per cell and marks those cells as filled.
 */
function findSlopes(filled: Mask, frac: Float32Array, d: Dims, stats: (i: number, out: Float32Array) => void): Uint8Array {
  const [nx, ny, nz] = d, area = nx * ny, ramp = new Uint8Array(filled.length);
  const cand = new Uint8Array(filled.length), st = new Float32Array(6);
  const lean = new Map<number, [number, number]>(); // candidate cell to how much fuller its -x and -y halves are
  for (let i = 0; i < filled.length; i++) {
    if (frac[i] < SLOPE_FILL[0] || frac[i] > SLOPE_FILL[1]) continue;
    stats(i, st);
    if (Math.abs(st[0] - st[1]) < 0.25) continue;
    cand[i] = st[0] > st[1] ? 1 : 2;
    lean.set(i, [st[2] - st[3], st[4] - st[5]]);
  }
  const used = new Uint8Array(filled.length); // full cells that already share a part with a sloped one
  const full = (i: number) => filled[i] === 1 && !cand[i] && !ramp[i];
  const STEP = [1, nx, -1, -nx], ORDER = [0, 2, 1, 3];
  const layer = (z: number, kind: 1 | 2) => {
    const picks = new Map<number, { cell: number; dir: number; fit: number }>(); // by the full cell they need
    const wants = new Map<number, { cell: number; dir: number }[]>(), asked = new Set<number>(); // every sloped cell that could use that full cell
    /** A slope sits on a full cell with nothing above it. An upside-down one hangs under a full cell with nothing below it. */
    const sits = (c: number) => (kind === 1 ? (z === 0 || full(c - area)) && (z === nz - 1 || !filled[c + area]) : z < nz - 1 && full(c + area) && z > 0 && !filled[c - area] && !ramp[c - area]);
    for (let c = z * area; c < (z + 1) * area; c++) {
      if (cand[c] !== kind || !sits(c)) continue;
      const x = c % nx, y = ((c - x) / nx) % ny;
      const [lx, ly] = lean.get(c)!;
      // A real slant: a flat top that ends halfway up a cell leans to no side. A gentle one on top is left to the small slopes, underneath there is only this part.
      let dir = -1, most = kind === 1 ? STEEP : 0.25;
      for (const k of ORDER) {
        const hx = x - DIRS[k][0], hy = y - DIRS[k][1], ox = x + DIRS[k][0], oy = y + DIRS[k][1];
        if (hx < 0 || hy < 0 || hx >= nx || hy >= ny || !full(c - STEP[k]) || used[c - STEP[k]]) continue;
        if (ox >= 0 && oy >= 0 && ox < nx && oy < ny && full(c + STEP[k])) continue; // a groove, not a slope
        const g = k === 0 ? lx : k === 2 ? -lx : k === 1 ? ly : -ly;
        if (g >= most && (g > most || dir < 0)) { most = g; dir = k; }
      }
      if (dir < 0) continue;
      // Two sloped cells cannot share one full cell. The better fit wins, then the one that faces along x.
      // Opposite ones that fit equally well both lose, so that a mirrored model stays mirrored.
      const h = c - STEP[dir], fit = Math.abs(frac[c] - 0.58), old = picks.get(h);
      if (!wants.has(h)) wants.set(h, []);
      wants.get(h)!.push({ cell: c, dir });
      asked.add(c);
      if (!old || fit < old.fit || (fit === old.fit && dir % 2 < old.dir % 2)) picks.set(h, { cell: c, dir, fit });
      else if (fit === old.fit && dir % 2 === old.dir % 2) old.cell = -1;
    }
    // A full cell with exactly two sloped neighbors, around a corner from each other, is the corner of a roof: one corner part
    // takes those three cells and the one diagonally across, when that one is neither full nor needed elsewhere.
    for (const [h, list] of wants) {
      if (list.length !== 2 || (list[0].dir + list[1].dir) % 2 === 0) continue;
      const [p, q] = (list[0].dir + 1) % 4 === list[1].dir ? list : [list[1], list[0]], across = h + STEP[p.dir] + STEP[q.dir];
      if (full(across) || ramp[across] || used[across] || asked.has(across) || (cand[across] && cand[across] !== kind) || frac[across] < CORNER_FILL || !sits(across)) continue;
      picks.delete(h);
      ramp[p.cell] = (kind === 1 ? 1 : 5) + p.dir;
      ramp[q.cell] = (kind === 1 ? 1 : 5) + q.dir;
      ramp[across] = (kind === 1 ? 13 : 17) + p.dir;
      used[h] = 1;
    }
    for (const [h, { cell, dir }] of picks) if (cell >= 0) { ramp[cell] = (kind === 1 ? 1 : 5) + dir; used[h] = 1; }
    for (let c = z * area; c < (z + 1) * area; c++) if (cand[c] === kind) cand[c] = 0; // the rest stay full or empty
  };
  for (let z = 0; z < nz; z++) layer(z, 1);
  for (let z = nz - 1; z >= 0; z--) layer(z, 2);
  for (let i = 0; i < ramp.length; i++) if (ramp[i]) filled[i] = 1;
  return ramp;
}


/**
 * How much fuller the high half of a cell is than its low half tells how steep the surface is there. A slant of a third of a brick
 * per stud gives 0.17: plates in steps. A small slope fits 0.27, a slope of 45 degrees 0.5. So from CHEESE_LEAN a top gets a
 * small slope instead of plates, and from STEEP a cell gets a slope of 45 degrees.
 */
const CHEESE_LEAN = 0.2, STEEP = 0.3;

/**
 * Tops in thirds of a brick. Where a column of cells ends between two cell borders, its top becomes plates
 * instead of a whole brick: two plates in the top cell when the mesh fills about two thirds of it, and one
 * plate in the cell above when the mesh reaches about a third into that. Where such a top leans to one side
 * it becomes a small slope instead. Only on a whole cell with a stud, and only where nothing is above.
 * Returns the plates per cell (0, 1 or 2), adds the small slopes to ramp as 9 + direction, and marks new cells as filled.
 */
function findTops(filled: Mask, frac: Float32Array, d: Dims, ramp: Uint8Array, stats: (i: number, out: Float32Array) => void): Uint8Array {
  const [nx, ny, nz] = d, area = nx * ny, plates = new Uint8Array(filled.length), st = new Float32Array(6), STEP = [1, nx, -1, -nx];
  // The full cell of a slope part stays whole.
  const shared = new Uint8Array(filled.length);
  ramp.forEach((code, i) => { if (code && code <= 8) shared[i - STEP[(code - 1) % 4]] = 1; });
  const was = filled.slice();
  const whole = (i: number) => was[i] === 1 && !ramp[i] && frac[i] >= 0.9; // it will carry a stud
  for (let c = 0; c < was.length; c++) {
    const z = Math.floor(c / area), up = c + area;
    if (!was[c] || ramp[c] || (z + 1 < nz && was[up])) continue; // not the top of a column
    const above = z + 1 < nz ? frac[up] : 0;
    let cell: number, n: 1 | 2;
    if (above >= 1 / 6) {
      if (above >= 0.5 || !whole(c) || (z + 2 < nz && was[up + area])) continue;
      cell = up; n = 1;
    } else {
      if (frac[c] + above >= 5 / 6 || frac[c] < 0.5 || z === 0 || !whole(c - area) || shared[c]) continue;
      cell = c; n = 2;
    }
    stats(cell, st);
    // Under a top the material lies at the bottom of the cell. A wall that passes through fills the lower and the upper half alike.
    if (n === 1 ? st[0] < 1 / 3 || st[1] > st[0] / 3 : st[0] < 0.9 || st[1] > 2 / 3) continue;
    const lx = st[2] - st[3], ly = st[4] - st[5];
    if (Math.max(Math.abs(lx), Math.abs(ly)) >= CHEESE_LEAN && (n === 1 || frac[cell] < 0.7))
      ramp[cell] = 9 + (Math.abs(lx) >= Math.abs(ly) ? (lx > 0 ? 0 : 2) : ly > 0 ? 1 : 3);
    else plates[cell] = n;
    filled[cell] = 1;
  }
  return plates;
}

/** size is the longest side of the model, in studs (1 stud = 8 mm), on any axis. */
export function voxelize(mesh: Mesh, size: number, palette: Palette, { up = "auto", yaw = 0, symmetry = true, slopes = true }: VoxelOptions = {}): VoxelModel {
  if (!(size >= 4 && size <= MAX_SIZE)) throw new PipelineError(`Target size must be between 4 and ${MAX_SIZE} studs.`);
  const SUB = subdivisions(size);
  const warnings: string[] = [];
  const turn = TO_Z[up === "auto" ? (mesh.yUp ? "y" : "z") : up]; // glTF defines +Y as up
  const a = (yaw * Math.PI) / 180;
  const r = multiply([[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]], turn);
  const R: Matrix = [...r.map((row) => [...row, 0]), [0, 0, 0, 1]];
  const { lo, hi } = bounds(transform(mesh, R));
  const ext = lo.map((v, i) => hi[i] - v), longest = Math.max(...ext);
  if (!Number.isFinite(longest) || longest <= 0) throw new PipelineError("The mesh has no size, so it cannot be scaled.");
  /** Scale and place the mesh on the grid. With a plane (in mesh units along its axis), that plane lands in the middle, on a cell border. */
  const frame = (plane?: { axis: 0 | 1; at: number }) => {
    let k = [STUD_MM, STUD_MM, BRICK_MM].map((mm) => (size * STUD_MM) / longest / mm); // mesh units to cells
    for (let pass = 0; ; pass++) {
      const dims = ext.map((e, i) => Math.max(Math.ceil(e * k[i] - 1e-6), 1)) as Triple;
      const offset = dims.map((n, i) => (i === 2 ? 0 : (n - ext[i] * k[i]) / 2) - lo[i] * k[i]); // z rests on the ground
      if (plane) {
        const { axis, at: where } = plane, half = Math.max(where - lo[axis], hi[axis] - where) * k[axis], m = Math.max(Math.ceil(half - 1e-6), 1);
        if (2 * m > size && pass === 0) { k = k.map((v) => (v * Math.floor(size / 2)) / half); continue; } // shrink a little, so that it still fits
        dims[axis] = 2 * m;
        offset[axis] = m - where * k[axis];
      }
      return { k, dims, offset, M: multiply([[k[0], 0, 0, offset[0]], [0, k[1], 0, offset[1]], [0, 0, k[2], offset[2]], [0, 0, 0, 1]], R) };
    }
  };
  let f = frame();
  // 10 samples per unit of fine-cell area, SUB^2 of those per cell face.
  const samples = sampleSurface(transform(mesh, f.M), 10 * SUB * SUB);
  let axis: 0 | 1 | undefined;
  if (symmetry && size >= 8) {
    const found = ([0, 1] as const).map((ax) => ({ ax, ...findMirror(samples, f.dims, ax) })).sort((p, q) => q.score - p.score || p.ax - q.ax)[0];
    if (found.score >= MIRROR_MATCH - 0.25) { // a loose first test, the real one follows on the solid cells
      axis = found.ax;
      const before = f;
      f = frame({ axis, at: (found.at - before.offset[axis]) / before.k[axis] });
      for (let i = 0; i < 3 * samples.n; i++) samples.points[i] = (samples.points[i] - before.offset[i % 3]) * (f.k[i % 3] / before.k[i % 3]) + f.offset[i % 3];
    }
  }
  const { dims, M } = f, gridMesh = transform(mesh, M);

  const fine = dims.map((n) => n * SUB) as Triple;
  const votes = new Int8Array(fine[0] * fine[1] * fine[2]);
  for (let ax = 0; ax < 3; ax++) vote(gridMesh, fine, ax, votes, SUB);
  const solid = new Uint8Array(votes.length), surface = new Uint8Array(votes.length);
  for (let i = 0; i < solid.length; i++) solid[i] = +(votes[i] > 0);
  const cut = (v: number, n: number) => Math.min(Math.max(Math.floor(v * SUB), 0), n - 1);
  for (let i = 0; i < 3 * samples.n; i += 3)
    surface[at(fine, cut(samples.points[i], fine[0]), cut(samples.points[i + 1], fine[1]), cut(samples.points[i + 2], fine[2]))] = 1;
  const enclosed = enclosedBy(surface, fine);
  let added = 0, total = 0;
  for (let i = 0; i < solid.length; i++) {
    if (enclosed[i] && !solid[i]) { added++; solid[i] = 1; }
    total += solid[i];
  }
  if (added > 0.05 * Math.max(total, 1))
    warnings.push("The mesh has internal cavities or holes. Enclosed spaces were filled to make it solid.");

  const frac = blockMean(solid, fine, dims, SUB);
  for (let i = 0; i < solid.length; i++) solid[i] |= surface[i] << 1; // bit 0 stays the inside, bit 1 is the surface
  const touched = blockMean(solid, fine, dims, SUB); // also counts cells that the surface only passes through
  // The mirror image of every cell, and whether the two may be made equal.
  const step = axis === 1 ? dims[0] : 1, n = axis === undefined ? 0 : dims[axis];
  const twin = (i: number) => i + (n - 1 - 2 * (Math.floor(i / step) % n)) * step;
  let alike: Mask | undefined, match = 0;
  if (axis !== undefined) {
    let both = 0, any = 0;
    for (let i = 0; i < frac.length; i++) {
      const j = twin(i);
      both += Math.min(frac[i], frac[j]); any += Math.max(frac[i], frac[j]);
    }
    match = any ? both / any : 0;
    if (match < MIRROR_MATCH) axis = undefined;
    else alike = mirrorable(frac, touched, dims, twin);
  }
  // Give every pair of alike cells the value in between.
  if (alike) for (let i = 0; i < frac.length; i++) { const j = twin(i); if (j > i && alike[i]) frac[i] = frac[j] = (frac[i] + frac[j]) / 2; }
  const half = Uint8Array.from(frac, (v) => +(v >= 0.5));
  // For thin features the same, but only where the mesh is present on both sides: a thin detail on one side must not get a ghost on the other.
  const thin = touched.slice();
  if (alike) for (let i = 0; i < thin.length; i++) { const j = twin(i); if (j > i && alike[i] && touched[i] > 0 && touched[j] > 0) thin[i] = thin[j] = (touched[i] + touched[j]) / 2; }
  const filled = rescueThin(half, thin, dims);
  if (alike) for (let i = 0; i < filled.length; i++) if (alike[i] && filled[twin(i)] && (half[i] || touched[i] > 0)) filled[i] = 1;
  if (!count(filled)) throw new PipelineError("Nothing solid was left after voxelizing. Try a larger size.");

  const { labels, sizes } = label(filled, dims);
  const limit = Math.max(3, 0.002 * Math.max(...sizes));
  const small = sizes.map((v, l) => l > 0 && v < limit);
  if (small.includes(true)) {
    const lost = small.filter(Boolean).length, cells = sizes.reduce((sum, v, l) => sum + (small[l] ? v : 0), 0);
    for (let i = 0; i < filled.length; i++) if (small[labels[i]]) filled[i] = 0;
    warnings.push(`Removed ${lost} tiny loose ${lost === 1 ? "fragment" : "fragments"} (${cells} ${cells === 1 ? "cell" : "cells"} in total).`);
  }

  let ramp: Uint8Array | undefined, soft: Mask | undefined, plates: Uint8Array | undefined;
  if (slopes) {
    const mine = new Float32Array(6), other = new Float32Array(6), flip = axis === 0 ? [0, 1, 3, 2, 4, 5] : [0, 1, 2, 3, 5, 4];
    const stats = (i: number, out: Float32Array) => {
      const [x, y, z] = coords(dims, i);
      halves(solid, fine, SUB, x, y, z, alike?.[i] ? mine : out);
      if (!alike?.[i]) return;
      const [tx, ty] = coords(dims, twin(i));
      halves(solid, fine, SUB, tx, ty, z, other);
      for (let q = 0; q < 6; q++) out[q] = (mine[q] + other[flip[q]]) / 2;
    };
    ramp = findSlopes(filled, frac, dims, stats);
    plates = findTops(filled, frac, dims, ramp, stats);
    const cover = (i: number) => { const [x, y, z] = coords(dims, i); return covered(solid, fine, SUB, x, y, z); };
    soft = Uint8Array.from(filled, (v, i) => +(v === 1 && !ramp![i] && (alike?.[i] ? (cover(i) + cover(twin(i))) / 2 : cover(i)) < ROUND_COVER));
  }

  // Crop to what is filled.
  const min: Triple = [Infinity, Infinity, Infinity], max: Triple = [-1, -1, -1];
  filled.forEach((v, i) => {
    if (v) coords(dims, i).forEach((c, q) => { min[q] = Math.min(min[q], c); max[q] = Math.max(max[q], c); });
  });
  const box = max.map((v, q) => v - min[q] + 1) as Triple;
  const crop = <T extends Uint8Array>(src: T): T => {
    const out = new Uint8Array(cellCount(box)) as T;
    for (let i = 0; i < out.length; i++) {
      const [x, y, z] = coords(box, i);
      out[i] = src[at(dims, x + min[0], y + min[1], z + min[2])];
    }
    return out;
  };
  const cropped = crop(filled);
  const mirror = axis === undefined ? undefined : { axis, sum: dims[axis] - 1 - 2 * min[axis], match };
  ramp &&= crop(ramp);
  plates &&= crop(plates);
  // Plates and small slopes are lower than a cell, so they hide their neighbors no better than a sloped cell does.
  const color = colorCells(cropped, box, samples, min, palette, mirror, ramp && plates ? ramp.map((code, i) => code || plates![i]) : ramp);
  despeckle(color, box);
  // A slope part has one color, that of its sloped face: the full cell behind it shows much less.
  ramp?.forEach((code, i) => {
    if (code && code <= 8) color[i - DIRS[(code - 1) % 4][0] - DIRS[(code - 1) % 4][1] * box[0]] = color[i];
  });
  // A corner slope takes the color of its diagonal cell, which is the same seen in a mirror.
  ramp?.forEach((code, i) => {
    if (code < 13) return;
    const a = DIRS[(code - 13) % 4], b = DIRS[(code - 12) % 4], one = a[0] + a[1] * box[0], other = b[0] + b[1] * box[0];
    color[i - one] = color[i - other] = color[i - one - other] = color[i];
  });
  const T: Matrix = [[1, 0, 0, -min[0]], [0, 1, 0, -min[1]], [0, 0, 1, -min[2]], [0, 0, 0, 1]];
  return { dims: box, filled: cropped, color, meshToGrid: multiply(T, M), warnings, ramp, plates, soft: soft && crop(soft), mirror };
}
