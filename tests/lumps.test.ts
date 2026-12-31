/**
 * Random lumpy meshes through all stages: balls, cones, boxes, rods and rings that overlap a little or not at all.
 * Unlike the tidy samples, these give loose parts next to slopes, which is where a real photo's mesh broke the repair.
 */
import { BoxGeometry, type BufferGeometry, ConeGeometry, CylinderGeometry, SphereGeometry, TorusGeometry } from "three";
import { expect, test } from "vitest";
import { hollow } from "../pipeline/hollow.ts";
import { random } from "../pipeline/layout.ts";
import type { Mesh } from "../pipeline/mesh.ts";
import { loadPalette, type Triple } from "../pipeline/palette.ts";
import { bricksFromVoxels } from "../pipeline/pipeline.ts";
import { part } from "../pipeline/shapes.ts";
import { voxelize } from "../pipeline/voxelize.ts";
import { checkAll } from "./helpers.ts";

function lump(seed: number): Mesh {
  const rng = random(seed + 1), n = 3 + Math.floor(rng() * 6), parts = [];
  for (let i = 0; i < n; i++) {
    const r = 0.4 + rng() * 1.6, kind = Math.floor(rng() * 5);
    const g: BufferGeometry = [
      () => new SphereGeometry(r, 24, 12), () => new ConeGeometry(r, 1 + 3 * rng(), 20), () => new BoxGeometry(r, 2 * r * rng() + 0.2, r * 1.5),
      () => new CylinderGeometry(0.15 + 0.3 * rng(), 0.15 + 0.3 * rng(), 1 + 4 * rng(), 12), () => new TorusGeometry(r, 0.2 + 0.3 * rng(), 10, 24),
    ][kind]();
    g.rotateX(rng() * Math.PI).rotateZ(rng() * Math.PI);
    const x = (rng() - 0.5) * 5, y = (rng() - 0.5) * 3, z = rng() * 4, color: Triple = [rng() * 255, rng() * 255, rng() * 255];
    parts.push(part(g.clone().translate(x, y, z), color));
    // Odd seeds are built mirrored, so that the mirror code is used too.
    if (seed % 2) parts.push(part(g.clone().scale(-1, 1, 1).translate(-x, y, z), color));
  }
  return { yUp: false, parts };
}

// The first six crashed the repair before it could handle an area with only slopes in it.
const SEEDS = [3, 4, 38, 87, 112, 116, ...Array.from({ length: 24 }, (_, i) => 200 + i)];
test.each(SEEDS)("random lump %i", (seed) => {
  const size = 10 + ((seed * 7) % 31), hollowed = seed % 3 === 0;
  const vox = voxelize(lump(seed), size, loadPalette()), res = bricksFromVoxels(vox, { size, hollow: hollowed });
  expect(res.stats.single_connected).toBe(true);
  checkAll(res, hollowed ? hollow(vox).model : vox);
});

test("the lumps do exercise slopes, mirroring and the repair", () => {
  const all = SEEDS.map((seed) => bricksFromVoxels(voxelize(lump(seed), 10 + ((seed * 7) % 31), loadPalette())));
  expect(all.filter((r) => r.bricks.some((b) => b.kind)).length).toBeGreaterThan(20);
  expect(all.filter((r) => r.stats.symmetry).length).toBeGreaterThan(8);
  expect(all.filter((r) => r.stats.repair.components_before > 1).length).toBeGreaterThan(8);
  // Plates and small slopes lie on top of nearly every shape, corner slopes on some.
  for (const kind of ["plate", "cheese"]) expect(all.filter((r) => r.bricks.some((b) => b.kind === kind)).length, kind).toBeGreaterThan(20);
  expect(all.filter((r) => r.bricks.some((b) => b.kind === "corner" || b.kind === "corner_inverted")).length).toBeGreaterThan(3);
}, 120_000); // 30 builds, which take 30 seconds while other test files run
