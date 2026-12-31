/**
 * Stage 3a: tile each layer with bricks.
 *
 * Energy of a layout, lower is better: 1 per brick, plus SMALL per 1x1, plus SEAM per stud
 * length of a joint that sits exactly above a joint in the layer below, plus LOOSE per brick
 * that touches no brick in the layers above and below.
 *
 * Each layer is tiled bottom-up with several deterministic greedy passes and the best is
 * kept. Then small bricks and their neighbors are re-tiled, a fixed number of rounds.
 *
 * Slopes, small slopes and plates are placed first, in the cells that the voxelizer marked for
 * them. A cell holds one part, or a stack of two equal plates, and has one id either way.
 */
import type { Dims } from "./grid.ts";
import { CHEESE, CHEESE_WIDTHS, CORNER, CORNER_INVERTED, DIRS, FOOTPRINTS, hasPlate, INVERTED, INVERTED_WIDTHS, isLow, type Kind, PLAIN, PLATE, SLOPE, SLOPE_WIDTHS } from "./parts.ts";
import { EMPTY, FREE, type Mirror } from "./voxelize.ts";

const SMALL = 0.5, SEAM = 0.18, LOOSE = 2;

export interface Brick {
  x: number; y: number; z: number;
  w: number;     // studs along x
  d: number;     // studs along y
  color: number; // palette index, or FREE when every cell is hidden
  kind?: Kind;   // left out for a plain brick
  dir?: number;  // slopes only: index into DIRS of the side that is sloped. A corner slope is also sloped toward DIRS[(dir + 1) % 4]
  n?: 1 | 2;     // plates only: how many lie on top of each other, from the floor of the cell up
}
/** Is this cell of a slope (2 deep) the sloped one? On a corner slope that is every cell but the one in the corner away from both sloped sides. */
export const sloped = (b: Brick, x: number, y: number) =>
  b.kind === CORNER || b.kind === CORNER_INVERTED ? x !== b.x + +(b.dir === 1 || b.dir === 2) || y !== b.y + +(b.dir! >= 2)
    : b.dir === 0 ? x === b.x + 1 : b.dir === 2 ? x === b.x : b.dir === 1 ? y === b.y + 1 : y === b.y;
/** Where each corner slope faces after mirroring, by mirror axis. */
const CORNER_FLIP = [[1, 0, 3, 2], [3, 2, 1, 0]];
/** Bits in Layout.caps. */
export const NO_STUD = 1, NO_SOCKET = 2;
/** x0, y0 inclusive, x1, y1 exclusive. */
export interface Win { x0: number; y0: number; x1: number; y1: number }
export interface Swap { old: [number, Brick][]; added: number[] }
/** See Layout.fits. */
export interface Fits { n: number; nx: number; todo: number; m: number; cands: Int32Array; base: Float32Array }
/** Footprint sizes as plain number arrays, for the inner loops. */
const FW = Int32Array.from(FOOTPRINTS, (f) => f[0]), FD = Int32Array.from(FOOTPRINTS, (f) => f[1]), HIDDEN = Uint8Array.from(FOOTPRINTS, (f) => +f[2]);
const WIDE = new Set(FOOTPRINTS.filter((f) => f[2]).map(([w, d]) => `${w}x${d}`));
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
  caps: Uint8Array;          // per cell: NO_STUD on top, NO_SOCKET underneath (the sloped side of a slope)
  bricks = new Map<number, Brick>();
  nextId = 0;
  /** Set when the model is its own mirror image: tiling then places bricks in mirrored pairs. */
  readonly mirror: Mirror | undefined;

  constructor(req: Int16Array, dims: Dims, mirror?: Mirror) {
    this.dims = dims;
    this.req = req;
    this.ids = new Int32Array(req.length).fill(-1);
    this.caps = new Uint8Array(req.length);
    this.mirror = mirror;
  }

  at(x: number, y: number, z: number) { return x + this.dims[0] * (y + this.dims[1] * z); }
  whole(): Win { return { x0: 0, y0: 0, x1: this.dims[0], y1: this.dims[1] }; }

  private stamp(b: Brick, id: number) {
    const cap = id < 0 ? 0 : b.kind === SLOPE || b.kind === CORNER ? NO_STUD : b.kind === INVERTED || b.kind === CORNER_INVERTED ? NO_SOCKET : 0;
    // A plate or a small slope ends below the top of its cell, so what is in the cell above does not touch it.
    const low = id >= 0 && isLow(b.kind);
    for (let y = b.y; y < b.y + b.d; y++)
      for (let x = b.x; x < b.x + b.w; x++) {
        const i = this.at(x, y, b.z);
        this.ids[i] = id;
        this.caps[i] = low ? NO_STUD : b.dir !== undefined && sloped(b, x, y) ? cap : 0;
      }
  }
  /** Do the brick in cell i and the one in the cell above clip together? */
  holds(i: number): boolean {
    const j = i + this.dims[0] * this.dims[1];
    return this.ids[i] >= 0 && this.ids[j] >= 0 && !(this.caps[i] & NO_STUD) && !(this.caps[j] & NO_SOCKET);
  }

  /** The mirror image of a brick. Only call this on a layout that has a mirror. */
  mirrored(b: Brick): Brick {
    const { axis, sum } = this.mirror!, out = { ...b };
    if (axis === 0) out.x = sum - b.x - b.w + 1; else out.y = sum - b.y - b.d + 1;
    if (b.kind === CORNER || b.kind === CORNER_INVERTED) out.dir = CORNER_FLIP[axis][b.dir!];
    else if (b.dir !== undefined && b.dir % 2 === axis) out.dir = (b.dir + 2) % 4;
    return out;
  }
  /** The id of the brick that is the exact mirror image of this one (itself, when it sits on the mirror), or -1. */
  twin(id: number): number {
    const b = this.bricks.get(id)!, m = this.mirrored(b), [nx, ny] = this.dims;
    if (m.x < 0 || m.y < 0 || m.x + m.w > nx || m.y + m.d > ny) return -1;
    const other = this.ids[this.at(m.x, m.y, m.z)], t = this.bricks.get(other);
    return t && t.x === m.x && t.y === m.y && t.w === m.w && t.d === m.d && (t.kind ?? PLAIN) === (b.kind ?? PLAIN) && t.dir === m.dir && t.n === b.n ? other : -1;
  }
  /** The color a plain brick would need here: FREE, a palette index, or undefined when it cannot be one brick. */
  colorFor(b: Brick, hiddenOnly = false): number | undefined {
    let color = FREE;
    for (let y = b.y; y < b.y + b.d; y++)
      for (let x = b.x; x < b.x + b.w; x++) {
        const c = this.req[this.at(x, y, b.z)];
        if (c === EMPTY || (c >= 0 && (hiddenOnly || (color >= 0 && c !== color)))) return undefined;
        if (c >= 0) color = c;
      }
    return color;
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
        if ((b.z > 0 && this.holds(i - s)) || (b.z < this.dims[2] - 1 && this.holds(i))) return true;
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
    const taken = new Uint8Array(n), out: Brick[] = [], ny = n / nx;
    let { todo } = fits;
    const place = (x: number, y: number, w: number, d: number, color: number) => {
      for (let j = 0; j < d; j++) taken.fill(1, x + nx * (y + j), x + nx * (y + j) + w);
      out.push({ x: win.x0 + x, y: win.y0 + y, z, w, d, color });
      todo -= w * d;
    };
    /** The color of a brick here, or undefined when it cannot be placed. */
    const colorAt = (x: number, y: number, w: number, d: number, hiddenOnly: number): number | undefined => {
      let color = FREE;
      for (let j = 0; j < d; j++)
        for (let i = 0; i < w; i++) {
          const k = x + i + nx * (y + j), c = need[k];
          if (taken[k] || c === EMPTY || (c >= 0 && (hiddenOnly || (color >= 0 && c !== color)))) return undefined;
          if (c >= 0) color = c;
        }
      return color;
    };
    // With a mirror, x + its mirror image = mx (and the same for y), in window cells.
    const { mirror } = this, mx = mirror?.axis === 0 ? mirror.sum - 2 * win.x0 : NaN, my = mirror?.axis === 1 ? mirror.sum - 2 * win.y0 : NaN;
    // Only when the window holds some of its own mirror image is there anything to pair up.
    const paired = mirror !== undefined && (mirror.axis === 0 ? mx >= 0 && mx <= 2 * (nx - 1) : my >= 0 && my <= 2 * (ny - 1));
    // First pass: only bricks that go in together with their mirror image, or that lie centered on the mirror.
    // What cannot be placed that way waits for the second pass, so that one odd cell does not set off a whole odd layer.
    const later: number[] = [];
    for (let q = 0; q < m && todo > 0; q++) {
      const c = order[q], cell = c % n;
      if (taken[cell]) continue;
      const s = (c - cell) / n, w = FW[s], d = FD[s], x = cell % nx, y = (cell - x) / nx;
      const color = colorAt(x, y, w, d, 0); // fits() already checked everything but `taken`
      if (color === undefined) continue;
      if (paired) {
        const tx = mirror.axis === 0 ? mx - x - w + 1 : x, ty = mirror.axis === 1 ? my - y - d + 1 : y;
        if (tx !== x || ty !== y) {
          const twin = tx >= 0 && ty >= 0 && tx + w <= nx && ty + d <= ny ? colorAt(tx, ty, w, d, HIDDEN[s]) : undefined;
          if (twin === undefined) later.push(c);
          else if (Math.abs(tx - x) >= w || Math.abs(ty - y) >= d) { place(x, y, w, d, color); place(tx, ty, w, d, twin); }
          // Otherwise it lies off-center across the mirror: a centered brick will take these cells.
          continue;
        }
      }
      place(x, y, w, d, color);
    }
    for (let q = 0; q < later.length && todo > 0; q++) {
      const c = later[q], cell = c % n, s = (c - cell) / n, w = FW[s], d = FD[s], x = cell % nx, y = (cell - x) / nx;
      const color = colorAt(x, y, w, d, 0);
      if (color !== undefined) place(x, y, w, d, color);
    }
    return out;
  }

  /** New bricks for the cells of the given bricks of one layer, except where skip covers them. */
  retile(ids: readonly number[], z: number, along = 0, rng?: Rng, skip?: Brick, jitter?: number): Brick[] {
    return this.cover(ids.map((id) => this.bricks.get(id)!), z, along, rng, skip, jitter);
  }
  /** The same for footprints that need not be bricks of this layout. */
  cover(bricks: readonly Brick[], z: number, along = 0, rng?: Rng, skip?: Brick, jitter?: number): Brick[] {
    if (!bricks.length) return [];
    const win: Win = { x0: Infinity, y0: Infinity, x1: 0, y1: 0 };
    for (const b of bricks) {
      win.x0 = Math.min(win.x0, b.x); win.y0 = Math.min(win.y0, b.y);
      win.x1 = Math.max(win.x1, b.x + b.w); win.y1 = Math.max(win.y1, b.y + b.d);
    }
    const nx = win.x1 - win.x0, need = new Int16Array(nx * (win.y1 - win.y0)).fill(EMPTY);
    for (const b of bricks)
      for (let y = b.y; y < b.y + b.d; y++)
        for (let x = b.x; x < b.x + b.w; x++)
          if (!skip || x < skip.x || y < skip.y || x >= skip.x + skip.w || y >= skip.y + skip.d)
            need[x - win.x0 + nx * (y - win.y0)] = this.req[this.at(x, y, z)];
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

export interface BuildOptions {
  seed?: number; tries?: number; rounds?: number; progress?: (f: number) => void;
  /** Per cell: 0, 1 + direction for a slope, 5 + direction for an inverted slope, 9 + direction for a small slope. See voxelize. */
  ramp?: Uint8Array;
  /** Per cell: how many plates it holds instead of a brick (0, 1 or 2). */
  plates?: Uint8Array;
  mirror?: Mirror;
}

/** Cut a row of `length` studs into parts of the given widths (widest first in the list). */
function cut(length: number, widths: readonly number[], lead = 0): number[] {
  const out: number[] = [];
  if (lead > 0 && lead < length) { out.push(lead); length -= lead; }
  while (length > 0) {
    const w = widths.find((v) => v <= length)!;
    out.push(w);
    length -= w;
  }
  return out;
}

/**
 * Cut a row of n cells that starts at `start` and runs along axis `along` (0: x, 1: y) into parts.
 * The same way on both sides of a mirror: from the middle when the row lies across it, otherwise from the end nearest to it.
 * Away from a mirror, every other layer starts with a shorter part, so that the joints do not line up.
 */
function pieces(n: number, widths: readonly number[], start: number, along: number, z: number, mirror?: Mirror): number[] {
  if (mirror?.axis === along && 2 * start + n - 1 === mirror.sum) {
    const mid = widths.find((w) => w % 2 === 0 && w <= n) ?? 0, side = cut((n - mid) / 2, widths);
    return [...side.toReversed(), ...(mid ? [mid] : []), ...side];
  }
  const out = cut(n, widths, z % 2 && n > widths[0] ? widths[0] >> 1 : 0);
  return mirror?.axis === along && 2 * start + n - 1 < mirror.sum ? out.reverse() : out;
}

/**
 * Slope parts for the sloped cells of one layer. Cells side by side that face the same way and
 * have the same color share a part. A cell that cannot get one stays an ordinary cell.
 */
function slopes(lay: Layout, ramp: Uint8Array, z: number): Brick[] {
  const [nx, ny] = lay.dims, { req, mirror } = lay, out: Brick[] = [], used = new Uint8Array(nx * ny);
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < nx && y < ny;
  /** The color of a slope whose sloped cell is here, or undefined when there cannot be one. */
  const color = (x: number, y: number, code: number): number | undefined => {
    const [dx, dy] = DIRS[(code - 1) % 4], hx = x - dx, hy = y - dy;
    if (!inside(hx, hy) || used[x + nx * y] || used[hx + nx * hy]) return undefined;
    const low = req[lay.at(x, y, z)], high = req[lay.at(hx, hy, z)];
    if (low === EMPTY || high === EMPTY || ramp[lay.at(hx, hy, z)] || (low >= 0 && high >= 0 && low !== high)) return undefined;
    return low >= 0 ? low : high;
  };
  // Corner slopes first: each takes the full cell that its two sloped neighbors would otherwise both ask for.
  for (let y = 0; y < ny; y++)
    for (let x = 0; x < nx; x++) {
      const code = ramp[lay.at(x, y, z)];
      if (code < 13) continue;
      const dir = (code - 13) % 4, upside = code > 16, [ax, ay] = DIRS[dir], [bx, by] = DIRS[(dir + 1) % 4], base = upside ? 5 : 1;
      // The diagonal cell, the two sloped cells beside it, and the full cell.
      const cells = [[x, y, code], [x - bx, y - by, base + dir], [x - ax, y - ay, base + (dir + 1) % 4], [x - ax - bx, y - ay - by, 0]];
      let shade = FREE, ok = true;
      for (const [cx, cy, want] of cells) {
        const c = inside(cx, cy) ? req[lay.at(cx, cy, z)] : EMPTY;
        ok &&= c !== EMPTY && !used[cx + nx * cy] && ramp[lay.at(cx, cy, z)] === want && (c < 0 || shade < 0 || c === shade);
        if (c >= 0) shade = c;
      }
      if (!ok) continue;
      const b: Brick = { x: Math.min(x, x - ax - bx), y: Math.min(y, y - ay - by), z, w: 2, d: 2, color: shade, kind: upside ? CORNER_INVERTED : CORNER, dir };
      for (let j = b.y; j < b.y + 2; j++) used.fill(1, b.x + nx * j, b.x + 2 + nx * j);
      out.push(b);
    }
  // Slopes that face along x first, then those along y: an order that is the same seen in a mirror.
  for (const facing of [0, 1])
  for (let y = 0; y < ny; y++)
    for (let x = 0; x < nx; x++) {
      const code = ramp[lay.at(x, y, z)], first = code && code <= 8 && (code - 1) % 2 === facing ? color(x, y, code) : undefined;
      if (first === undefined) continue;
      const dir = (code - 1) % 4, kind = code > 4 ? INVERTED : SLOPE, [dx, dy] = DIRS[dir], along = dir % 2 === 0 ? 1 : 0; // the row runs along y or x
      let n = 1;
      while (inside(x + (1 - along) * n, y + along * n) && ramp[lay.at(x + (1 - along) * n, y + along * n, z)] === code
        && color(x + (1 - along) * n, y + along * n, code) === first) n++;
      let at = 0;
      for (const len of pieces(n, kind === SLOPE ? SLOPE_WIDTHS : INVERTED_WIDTHS, along ? y : x, along, z, mirror)) {
        const px = x + (1 - along) * at, py = y + along * at; // the first sloped cell of this part
        const b: Brick = along
          ? { x: Math.min(px, px - dx), y: py, z, w: 2, d: len, color: first, kind, dir }
          : { x: px, y: Math.min(py, py - dy), z, w: len, d: 2, color: first, kind, dir };
        for (let j = b.y; j < b.y + b.d; j++) used.fill(1, b.x + nx * j, b.x + b.w + nx * j);
        out.push(b);
        at += len;
      }
    }
  return out;
}

/** Small slopes for the cells marked 9 to 12 in one layer. Two side by side that face the same way and have the same color share a 1 x 2 part. */
function cheeses(lay: Layout, ramp: Uint8Array, z: number): Brick[] {
  const [nx, ny] = lay.dims, { req, mirror } = lay, out: Brick[] = [], used = new Uint8Array(nx * ny);
  for (let y = 0; y < ny; y++)
    for (let x = 0; x < nx; x++) {
      const i = lay.at(x, y, z), code = ramp[i];
      if (code < 9 || code > 12 || used[x + nx * y] || req[i] === EMPTY) continue;
      const dir = code - 9, along = dir % 2 === 0 ? 1 : 0, step = along ? nx : 1; // one that faces x has its row along y
      let n = 1;
      while ((along ? y : x) + n < (along ? ny : nx) && ramp[i + n * step] === code && req[i + n * step] === req[i]) n++;
      let at = 0;
      for (const len of pieces(n, CHEESE_WIDTHS, along ? y : x, along, z, mirror)) {
        out.push(along ? { x, y: y + at, z, w: 1, d: len, color: req[i], kind: CHEESE, dir } : { x: x + at, y, z, w: len, d: 1, color: req[i], kind: CHEESE, dir });
        at += len;
      }
      for (let k = 0; k < n; k++) used[x + nx * y + k * step] = 1;
    }
  return out;
}

/** Plates with the footprints of these bricks. One that exists as a brick but not as a plate is cut in two. */
function asPlates(bricks: Brick[], n: 1 | 2): Brick[] {
  return bricks.flatMap((b): Brick[] => {
    if (hasPlate(b.w, b.d)) return [{ ...b, kind: PLATE, n }];
    const w = b.w >= b.d ? b.w >> 1 : b.w, d = b.w >= b.d ? b.d : b.d >> 1;
    return asPlates([{ ...b, w, d }, b.w >= b.d ? { ...b, x: b.x + w, w: b.w - w } : { ...b, y: b.y + d, d: b.d - d }], n);
  });
}

export function build(req: Int16Array, dims: Dims, { seed = 0, tries = 6, rounds = 12, progress, ramp, plates, mirror }: BuildOptions = {}): Layout {
  const rng = random(seed), lay = new Layout(req, dims, mirror), whole = lay.whole(), area = dims[0] * dims[1];
  for (let z = 0; z < dims[2]; z++) {
    const need = req.slice(z * area, (z + 1) * area);
    if (ramp) {
      const parts = [...slopes(lay, ramp, z), ...cheeses(lay, ramp, z)];
      for (const b of parts) for (let y = b.y; y < b.y + b.d; y++) need.fill(EMPTY, b.x + dims[0] * y, b.x + b.w + dims[0] * y);
      lay.swap([], parts);
    }
    // Cells that hold plates are tiled by themselves, those with one plate apart from those with two.
    if (plates)
      for (const n of [1, 2] as const) {
        const flat = new Int16Array(area).fill(EMPTY);
        let any = false;
        for (let i = 0; i < area; i++)
          if (plates[z * area + i] === n && need[i] !== EMPTY) { flat[i] = need[i]; need[i] = EMPTY; any = true; }
        if (any) lay.swap([], asPlates(lay.tile(flat, whole, z, z % 2), n));
      }
    const fits = lay.fits(need, whole, z);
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
  const plain = (ids: number[]) => ids.filter((id) => !lay.bricks.get(id)!.kind);
  const overlap = (a: Win, b: Win) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  /** Re-tile one group. Returns false when that made it worse and was undone. */
  const polish = (group: number[], z: number): boolean => {
    const near = lay.window(group, 1), before = lay.energy(near, z);
    const token = lay.swap(group, lay.retile(group, z, rng() < 0.5 ? 0 : 1, rng));
    if (lay.energy(near, z) <= before + 1e-9) return true;
    lay.undo(token);
    return false;
  };
  /** The same, and the mirror image of the group gets the mirror image of the new bricks. */
  const polishBoth = (group: number[], z: number) => {
    const twins = group.map((id) => lay.twin(id));
    if (twins.includes(-1)) return polish(group, z); // this spot is not its own mirror image
    const both = [...new Set([...group, ...twins])];
    if (both.length < 2 * group.length || overlap(lay.window(group, 1), lay.window(twins, 1))) return polish(both, z); // tile() keeps it mirrored
    const a = lay.window(group, 1), b = lay.window(twins, 1), before = lay.energy(a, z) + lay.energy(b, z);
    const along = rng() < 0.5 ? 0 : 1, fresh = lay.retile(group, z, along, rng), image: Brick[] = [], odd: Brick[] = [];
    for (const f of fresh) {
      const m = lay.mirrored(f), color = lay.colorFor(m, WIDE.has(`${m.w}x${m.d}`));
      if (color === undefined) odd.push(m); else image.push({ ...m, color });
    }
    if (odd.length) image.push(...lay.cover(odd, z, along, rng)); // where the colors differ on the other side, those cells get their own bricks
    const token = lay.swap(both, [...fresh, ...image]);
    if (lay.energy(a, z) + lay.energy(b, z) <= before + 1e-9) return true;
    lay.undo(token);
    return false;
  };
  for (let round = 0; round < rounds; round++) {
    const small = [...lay.bricks].filter(([, b]) => !b.kind && b.w * b.d <= 2).map(([id]) => id);
    small.forEach((id, k) => {
      const b = lay.bricks.get(id);
      if (!b) return;
      if (k % 1000 === 0) progress?.(0.6 + (0.4 * (round + k / small.length)) / rounds);
      const group = plain(lay.inWindow(lay.window([id], 1), b.z));
      if (group.length < 2) return;
      if (mirror) polishBoth(group, b.z); else polish(group, b.z);
    });
  }
  return lay;
}
