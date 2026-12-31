/**
 * Stage 2: mesh to solid, colored voxels.
 *
 * Occupancy is computed on a grid a few times finer in each axis (see subdivisions). A fine point is inside
 * when signed ray crossings along at least two of three axes agree. Rays that do not close
 * (holes in the mesh) abstain. Regions fully enclosed by surface are filled as well, so the
 * result is solid. A cell is filled when half of it is inside, and thin features that this
 * would erase are put back.
 */
import { PipelineError } from "./errors.ts";
import { at, cellCount, coords, count, dilate, type Dims, exposed, inside as within, label, type Mask, MinHeap, SIX } from "./grid.ts";
import { bounds, colorAt, type Matrix, type Mesh, multiply, transform } from "./mesh.ts";
import { MAX_SIZE } from "./options.ts";
import { linearToLab, type Palette, type Triple } from "./palette.ts";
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

export interface VoxelModel {
  dims: Dims;
  filled: Mask;
  color: Int16Array;     // palette index, EMPTY or FREE
  meshToGrid: Matrix;    // input mesh coordinates to grid cells
  warnings: string[];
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
function colorCells(filled: Mask, d: Dims, s: Samples, shift: Triple, palette: Palette): Int16Array {
  const surf = exposed(filled, d), cells: number[] = [], slot = new Int32Array(filled.length).fill(-1);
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
  const known = cells.map((_, k) => k).filter((k) => start[k + 1] > start[k]);
  cells.forEach((c, k) => {
    let from = k;
    if (start[k + 1] === start[k]) { // no surface nearby, copy the closest cell that has a color
      const [x, y, z] = coords(d, c);
      let best = Infinity;
      for (const j of known) {
        const [a, b, e] = coords(d, cells[j]), q = (a - x) ** 2 + (b - y) ** 2 + ((e - z) * RATIO) ** 2;
        if (q < best) { best = q; from = j; }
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

export interface VoxelOptions { up?: Up; yaw?: number }

/** size is the longest side of the model, in studs (1 stud = 8 mm), on any axis. */
export function voxelize(mesh: Mesh, size: number, palette: Palette, { up = "auto", yaw = 0 }: VoxelOptions = {}): VoxelModel {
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
  const k = [STUD_MM, STUD_MM, BRICK_MM].map((mm) => (size * STUD_MM) / longest / mm); // mesh units to cells
  const dims = ext.map((e, i) => Math.max(Math.ceil(e * k[i] - 1e-6), 1)) as Triple;
  const offset = dims.map((n, i) => (i === 2 ? 0 : (n - ext[i] * k[i]) / 2) - lo[i] * k[i]); // z rests on the ground
  const M = multiply([[k[0], 0, 0, offset[0]], [0, k[1], 0, offset[1]], [0, 0, k[2], offset[2]], [0, 0, 0, 1]], R);
  const gridMesh = transform(mesh, M);

  const fine = dims.map((n) => n * SUB) as Triple;
  const votes = new Int8Array(fine[0] * fine[1] * fine[2]);
  for (let axis = 0; axis < 3; axis++) vote(gridMesh, fine, axis, votes, SUB);
  const solid = new Uint8Array(votes.length), surface = new Uint8Array(votes.length);
  for (let i = 0; i < solid.length; i++) solid[i] = +(votes[i] > 0);
  // 10 samples per unit of fine-cell area, SUB^2 of those per cell face.
  const samples = sampleSurface(gridMesh, 10 * SUB * SUB);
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

  const half = Uint8Array.from(blockMean(solid, fine, dims, SUB), (f) => +(f >= 0.5));
  for (let i = 0; i < solid.length; i++) solid[i] |= surface[i];
  const filled = rescueThin(half, blockMean(solid, fine, dims, SUB), dims);
  if (!count(filled)) throw new PipelineError("Nothing solid was left after voxelizing. Try a larger size.");

  const { labels, sizes } = label(filled, dims);
  const limit = Math.max(3, 0.002 * Math.max(...sizes));
  const small = sizes.map((n, l) => l > 0 && n < limit);
  if (small.includes(true)) {
    const n = small.filter(Boolean).length, cells = sizes.reduce((s, v, l) => s + (small[l] ? v : 0), 0);
    for (let i = 0; i < filled.length; i++) if (small[labels[i]]) filled[i] = 0;
    warnings.push(`Removed ${n} tiny loose ${n === 1 ? "fragment" : "fragments"} (${cells} ${cells === 1 ? "cell" : "cells"} in total).`);
  }

  // Crop to what is filled.
  const min: Triple = [Infinity, Infinity, Infinity], max: Triple = [-1, -1, -1];
  filled.forEach((f, i) => {
    if (f) coords(dims, i).forEach((v, q) => { min[q] = Math.min(min[q], v); max[q] = Math.max(max[q], v); });
  });
  const box = max.map((v, q) => v - min[q] + 1) as Triple, cropped = new Uint8Array(cellCount(box));
  for (let i = 0; i < cropped.length; i++) {
    const [x, y, z] = coords(box, i);
    cropped[i] = filled[at(dims, x + min[0], y + min[1], z + min[2])];
  }
  const color = colorCells(cropped, box, samples, min, palette);
  despeckle(color, box);
  const T: Matrix = [[1, 0, 0, -min[0]], [0, 1, 0, -min[1]], [0, 0, 1, -min[2]], [0, 0, 0, 1]];
  return { dims: box, filled: cropped, color, meshToGrid: multiply(T, M), warnings };
}

