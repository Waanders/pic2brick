import type { Brick, Result } from "./types";

/** Bricks of one footprint, ordered by layer, so "show up to layer n" is just a draw count. */
export interface Batch { w: number; d: number; bricks: Brick[]; upTo: number[] }
/** Stud positions as flat [x, y, z, index in `bricks`, ...] with the running count per layer. */
export interface Studs { data: Int32Array; upTo: number[] }
export interface BrickLayout {
  bricks: Brick[]; // by layer
  batches: Batch[];
  open: Studs;     // studs nothing sits on: visible as soon as their layer is
  covered: Studs;  // studs under another brick: only drawn while their layer is the top one
  perLayer: number[];
}

function running(layers: number, zs: Iterable<number>): number[] {
  const n = new Array<number>(layers).fill(0);
  for (const z of zs) n[z]++;
  for (let i = 1; i < layers; i++) n[i] += n[i - 1];
  return n;
}

export function layOut(r: Pick<Result, "shape" | "bricks">): BrickLayout {
  const [nx, ny, nz] = r.shape;
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const filled = new Uint8Array(nx * ny * nz);
  const sorted = [...r.bricks].sort((a, b) => a.z - b.z);
  const groups = new Map<string, Brick[]>();
  for (const b of sorted) {
    const key = `${b.w}x${b.d}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(b);
    for (let x = b.x; x < b.x + b.w; x++) for (let y = b.y; y < b.y + b.d; y++) filled[at(x, y, b.z)] = 1;
  }
  const open: number[] = [], covered: number[] = [];
  for (const [i, b] of sorted.entries())
    for (let x = b.x; x < b.x + b.w; x++)
      for (let y = b.y; y < b.y + b.d; y++)
        (b.z + 1 < nz && filled[at(x, y, b.z + 1)] ? covered : open).push(x, y, b.z, i);
  const studs = (a: number[]): Studs => ({
    data: Int32Array.from(a),
    upTo: running(nz, a.filter((_, i) => i % 4 === 2)),
  });
  const perLayer = new Array<number>(nz).fill(0);
  for (const b of sorted) perLayer[b.z]++;
  return {
    bricks: sorted,
    batches: [...groups.values()].map((bricks) => ({
      w: bricks[0].w, d: bricks[0].d, bricks, upTo: running(nz, bricks.map((b) => b.z)),
    })),
    open: studs(open), covered: studs(covered), perLayer,
  };
}
