/** Independent checks. These use only the result JSON or the .ldr text, not the tiler's own data. */
import { readFileSync } from "node:fs";
import { expect } from "vitest";
import { parseLdr } from "../pipeline/export.ts";
import { at, type Dims, exposed } from "../pipeline/grid.ts";
import type { Result } from "../pipeline/pipeline.ts";
import { EMPTY, FREE, type VoxelModel } from "../pipeline/voxelize.ts";

const SIZES: Record<string, [number, number]> = {
  3005: [1, 1], 3004: [1, 2], 3622: [1, 3], 3010: [1, 4], 3009: [1, 6], 3008: [1, 8],
  3003: [2, 2], 3002: [2, 3], 3001: [2, 4], 2456: [2, 6], 3007: [2, 8],
  6111: [1, 10], 6112: [1, 12], 2465: [1, 16], 3006: [2, 10],
  2356: [4, 6], 6212: [4, 10], 4202: [4, 12], 4201: [8, 8], 4204: [8, 16],
};
/** Slopes by LDraw number: how many studs wide, and which kind. In LDraw they are 2 deep (z from -30 to 10) and the sloped row is the one at -Z. */
const SLOPES: Record<string, [number, "slope" | "inverted"]> = {
  "3040b": [1, "slope"], 3039: [2, "slope"], 3038: [3, "slope"], 3037: [4, "slope"], "3665a": [1, "inverted"], "3660a": [2, "inverted"],
};
const ROUNDS: Record<string, number> = { "3062b": 1, 3941: 2 };
/** Wide bricks exist in few colors, so they may only sit where nobody can see them. */
export const HIDDEN_ONLY = ["2356", "6212", "4202", "4201", "4204"];
export const SAMPLE_NAMES = ["duck", "robot", "mushroom", "avocado"];
export const samplePath = (name: string) => new URL(`../assets/samples/${name}.glb`, import.meta.url).pathname;
export const sampleBytes = (name: string) => new Uint8Array(readFileSync(samplePath(name)));

/** A voxel model from a formula. Hidden cells get no color, like the voxelizer does. */
export function grid(dims: Dims, filled: (x: number, y: number, z: number) => boolean, color: (x: number, y: number, z: number) => number = () => 0): VoxelModel {
  const f = new Uint8Array(dims[0] * dims[1] * dims[2]), c = new Int16Array(f.length).fill(EMPTY);
  each(dims, (x, y, z, i) => { f[i] = +filled(x, y, z); });
  const seen = exposed(f, dims);
  each(dims, (x, y, z, i) => { if (f[i]) c[i] = seen[i] ? color(x, y, z) : FREE; });
  const id = [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((k) => +(r === k)));
  return { dims, filled: f, color: c as VoxelModel["color"], meshToGrid: id, warnings: [] };
}
export function each(d: Dims, f: (x: number, y: number, z: number, i: number) => void): void {
  for (let z = 0; z < d[2]; z++) for (let y = 0; y < d[1]; y++) for (let x = 0; x < d[0]; x++) f(x, y, z, at(d, x, y, z));
}
export const cellKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

/** Cell to brick index. Fails when two bricks share a cell or a brick leaves the grid. */
function owners(res: Result): Map<string, number> {
  const at = new Map<string, number>();
  res.bricks.forEach((b, i) => {
    if (Math.min(b.x, b.y, b.z) < 0 || b.x + b.w > res.shape[0] || b.y + b.d > res.shape[1] || b.z >= res.shape[2]) throw new Error(`brick ${i} is outside the grid`);
    for (let x = b.x; x < b.x + b.w; x++)
      for (let y = b.y; y < b.y + b.d; y++) {
        const k = cellKey(x, y, b.z);
        if (at.has(k)) throw new Error(`bricks ${at.get(k)} and ${i} overlap in cell ${k}`);
        at.set(k, i);
      }
  });
  return at;
}

/** The cells of a slope that are sloped: the far row in the direction it faces (+x, +y, -x, -y). */
export function slopedCells(b: Result["bricks"][number]): string[] {
  const out: string[] = [];
  if (b.dir === undefined) return out;
  for (let x = b.x; x < b.x + b.w; x++)
    for (let y = b.y; y < b.y + b.d; y++)
      if ([x === b.x + b.w - 1, y === b.y + b.d - 1, x === b.x, y === b.y][b.dir]) out.push(cellKey(x, y, b.z));
  return out;
}

/** Breadth-first search over stud contacts, from ONE brick on the ground. */
function reachableFromGround(res: Result, at: Map<string, number>): number {
  const next = res.bricks.map(() => new Set<number>());
  // A slope has no stud on its sloped row, an upside-down slope has nothing to clip onto under it.
  const noStud = new Set(res.bricks.filter((b) => b.kind === "slope").flatMap(slopedCells));
  const noSocket = new Set(res.bricks.filter((b) => b.kind === "inverted").flatMap(slopedCells));
  for (const [k, i] of at) {
    const [x, y, z] = k.split(",").map(Number), up = cellKey(x, y, z + 1), j = at.get(up);
    if (j !== undefined && !noStud.has(k) && !noSocket.has(up)) { next[i].add(j); next[j].add(i); }
  }
  const seen = new Set([res.bricks.findIndex((b) => b.z === 0)]);
  for (const i of seen) for (const j of next[i]) seen.add(j); // a Set visits what is added while looping
  return seen.size;
}

/**
 * Rebuild the occupied cells from the .ldr alone, by rotating each part's box.
 * sloped: the cells that the file says are the sloped row of a slope, with the kind of slope.
 */
export function cellsFromLdr(text: string): Map<string, number> & { sloped: Map<string, string> } {
  const cells = Object.assign(new Map<string, number>(), { sloped: new Map<string, string>() });
  for (const { color, pos, matrix: m, file } of parseLdr(text)) {
    const name = file.replace(".dat", ""), slope = SLOPES[name], [s, l] = SIZES[name] ?? [ROUNDS[name], ROUNDS[name]];
    const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    if (det !== 1) throw new Error("mirrored or scaled part");
    const move = (v: number[]) => pos.map((p, r) => p + m[3 * r] * v[0] + m[3 * r + 1] * v[1] + m[3 * r + 2] * v[2]);
    const box = (from: number[], to: number[], each: (k: string) => void) => {
      const a = move(from), b = move(to), lo = a.map((v, i) => Math.min(v, b[i])), hi = a.map((v, i) => Math.max(v, b[i]));
      if (lo[0] % 20 || lo[1] % 24 || lo[2] % 20 || hi[1] > 0) throw new Error("off grid or below ground");
      for (let x = lo[0] / 20; x < hi[0] / 20; x++) for (let y = lo[2] / 20; y < hi[2] / 20; y++) each(cellKey(x, y, Math.abs(hi[1] / 24)));
    };
    const [from, to] = slope ? [[-10 * slope[0], 0, -30], [10 * slope[0], 24, 10]] : [[-10 * l, 0, -10 * s], [10 * l, 24, 10 * s]];
    box(from, to, (k) => {
      if (cells.has(k)) throw new Error(`two bricks in cell ${k}`);
      cells.set(k, color);
    });
    if (slope) box(from, [to[0], 24, -10], (k) => cells.sloped.set(k, slope[1]));
  }
  return cells;
}

/** The lots of a BrickLink wanted list. Fails on anything that is not a part lot with a quantity. */
export function lots(xml: string): { item: string; color: number | undefined; qty: number; remark: string }[] {
  const body = /^<INVENTORY>\r\n([^]*)<\/INVENTORY>\r\n$/.exec(xml);
  if (!body) throw new Error("not a wanted list");
  return body[1].split("\r\n").filter(Boolean).map((line) => {
    const m = /^<ITEM><ITEMTYPE>P<\/ITEMTYPE><ITEMID>(\w+)<\/ITEMID>(?:<COLOR>(\d+)<\/COLOR>)?<MINQTY>([1-9]\d*)<\/MINQTY>(?:<REMARKS>([^<>&]*)<\/REMARKS>)?<\/ITEM>$/.exec(line);
    if (!m) throw new Error(`not a lot: ${line}`);
    return { item: m[1], color: m[2] === undefined ? undefined : +m[2], qty: +m[3], remark: m[4] ?? "" };
  });
}

/** The four guarantees. model: the filled grid that stage 3 was asked to build. */
export function checkAll(res: Result, model: VoxelModel): Map<string, number> {
  const at = owners(res), support = new Set(res.support_cells.map((c) => cellKey(...c)));
  const wanted = new Set(support);
  each(model.dims, (x, y, z, i) => {
    if (!model.filled[i]) return;
    const k = cellKey(x, y, z);
    if (support.has(k)) throw new Error(`cell ${k} is part of the model but marked as support`);
    if (!at.has(k)) throw new Error(`cell ${k} is not covered`);
    wanted.add(k);
  });
  expect(at.size, "a brick sits outside the model without being marked as support").toBe(wanted.size);
  expect(reachableFromGround(res, at), "not one grounded piece").toBe(res.bricks.length);
  expect(res.stats.single_connected).toBe(true);
  return at;
}
