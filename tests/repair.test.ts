import { expect, test } from "vitest";
import { parseLdr, toCsv } from "../pipeline/export.ts";
import { isWeak, weakJoints } from "../pipeline/connectivity.ts";
import { Layout } from "../pipeline/layout.ts";
import { SLOPE } from "../pipeline/parts.ts";
import { bricksFromVoxels } from "../pipeline/pipeline.ts";
import { Repairer } from "../pipeline/repair.ts";
import { checkAll, grid } from "./helpers.ts";

test("a floating island gets supports", () => {
  const m = grid([12, 12, 9], (x, y, z) => (x < 8 && y < 8 && z < 3) || (x >= 2 && x < 6 && y >= 2 && y < 6 && z >= 7));
  const res = bricksFromVoxels(m);
  checkAll(res, m);
  expect(res.stats.repair.support_bricks).toBeGreaterThanOrEqual(4);
  expect(res.warnings.join()).toContain("hold loose parts");
});

test("separate towers on the ground are joined", () => {
  // Both rest on the ground, but that alone does not make one model.
  const m = grid([20, 6, 5], (x) => x < 4 || x >= 16);
  checkAll(bricksFromVoxels(m), m);
});

test("a color border is bridged", () => {
  // Two one-stud-thick walls, different colors, side by side: no legal brick spans them.
  const m = grid([8, 1, 6], () => true, (x) => +(x >= 4)), res = bricksFromVoxels(m);
  checkAll(res, m);
  expect(res.stats.repair.recolored_cells).toBeGreaterThanOrEqual(1);
  expect(res.stats.repair.recolored_cells).toBeLessThanOrEqual(4);
});

test("a flat single layer cannot hold together, and that is reported", () => {
  // No studs in contact and no room above.
  const res = bricksFromVoxels(grid([20, 20, 1], () => true));
  expect(res.stats.single_connected).toBe(false);
  expect(res.warnings.join()).toContain("not attached");
});

test("a weak joint is found", () => {
  const color = new Int16Array(10 * 4 * 4).fill(-1), lay = new Layout(color, [10, 4, 4]);
  lay.swap([], [
    { x: 0, y: 0, z: 0, w: 4, d: 2, color: 0 }, { x: 3, y: 1, z: 1, w: 4, d: 2, color: 0 }, // one stud in common
    { x: 3, y: 1, z: 2, w: 4, d: 2, color: 0 },
  ]);
  expect(weakJoints(lay).map((j) => [j.studs, j.cells, j.side.sort()])).toEqual([[1, 16, [1, 2]]]);
  expect([isWeak(1, 15), isWeak(1, 16), isWeak(2, 119), isWeak(2, 120)]).toEqual([false, true, false, true]);
});

test("a brick on the ground under one large brick is not a weak joint", () => {
  // Two 2x4 feet side by side under an 8x8 block, with 16 more layers of 8x8 on top: 1,088 cells on 16 studs,
  // which would be weak if each foot counted as the only thing holding the model.
  const lay = new Layout(new Int16Array(8 * 8 * 18).fill(-1), [8, 8, 18]);
  lay.swap([], [{ x: 0, y: 0, z: 0, w: 2, d: 4, color: 0 }, { x: 6, y: 4, z: 0, w: 2, d: 4, color: 0 },
    ...Array.from({ length: 17 }, (_, z) => ({ x: 0, y: 0, z: z + 1, w: 8, d: 8, color: 0 }))]);
  // The feet stand on the table, so no single foot carries the model.
  expect(weakJoints(lay)).toEqual([]);
  // What can come off is what sits on a joint: here a whole 8x8 on the single stud of a 1x1.
  const hang = new Layout(new Int16Array(16 * 8 * 2).fill(-1), [16, 8, 2]);
  hang.swap([], [{ x: 0, y: 0, z: 0, w: 1, d: 1, color: 0 }, { x: 0, y: 0, z: 1, w: 8, d: 8, color: 0 }]);
  expect(weakJoints(hang).map((j) => [j.studs, j.cells])).toEqual([[1, 64]]);
});

test("loose slopes with no plain brick near them are joined, by making them plain bricks", () => {
  // Two slopes back to back on the ground, with nothing above to hold them together.
  const lay = new Layout(new Int16Array(4).fill(0), [4, 1, 1]);
  lay.swap([], [{ x: 0, y: 0, z: 0, w: 2, d: 1, color: 0, kind: SLOPE, dir: 2 }, { x: 2, y: 0, z: 0, w: 2, d: 1, color: 0, kind: SLOPE, dir: 0 }]);
  const fix = new Repairer(lay);
  fix.run();
  expect(fix.report).toMatchObject({ components_before: 2, components_after: 1 });
  expect([...lay.bricks.values()].some((b) => b.kind)).toBe(false); // the slopes became plain bricks, which can hold each other
  expect(lay.retile([], 0)).toEqual([]);
});

test("a tippy model is flagged", () => {
  const res = bricksFromVoxels(grid([16, 2, 4], (x, _y, z) => x < 2 || z >= 2));
  expect(res.stats.stable).toBe(false);
  expect(res.warnings.join()).toContain("tip over");
});

test("the parts list adds up", () => {
  const res = bricksFromVoxels(grid([8, 8, 4], () => true)), rows = toCsv(res).trim().split("\r\n").slice(1);
  expect(rows.reduce((s, r) => s + Number(r.split(",")[5]), 0)).toBe(res.stats.pieces);
});

test("the .ldr reader rejects garbage", () => {
  expect(() => parseLdr("1 4 0 0 0 1 0 0\n")).toThrow("line 1");
});
