/**
 * Stage 3a: tile each layer with bricks.
 *
 * Energy of a layout, lower is better: 1 per brick, plus SMALL per 1x1, plus SEAM per stud
 * length of a joint that sits exactly above a joint in the layer below, plus LOOSE per brick
 * that touches no brick in the layers above and below.
 *
 * Each layer is tiled bottom-up with several deterministic greedy passes and the best is
 * kept. Then small bricks and their neighbors are re-tiled, a fixed number of rounds.
 */
import type { Dims } from "./grid.ts";
import { FOOTPRINTS } from "./parts.ts";
import { EMPTY, FREE } from "./voxelize.ts";

const SMALL = 0.5, SEAM = 0.18, LOOSE = 2;

export interface Brick {
  x: number; y: number; z: number;
  w: number;     // studs along x
  d: number;     // studs along y
  color: number; // palette index, or FREE when every cell is hidden
}
/** x0, y0 inclusive, x1, y1 exclusive. */
export interface Win { x0: number; y0: number; x1: number; y1: number }
export interface Swap { old: [number, Brick][]; added: number[] }
/** See Layout.fits. */
export interface Fits { n: number; nx: number; todo: number; m: number; cands: Int32Array; base: Float32Array }
/** Footprint sizes as plain number arrays, for the inner loops. */
const FW = Int32Array.from(FOOTPRINTS, (f) => f[0]), FD = Int32Array.from(FOOTPRINTS, (f) => f[1]), HIDDEN = Uint8Array.from(FOOTPRINTS, (f) => +f[2]);
export type Rng = () => number;

/** mulberry32: small, fast, and the same on every machine. */
export function random(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bricks plus an id grid. All edits go through swap(), which can be undone. */
export class Layout {
  readonly dims: Dims;
  req: Int16Array;           // required color per cell: palette index, FREE or EMPTY
  ids: Int32Array;           // brick id per cell, -1 where empty
  bricks = new Map<number, Brick>();
  nextId = 0;

  constructor(req: Int16Array, dims: Dims) {
    this.dims = dims;
    this.req = req;
    this.ids = new Int32Array(req.length).fill(-1);
  }

  at(x: number, y: number, z: number) { return x + this.dims[0] * (y + this.dims[1] * z); }
  whole(): Win { return { x0: 0, y0: 0, x1: this.dims[0], y1: this.dims[1] }; }

  private stamp(b: Brick, id: number) {
    for (let y = b.y; y < b.y + b.d; y++) for (let x = b.x; x < b.x + b.w; x++) this.ids[this.at(x, y, b.z)] = id;
  }
  private drop(id: number): Brick {
    const b = this.bricks.get(id)!;
    this.bricks.delete(id);
    this.stamp(b, -1);
    return b;
  }
  swap(remove: Iterable<number>, add: Iterable<Brick>): Swap {
    const old: [number, Brick][] = [];
    for (const id of remove) old.push([id, this.drop(id)]);
    const added: number[] = [];
    for (const b of add) {
      this.bricks.set(this.nextId, b);
      this.stamp(b, this.nextId);
      added.push(this.nextId++);
    }
    return { old, added };
  }
  /** Undo swaps in reverse order. Ids are given out again, so that they stay small. */
  undo({ old, added }: Swap) {
    for (const id of added) this.drop(id);
    if (added.length && added.at(-1) === this.nextId - 1) this.nextId = added[0];
    for (const [id, b] of old) { this.bricks.set(id, b); this.stamp(b, id); }
  }

  /** Smallest window around some bricks, clipped to the grid. */
  window(ids: Iterable<number>, margin = 0): Win {
    let x0 = Infinity, y0 = Infinity, x1 = 0, y1 = 0;
    for (const id of ids) {
      const b = this.bricks.get(id)!;
      x0 = Math.min(x0, b.x - margin); y0 = Math.min(y0, b.y - margin);
      x1 = Math.max(x1, b.x + b.w + margin); y1 = Math.max(y1, b.y + b.d + margin);
    }
    return { x0: Math.max(x0, 0), y0: Math.max(y0, 0), x1: Math.min(x1, this.dims[0]), y1: Math.min(y1, this.dims[1]) };
  }

  /** How many of the layers directly below and above have a joint between two neighboring cells. */
  private joints(i: number, j: number, z: number): number {
    const s = this.dims[0] * this.dims[1], { ids } = this;
    let n = 0;
    if (z > 0) { const a = ids[i - s], b = ids[j - s]; if (a !== b && a >= 0 && b >= 0) n++; }
    if (z < this.dims[2] - 1) { const a = ids[i + s], b = ids[j + s]; if (a !== b && a >= 0 && b >= 0) n++; }
    return n;
  }

  private gripped(b: Brick): boolean {
    const s = this.dims[0] * this.dims[1];
    for (let y = b.y; y < b.y + b.d; y++)
      for (let x = b.x; x < b.x + b.w; x++) {
        const i = this.at(x, y, b.z);
        if ((b.z > 0 && this.ids[i - s] >= 0) || (b.z < this.dims[2] - 1 && this.ids[i + s] >= 0)) return true;
      }
    return false;
  }

  /** Energy of layer z inside a window. Only differences for the same window mean anything. */
  energy(win: Win, z: number): number {
    const seen = new Set<number>(), { ids } = this, nx = this.dims[0];
    let e = 0;
    for (let y = win.y0; y < win.y1; y++)
      for (let x = win.x0; x < win.x1; x++) {
        const i = this.at(x, y, z), id = ids[i];
        if (id < 0) continue;
        if (!seen.has(id)) {
          seen.add(id);
          const b = this.bricks.get(id)!;
          e += 1 + (b.w * b.d === 1 ? SMALL : 0) + (this.gripped(b) ? 0 : LOOSE);
        }
        if (x + 1 < win.x1 && ids[i + 1] >= 0 && ids[i + 1] !== id) e += SEAM * this.joints(i, i + 1, z);
        if (y + 1 < win.y1 && ids[i + nx] >= 0 && ids[i + nx] !== id) e += SEAM * this.joints(i, i + nx, z);
      }
    return e;
  }

  /**
   * Every brick that fits in a window of layer z, with its score before direction and noise.
   * need: FREE, EMPTY or color per window cell, at (x - x0) + width * (y - y0).
   */
  fits(need: Int16Array, win: Win, z: number): Fits | null {
    const nx = win.x1 - win.x0, ny = win.y1 - win.y0, n = nx * ny, W = nx + 1, size = W * (ny + 1);
    let todo = 0;
    // Integral images: cells to cover, and cells with a visible color.
    const full = new Int32Array(size), vis = new Int32Array(size);
    // Joints in the neighboring layers. jx: on the left edge of column x, summed over the rows below y.
    // jy: on the lower edge of row y, summed over the columns left of x. sx and sy sum those once more, over x and over y.
    const jx = new Int32Array(size), jy = new Int32Array(size), sx = new Int32Array(size), sy = new Int32Array(size);
    for (let y = 0; y <= ny; y++)
      for (let x = 0; x <= nx; x++) {
        const c = x + W * y;
        if (y > 0) {
          const i = this.at(win.x0 + x, win.y0 + y - 1, z);
          jx[c] = jx[c - W] + (win.x0 + x > 0 && win.x0 + x < this.dims[0] ? this.joints(i - 1, i, z) : 0);
        }
        if (x > 0) {
          const i = this.at(win.x0 + x - 1, win.y0 + y, z);
          jy[c] = jy[c - 1] + (win.y0 + y > 0 && win.y0 + y < this.dims[1] ? this.joints(i - this.dims[0], i, z) : 0);
        }
        sx[c] = jx[c] + (x > 0 ? sx[c - 1] : 0);
        sy[c] = jy[c] + (y > 0 ? sy[c - W] : 0);
        if (x > 0 && y > 0) {
          const v = need[x - 1 + nx * (y - 1)], f = v !== EMPTY ? 1 : 0;
          todo += f;
          full[c] = f + full[c - 1] + full[c - W] - full[c - W - 1];
          vis[c] = (v >= 0 ? 1 : 0) + vis[c - 1] + vis[c - W] - vis[c - W - 1];
        }
      }
    if (!todo) return null;

    let most = 0;
    for (let s = 0; s < FW.length; s++) most += Math.max(nx - FW[s] + 1, 0) * Math.max(ny - FD[s] + 1, 0);
    const cands = new Int32Array(most), base = new Float32Array(most);
    let m = 0;
    for (let s = 0; s < FW.length; s++) {
      const w = FW[s], d = FD[s], hiddenOnly = HIDDEN[s];
      for (let y = 0; y + d <= ny; y++)
        for (let x = 0; x + w <= nx; x++) {
          const a = x + W * y, b = a + W * d;
          if (full[b + w] - full[a + w] - full[b] + full[a] !== w * d) continue;
          const visible = vis[b + w] - vis[a + w] - vis[b] + vis[a];
          if (visible && hiddenOnly) continue;
          let color = FREE, ok = true;
          for (let j = 0; visible && j < d && ok; j++)
            for (let i = 0; i < w; i++) {
              const c = need[x + i + nx * (y + j)];
              if (c === FREE || c === color) continue;
              if (color !== FREE) { ok = false; break; }
              color = c;
            }
          if (!ok) continue;
          // Joints of the neighboring layers under and over this brick: bad along its edges, good when it covers them.
          const edges = jx[b] - jx[a] + jx[b + w] - jx[a + w] + jy[a + w] - jy[a] + jy[b + w] - jy[b];
          const all = sx[b + w] - sx[a + w] - (x > 0 ? sx[b - 1] - sx[a - 1] : 0) + sy[b + w] - sy[b] - (y > 0 ? sy[a - W + w] - sy[a - W] : 0);
          base[m] = w * d + 0.25 * all - 0.8 * edges;
          cands[m++] = s * n + x + nx * y;
        }
    }
    return { n, nx, todo, m, cands, base };
  }

  /**
   * Greedy exact cover of a window by bricks, best score first.
   * along: 0 prefers bricks along x, 1 along y. rng adds random noise of up to `jitter` to each score.
   * fits: pass the result of fits() to tile the same window several ways.
   */
  tile(need: Int16Array, win: Win, z: number, along: number, rng?: Rng, jitter = 1.5, fits = this.fits(need, win, z)): Brick[] {
    if (!fits) return [];
    const { n, nx, m, cands, base } = fits, scores = new Int32Array(m);
    let low = Infinity, high = -Infinity;
    for (let q = 0; q < m; q++) { // in steps of 1/1024
      const s = (cands[q] / n) | 0, w = FW[s], d = FD[s];
      let score = base[q];
      if (w !== d && w > d === (along === 0)) score += 0.6;
      if (rng) score += rng() * jitter;
      const key = Math.round(score * 1024);
      if (key < low) low = key;
      if (key > high) high = key;
      scores[q] = key;
    }
    // Best score first, ties in the order of fits().
    const order = new Int32Array(m);
    if (m < 20_000) {
      const keys = new Float64Array(m);
      for (let q = 0; q < m; q++) keys[q] = (high - scores[q]) * 4294967296 + cands[q];
      keys.sort();
      for (let q = 0; q < m; q++) order[q] = keys[q] % 4294967296;
    } else { // a counting sort, because there can be millions
      const first = new Int32Array(high - low + 2);
      for (let q = 0; q < m; q++) first[high - scores[q] + 1]++;
      for (let k = 1; k < first.length; k++) first[k] += first[k - 1];
      for (let q = 0; q < m; q++) order[first[high - scores[q]]++] = cands[q];
    }
    const taken = new Uint8Array(n), out: Brick[] = [];
    let { todo } = fits;
    for (let q = 0; q < m && todo > 0; q++) {
      const c = order[q], cell = c % n;
      if (taken[cell]) continue;
      const s = (c - cell) / n, w = FW[s], d = FD[s], x = cell % nx, y = (cell - x) / nx;
      let color = FREE, free = true;
      for (let j = 0; j < d && free; j++)
        for (let i = 0; i < w; i++) {
          const k = cell + i + nx * j;
          if (taken[k]) { free = false; break; }
          if (need[k] !== FREE) color = need[k];
        }
      if (!free) continue;
      for (let j = 0; j < d; j++) taken.fill(1, cell + nx * j, cell + nx * j + w);
      out.push({ x: win.x0 + x, y: win.y0 + y, z, w, d, color });
      todo -= w * d;
    }
    return out;
  }

  /** New bricks for the cells of the given bricks of one layer, except where skip covers them. */
  retile(ids: readonly number[], z: number, along = 0, rng?: Rng, skip?: Brick, jitter?: number): Brick[] {
    const win = this.window(ids), nx = win.x1 - win.x0, need = new Int16Array(nx * (win.y1 - win.y0)).fill(EMPTY);
    for (const id of ids) {
      const b = this.bricks.get(id)!;
      for (let y = b.y; y < b.y + b.d; y++)
        for (let x = b.x; x < b.x + b.w; x++)
          if (!skip || x < skip.x || y < skip.y || x >= skip.x + skip.w || y >= skip.y + skip.d)
            need[x - win.x0 + nx * (y - win.y0)] = this.req[this.at(x, y, z)];
    }
    return this.tile(need, win, z, along, rng, jitter);
  }

  /** Bricks of layer z that touch a window. */
  inWindow(win: Win, z: number): number[] {
    const out = new Set<number>();
    for (let y = win.y0; y < win.y1; y++) for (let x = win.x0; x < win.x1; x++) {
      const id = this.ids[this.at(x, y, z)];
      if (id >= 0) out.add(id);
    }
    return [...out];
  }
}

export interface BuildOptions { seed?: number; tries?: number; rounds?: number; progress?: (f: number) => void }

export function build(req: Int16Array, dims: Dims, { seed = 0, tries = 6, rounds = 12, progress }: BuildOptions = {}): Layout {
  const rng = random(seed), lay = new Layout(req, dims), whole = lay.whole(), area = dims[0] * dims[1];
  for (let z = 0; z < dims[2]; z++) {
    const need = req.subarray(z * area, (z + 1) * area), fits = lay.fits(need, whole, z);
    let best: Brick[] = [], bestE = Infinity;
    for (let t = 0; t < tries; t++) {
      // Alternate the main direction per layer. The first two tries are plain, the rest jittered.
      const cand = lay.tile(need, whole, z, (z + t) % 2, t >= 2 ? rng : undefined, undefined, fits);
      const token = lay.swap([], cand), e = lay.energy(whole, z);
      lay.undo(token);
      if (e < bestE - 1e-9) { best = cand; bestE = e; }
    }
    lay.swap([], best);
    progress?.((0.6 * (z + 1)) / dims[2]);
  }

  // Polish: re-tile around small bricks, keep any change that does not make it worse.
  for (let round = 0; round < rounds; round++) {
    const small = [...lay.bricks].filter(([, b]) => b.w * b.d <= 2).map(([id]) => id);
    small.forEach((id, k) => {
      const b = lay.bricks.get(id);
      if (!b) return;
      if (k % 1000 === 0) progress?.(0.6 + (0.4 * (round + k / small.length)) / rounds);
      const group = lay.inWindow(lay.window([id], 1), b.z);
      if (group.length < 2) return;
      const near = lay.window(group, 1), before = lay.energy(near, b.z);
      const token = lay.swap(group, lay.retile(group, b.z, rng() < 0.5 ? 0 : 1, rng));
      if (lay.energy(near, b.z) > before + 1e-9) lay.undo(token);
    });
  }
  return lay;
}
