import type { Brick, Result } from "./types";

/**
 * Bricks of one shape, ordered by layer, so "show up to layer n" is just a draw count.
 * seen and buried split the same bricks: a buried brick has a neighbor on every face of every
 * cell, so it only needs drawing while its layer is the top one.
 */
export interface Batch {
  w: number; d: number; kind: Brick["kind"]; dir: number | undefined;
  bricks: Brick[]; upTo: number[];
  seen: Brick[]; seenUpTo: number[];
  buried: Brick[]; buriedUpTo: number[];
}
/** Stud positions as flat [x, y, z, index in `bricks`, ...] with the running count per layer. */
export interface Studs { data: Int32Array; upTo: number[] }
export interface BrickLayout {
  bricks: Brick[]; // by layer
  batches: Batch[];
  open: Studs;     // studs nothing sits on: visible as soon as their layer is
  /** Studs of one layer that sit under another brick: only drawn while that layer is the top one. Same format as Studs.data. */
  coveredAt(z: number): Int32Array;
  mostCovered: number; // the largest number coveredAt can return
  perLayer: number[];
}

function running(layers: number, zs: Iterable<number>): number[] {
  const n = new Array<number>(layers).fill(0);
  for (const z of zs) n[z]++;
  for (let i = 1; i < layers; i++) n[i] += n[i - 1];
  return n;
}

/** Is this the sloped cell of a slope? Directions as in the pipeline: +x, +y, -x, -y. */
const sloped = (b: Brick, x: number, y: number) =>
  b.dir === 0 ? x === b.x + 1 : b.dir === 2 ? x === b.x : b.dir === 1 ? y === b.y + 1 : b.dir === 3 && y === b.y;
/** Only a slope that goes down has no stud there. An upside-down one has studs all over. */
const studless = (b: Brick, x: number, y: number) => b.kind === "slope" && sloped(b, x, y);

export function layOut(r: Pick<Result, "shape" | "bricks">): BrickLayout {
  const [nx, ny, nz] = r.shape, area = nx * ny;
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const filled = new Uint8Array(area * nz), full = new Uint8Array(area * nz); // full: cells that hide their neighbors completely
  const sorted = [...r.bricks].sort((a, b) => a.z - b.z);
  for (const b of sorted)
    for (let y = b.y; y < b.y + b.d; y++)
      for (let x = b.x; x < b.x + b.w; x++) {
        filled[at(x, y, b.z)] = 1;
        full[at(x, y, b.z)] = +(b.kind !== "round" && !sloped(b, x, y));
      }
  const perLayer = new Array<number>(nz).fill(0), covered = new Array<number>(nz).fill(0), open: number[] = [];
  const groups = new Map<string, { all: Brick[]; seen: Brick[]; buried: Brick[] }>();
  for (const [i, b] of sorted.entries()) {
    const roof = b.z + 1 < nz;
    let enclosed = roof && b.z > 0 && !b.kind; // only plain bricks are ever closed in
    for (let x = b.x; x < b.x + b.w; x++)
      for (let y = b.y; y < b.y + b.d; y++) {
        const c = at(x, y, b.z);
        if (studless(b, x, y)) enclosed = false;
        else if (roof && filled[c + area]) covered[b.z]++;
        else { open.push(x, y, b.z, i); enclosed = false; }
        enclosed &&= full[c - area] === 1 && full[c + area] === 1;
      }
    // The sides: only the cells along the rim have neighbors outside the brick.
    for (let x = b.x; enclosed && x < b.x + b.w; x++)
      enclosed = b.y > 0 && b.y + b.d < ny && full[at(x, b.y - 1, b.z)] === 1 && full[at(x, b.y + b.d, b.z)] === 1;
    for (let y = b.y; enclosed && y < b.y + b.d; y++)
      enclosed = b.x > 0 && b.x + b.w < nx && full[at(b.x - 1, y, b.z)] === 1 && full[at(b.x + b.w, y, b.z)] === 1;
    const key = `${b.kind ?? ""}:${b.w}x${b.d}:${b.dir ?? ""}`;
    if (!groups.has(key)) groups.set(key, { all: [], seen: [], buried: [] });
    const g = groups.get(key)!;
    g.all.push(b);
    (enclosed ? g.buried : g.seen).push(b);
    perLayer[b.z]++;
  }
  const start = [0, ...running(nz, sorted.map((b) => b.z))]; // bricks of layer z are sorted[start[z] .. start[z + 1])
  const count = (bricks: Brick[]) => running(nz, bricks.map((b) => b.z));
  return {
    bricks: sorted,
    batches: [...groups.values()].map(({ all, seen, buried }) => ({
      w: all[0].w, d: all[0].d, kind: all[0].kind, dir: all[0].dir, bricks: all, upTo: count(all), seen, seenUpTo: count(seen), buried, buriedUpTo: count(buried),
    })),
    open: { data: Int32Array.from(open), upTo: running(nz, open.filter((_, i) => i % 4 === 2)) },
    coveredAt(z) {
      const out = new Int32Array(4 * (covered[z] ?? 0));
      let n = 0;
      for (let i = start[z]; i < start[z + 1]; i++) {
        const b = sorted[i];
        for (let x = b.x; x < b.x + b.w; x++)
          for (let y = b.y; y < b.y + b.d; y++)
            if (z + 1 < nz && filled[at(x, y, z) + area] && !studless(b, x, y)) { out.set([x, y, z, i], n); n += 4; }
      }
      return out;
    },
    mostCovered: Math.max(0, ...covered),
    perLayer,
  };
}
