import { expect, test } from "vitest";
import { type Dims, at } from "../pipeline/grid.ts";
import { random } from "../pipeline/layout.ts";
import { loadMesh } from "../pipeline/mesh.ts";
import { loadPalette } from "../pipeline/palette.ts";
import { bricksFromVoxels } from "../pipeline/pipeline.ts";
import { voxelize } from "../pipeline/voxelize.ts";
import { checkAll, each, grid, samplePath } from "./helpers.ts";

/** Random numbers, averaged with their neighbors a few times. */
function noise(d: Dims, rng: () => number, rounds: number): Float64Array {
  let v = Float64Array.from({ length: d[0] * d[1] * d[2] }, () => rng());
  for (let r = 0; r < rounds; r++) {
    const out = new Float64Array(v.length);
    each(d, (x, y, z, i) => {
      let sum = 0, n = 0;
      for (const [a, b, c] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]])
        if (x + a >= 0 && y + b >= 0 && z + c >= 0 && x + a < d[0] && y + b < d[1] && z + c < d[2]) { sum += v[at(d, x + a, y + b, z + c)]; n++; }
      out[i] = sum / n;
    });
    v = out;
  }
  return v;
}

/** Ugly input: ragged shapes, several islands, and random color patches. */
test.each(Array.from({ length: 24 }, (_, i) => i))("random blob %i with noisy colors", (seed) => {
  const rng = random(seed + 1), side = () => 6 + Math.floor(rng() * 12), d: Dims = [side(), side(), side()];
  const f = noise(d, rng, 3), limit = f.slice().sort()[Math.floor(0.6 * f.length)];
  let ground = d[2];
  each(d, (_x, _y, z, i) => { if (f[i] > limit) ground = Math.min(ground, z); });
  const tones = [0, 1, 2, 3].map(() => noise(d, rng, 2)), dims: Dims = [d[0], d[1], d[2] - ground];
  const model = grid(dims, (x, y, z) => f[at(d, x, y, z + ground)] > limit, (x, y, z) => {
    const t = tones.map((n) => n[at(d, x, y, z)]);
    return t.indexOf(Math.max(...t));
  });
  checkAll(bricksFromVoxels(model), model);
});

test("the same input gives the same output", async () => {
  const v = voxelize(await loadMesh(samplePath("duck")), 16, loadPalette());
  expect(bricksFromVoxels(v)).toEqual(bricksFromVoxels(v));
});

test("layers interlock: in a solid block, few joints run straight through two layers", () => {
  const dims: Dims = [16, 16, 6], res = bricksFromVoxels(grid(dims, () => true)), ids = new Int32Array(16 * 16 * 6);
  res.bricks.forEach((b, i) => { for (let x = b.x; x < b.x + b.w; x++) for (let y = b.y; y < b.y + b.d; y++) ids[at(dims, x, y, b.z)] = i; });
  let aligned = 0, total = 0;
  each(dims, (x, y, z, i) => {
    if (z) for (const [edge, step] of [[x === 15, 1], [y === 15, 16]] as const) {
      if (edge || ids[i] === ids[i + step]) continue;
      total++;
      aligned += +(ids[i - 256] !== ids[i - 256 + step]);
    }
  });
  expect(aligned / total).toBeLessThan(0.15);
  expect(res.bricks.length).toBeLessThanOrEqual((1.35 * 16 * 16 * 6) / 16);
});

test("large bricks fill the inside, and only the inside", () => {
  const dims: Dims = [40, 40, 8], res = bricksFromVoxels(grid(dims, () => true));
  const wide = res.bricks.filter((b) => Math.min(b.w, b.d) >= 4), long = res.bricks.filter((b) => Math.max(b.w, b.d) >= 10 && Math.min(b.w, b.d) <= 2);
  expect(wide.length).toBeGreaterThan(30);
  expect(long.length).toBeGreaterThan(10);
  expect(wide.every((b) => b.interior && b.z > 0 && b.z < 7 && b.x > 0 && b.y > 0 && b.x + b.w < 40 && b.y + b.d < 40)).toBe(true);
  // Hidden bricks average more cells than the largest visible brick (2 x 10) has.
  const hidden = res.bricks.filter((b) => b.interior);
  expect(hidden.reduce((n, b) => n + b.w * b.d, 0) / hidden.length).toBeGreaterThan(30);
  expect(res.stats.single_connected).toBe(true);
});
