/**
 * Stage 3a: tile each layer with bricks.
 *
 * Energy of a layout, lower is better: 1 per brick, plus SMALL per 1x1, plus SEAM per stud
 * length of a joint that sits exactly above a joint in the layer below, plus LOOSE per brick
 * that touches no brick in the layers above and below.
 *
 * Each layer is tiled bottom-up with several deterministic greedy passes and the best is
 * kept. Then small bricks and their neighbors are repeatedly re-tiled.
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
   * Greedy exact cover of a window by bricks, best score first.
   * need: FREE, EMPTY or color per window cell, at (x - x0) + width * (y - y0).
   * along: 0 prefers bricks along x, 1 along y. rng adds random noise of up to `jitter` to each score.
   */
  tile(need: Int16Array, win: Win, z: number, along: number, rng?: Rng, jitter = 1.5): Brick[] {
    const nx = win.x1 - win.x0, ny = win.y1 - win.y0, n = nx * ny;
    let todo = 0;
    const full = new Int32Array((nx + 1) * (ny + 1)); // integral image of the cells to cover
    // Prefix sums of joints in the neighboring layers. jx: left edge of cell x, summed over y. jy: lower edge of cell y, over x.
    const jx = new Int32Array((nx + 1) * (ny + 1)), jy = new Int32Array((nx + 1) * (ny + 1)), W = nx + 1;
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
        if (x > 0 && y > 0) {
          const f = need[x - 1 + nx * (y - 1)] !== EMPTY ? 1 : 0;
          todo += f;
          full[c] = f + full[c - 1] + full[c - W] - full[c - W - 1];
        }
      }
    if (!todo) return [];

    // One number per candidate: the score (inverted) in the high digits, the candidate in the low 18 bits.
    const keys = new Float64Array(FOOTPRINTS.length * n);
    let m = 0;
    FOOTPRINTS.forEach(([w, d], s) => {
      for (let y = 0; y + d <= ny; y++)
        for (let x = 0; x + w <= nx; x++) {
          const a = x + W * y, b = a + W * d;
          if (full[b + w] - full[a + w] - full[b] + full[a] !== w * d) continue;
          let color = FREE, ok = true;
          for (let j = 0; j < d && ok; j++)
            for (let i = 0; i < w; i++) {
              const c = need[x + i + nx * (y + j)];
              if (c === FREE || c === color) continue;
              if (color !== FREE) { ok = false; break; }
              color = c;
            }
          if (!ok) continue;
          let score = w * d;
          for (let i = 0; i <= w; i++) score += (i === 0 || i === w ? -0.55 : 0.25) * (jx[b + i] - jx[a + i]);
          for (let j = 0; j <= d; j++) score += (j === 0 || j === d ? -0.55 : 0.25) * (jy[a + W * j + w] - jy[a + W * j]);
          if (w !== d && w > d === (along === 0)) score += 0.6;
          if (rng) score += rng() * jitter;
          keys[m++] = (65536 - Math.round(score * 1024)) * 262144 + s * n + x + nx * y;
        }
    });
    const order = keys.subarray(0, m).sort(), taken = new Uint8Array(n), out: Brick[] = [];
    for (let q = 0; q < m && todo > 0; q++) {
      const c = order[q] % 262144, cell = c % n, [w, d] = FOOTPRINTS[(c - cell) / n], x = cell % nx, y = (cell - x) / nx;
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

export interface BuildOptions { seed?: number; tries?: number; polish?: number; progress?: (f: number) => void }

export function build(req: Int16Array, dims: Dims, { seed = 0, tries = 6, polish = 30_000, progress }: BuildOptions = {}): Layout {
  const rng = random(seed), lay = new Layout(req, dims), whole = lay.whole(), area = dims[0] * dims[1];
  for (let z = 0; z < dims[2]; z++) {
    let best: Brick[] = [], bestE = Infinity;
    for (let t = 0; t < tries; t++) {
      // Alternate the main direction per layer. The first two tries are plain, the rest jittered.
      const cand = lay.tile(req.subarray(z * area, (z + 1) * area), whole, z, (z + t) % 2, t >= 2 ? rng : undefined);
      const token = lay.swap([], cand), e = lay.energy(whole, z);
      lay.undo(token);
      if (e < bestE - 1e-9) { best = cand; bestE = e; }
    }
    lay.swap([], best);
    progress?.((0.6 * (z + 1)) / dims[2]);
  }

  // Polish: re-tile around small bricks, keep any change that does not make it worse.
  const small = () => [...lay.bricks].filter(([, b]) => b.w * b.d <= 2).map(([id]) => id);
  let spent = 0;
  for (let round = 0; round < 12 && spent < polish; round++)
    for (const id of small()) {
      const b = lay.bricks.get(id);
      if (!b) continue;
      if (spent++ >= polish) break;
      if (spent % 1000 === 0) progress?.(0.6 + (0.4 * spent) / polish);
      const group = lay.inWindow(lay.window([id], 1), b.z);
      if (group.length < 2) continue;
      const near = lay.window(group, 1), before = lay.energy(near, b.z);
      const token = lay.swap(group, lay.retile(group, b.z, rng() < 0.5 ? 0 : 1, rng));
      if (lay.energy(near, b.z) > before + 1e-9) lay.undo(token);
    }
  return lay;
}
