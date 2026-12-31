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
  expect(big.buried).toEqual([]);
  expect(l.open.upTo).toEqual([4, 4, 12]);
  expect([...l.open.data.slice(0, 4)]).toEqual([2, 0, 0, 0]);
  expect([0, 1, 2].map((z) => l.coveredAt(z).length / 4)).toEqual([4, 4, 0]);
  expect([...l.coveredAt(1).slice(0, 8)]).toEqual([0, 0, 1, 1, 0, 1, 1, 1]);
  expect(l.mostCovered).toBe(4);
  expect(l.open.data.length / 4 + 8).toBe(20);
});

test("only bricks with a neighbor on every side count as buried", () => {
  // A solid 6 x 6 x 3 block of 2x2 bricks, with one cell missing on an outer wall of the middle layer.
  const bricks = [];
  for (let z = 0; z < 3; z++) for (let x = 0; x < 6; x += 2) for (let y = 0; y < 6; y += 2) bricks.push(brick(x, y, z, 2, 2));
  const [l] = [layOut({ shape: [6, 6, 3], bricks })];
  const [b] = l.batches;
  expect(b.buried).toEqual([brick(2, 2, 1, 2, 2)]); // the center of the middle layer
  expect(b.seen.length).toBe(26);
  expect(b.buriedUpTo).toEqual([0, 1, 1]);
  expect(b.seenUpTo).toEqual([9, 17, 26]);
  // Open up the wall next to it: the center brick now has a free side.
  const hole = bricks.filter((k) => !(k.x === 0 && k.y === 2 && k.z === 1));
  expect(layOut({ shape: [6, 6, 3], bricks: hole }).batches[0].buried).toEqual([]);
});

test("slopes: no stud on the sloped half, and a brick next to that half is not buried", () => {
  // A 6 x 6 x 3 block of 2x2 bricks. One brick on an outer wall of the middle layer is a slope facing out (-x).
  const bricks: ReturnType<typeof brick>[] = [];
  for (let z = 0; z < 3; z++) for (let x = 0; x < 6; x += 2) for (let y = 0; y < 6; y += 2) bricks.push(brick(x, y, z, 2, 2));
  const wall = bricks.find((b) => b.x === 0 && b.y === 2 && b.z === 1)!;
  const withSlope = (dir: number) => layOut({ shape: [6, 6, 3], bricks: bricks.map((b) => (b === wall ? { ...b, kind: "slope" as const, dir } : b)) });
  const l = withSlope(2), slope = l.batches.find((b) => b.kind === "slope")!, plain = l.batches.find((b) => b.kind === undefined)!;
  expect(slope).toMatchObject({ w: 2, d: 2, dir: 2, bricks: [{ x: 0, y: 2, z: 1 }] });
  expect(plain.bricks.length).toBe(26);
  expect(plain.buried).toEqual([brick(2, 2, 1, 2, 2)]); // the full half of the slope still hides the center brick
  expect(withSlope(0).batches.find((b) => b.kind === undefined)!.buried).toEqual([]); // turned around, its sloped half does not
  // Studs: 36 per layer, minus the 2 on the sloped half.
  expect(l.open.data.length / 4 + [0, 1, 2].reduce((sum, z) => sum + l.coveredAt(z).length / 4, 0)).toBe(3 * 36 - 2);
  // An upside-down slope keeps all its studs, a round 2x2 brick too.
  const other = (kind: "slope" | "inverted" | "round") => layOut({ shape: [2, 2, 1], bricks: [{ ...brick(0, 0, 0, 2, 2), kind, dir: kind === "round" ? undefined : 0 }] });
  expect(other("inverted").open.data.length / 4).toBe(4);
  expect(other("round").open.data.length / 4).toBe(4);
  expect(other("slope").open.data.length / 4).toBe(2);
});
