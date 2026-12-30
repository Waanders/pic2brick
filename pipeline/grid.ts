/** Small 3D grid helpers. Cell (x, y, z) lives at x + nx * (y + ny * z), z is up. */
export type Dims = readonly [number, number, number];
export type Mask = Uint8Array;

export const cellCount = ([nx, ny, nz]: Dims) => nx * ny * nz;
export const at = (d: Dims, x: number, y: number, z: number) => x + d[0] * (y + d[1] * z);
export const inside = (d: Dims, x: number, y: number, z: number) =>
  x >= 0 && y >= 0 && z >= 0 && x < d[0] && y < d[1] && z < d[2];
export function coords(d: Dims, i: number): [number, number, number] {
  const x = i % d[0], r = (i - x) / d[0], y = r % d[1];
  return [x, y, (r - y) / d[1]];
}
export const SIDES: readonly (readonly [number, number])[] = [[-1, 0], [0, -1], [0, 1], [1, 0]];
export const SIX: readonly Dims[] = [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]];

export function count(m: Mask): number {
  let n = 0;
  for (let i = 0; i < m.length; i++) n += m[i];
  return n;
}

/** Connected groups by shared faces. Labels start at 1, sizes[label] is the cell count. */
export function label(mask: Mask, d: Dims): { labels: Int32Array; sizes: number[] } {
  const labels = new Int32Array(mask.length), sizes = [0], stack: number[] = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || labels[s]) continue;
    const id = sizes.length;
    let n = 0;
    labels[s] = id;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      n++;
      const [x, y, z] = coords(d, i);
      for (const [dx, dy, dz] of SIX) {
        if (!inside(d, x + dx, y + dy, z + dz)) continue;
        const j = at(d, x + dx, y + dy, z + dz);
        if (mask[j] && !labels[j]) { labels[j] = id; stack.push(j); }
      }
    }
    sizes.push(n);
  }
  return { labels, sizes };
}

/** 3 x 3 x 3 neighborhood. grow: set if any neighbor is. Otherwise: keep only if all are, outside counts as empty. */
function box3(mask: Mask, d: Dims, grow: boolean): Mask {
  let src = mask;
  const step = [1, d[0], d[0] * d[1]];
  for (let ax = 0; ax < 3; ax++) {
    const out = new Uint8Array(src.length), s = step[ax];
    for (let i = 0; i < src.length; i++) {
      const c = Math.floor(i / s) % d[ax];
      const a = c > 0 ? src[i - s] : 0, b = c < d[ax] - 1 ? src[i + s] : 0;
      out[i] = grow ? src[i] | a | b : src[i] & a & b;
    }
    src = out;
  }
  return src;
}
export const dilate = (m: Mask, d: Dims) => box3(m, d, true);
export const erode = (m: Mask, d: Dims) => box3(m, d, false);

/** Filled cells with at least one open face. The underside counts as visible. */
export function exposed(filled: Mask, d: Dims): Mask {
  const out = new Uint8Array(filled.length);
  for (let i = 0; i < filled.length; i++) {
    if (!filled[i]) continue;
    const [x, y, z] = coords(d, i);
    out[i] = +SIX.some(([a, b, c]) => !inside(d, x + a, y + b, z + c) || !filled[at(d, x + a, y + b, z + c)]);
  }
  return out;
}

/** Smallest key first, ties broken by the lower value, so results never depend on insertion order. */
export class MinHeap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size() { return this.keys.length; }
  private less(i: number, j: number) {
    return this.keys[i] < this.keys[j] || (this.keys[i] === this.keys[j] && this.vals[i] < this.vals[j]);
  }
  private swap(i: number, j: number) {
    [this.keys[i], this.keys[j]] = [this.keys[j], this.keys[i]];
    [this.vals[i], this.vals[j]] = [this.vals[j], this.vals[i]];
  }
  push(key: number, val: number) {
    let i = this.keys.push(key) - 1;
    this.vals.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): [number, number] {
    this.swap(0, this.keys.length - 1);
    const key = this.keys.pop()!, val = this.vals.pop()!;
    for (let i = 0; ;) {
      let m = i;
      for (const c of [2 * i + 1, 2 * i + 2]) if (c < this.keys.length && this.less(c, m)) m = c;
      if (m === i) return [key, val];
      this.swap(i, m);
      i = m;
    }
  }
}
