import { expect, test } from "vitest";
import { layOut } from "./brickLayout.ts";

const brick = (x: number, y: number, z: number, w: number, d: number) =>
  ({ x, y, z, w, d, part: "", color: 4, interior: false, support: false });

test("counts per layer and which studs are covered", () => {
  // A 2x4 on the ground, a 2x2 on its left half, a 2x4 on top hanging over the right.
  const l = layOut({ shape: [4, 2, 3], bricks: [brick(0, 0, 2, 4, 2), brick(0, 0, 0, 4, 2), brick(0, 0, 1, 2, 2)] });
  expect(l.perLayer).toEqual([1, 1, 1]);
  const big = l.batches.find((b) => b.w === 4)!;
  expect(big.bricks.map((b) => b.z)).toEqual([0, 2]);
  expect(big.upTo).toEqual([1, 1, 2]);
  expect(l.open.upTo).toEqual([4, 4, 12]);
  expect(l.covered.upTo).toEqual([4, 8, 8]);
  expect([...l.open.data.slice(0, 4)]).toEqual([2, 0, 0, 0]);
  expect((l.open.data.length + l.covered.data.length) / 4).toBe(20);
});
