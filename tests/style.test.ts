/** Building the way a set is built: equal halves, slopes and round bricks. Checked from the result alone where possible. */
import { BoxGeometry, type BufferGeometry, CylinderGeometry } from "three";
import { expect, test } from "vitest";
import { toLdr } from "../pipeline/export.ts";
import { loadMesh, type Mesh } from "../pipeline/mesh.ts";
import { loadPalette, type Triple } from "../pipeline/palette.ts";
import { bricksFromVoxels, type Result, type ResultBrick } from "../pipeline/pipeline.ts";
import { part, SHAPES } from "../pipeline/shapes.ts";
import { voxelize, type VoxelOptions } from "../pipeline/voxelize.ts";
import { cellsFromLdr, checkAll, each, samplePath, slopedCells } from "./helpers.ts";

const PAL = loadPalette(), RED: Triple = [180, 0, 0], BLUE: Triple = [0, 85, 191];
const mesh = (...parts: [BufferGeometry, Triple][]): Mesh => ({ yUp: false, parts: parts.map(([g, c]) => part(g, c)) });
/** Sides at the angle of a slope part: one stud inward for every brick up. A brick is 1.2 studs high. */
const pyramid = () => mesh([new CylinderGeometry(0, 10 * Math.SQRT2, 12, 4).rotateY(Math.PI / 4).rotateX(Math.PI / 2).translate(3, 1, 6), RED]);
const block = () => mesh([new BoxGeometry(20, 12, 9.6).translate(0, 0, 4.8), RED]);
/** No mirror plane along the grid. */
const ell = () => mesh([new BoxGeometry(16, 4, 4.8).translate(8, 2, 2.4), RED], [new BoxGeometry(4, 10, 4.8).translate(2, 5, 2.4), RED]);
/** An 8 x 8 base, two bricks high, with a pole of three bricks on it. */
const pole = (g: BufferGeometry, dx = 0, dy = 0) => mesh([new BoxGeometry(8, 8, 2.4).translate(0, 0, 1.2), RED], [g.translate(dx, dy, 4.2), BLUE]);
const round = (r: number) => new CylinderGeometry(r, r, 3.6, 64).rotateX(Math.PI / 2);

function run(m: Mesh, size: number, options: VoxelOptions = {}) {
  const vox = voxelize(m, size, PAL, options), res = bricksFromVoxels(vox, { size, ...options });
  checkAll(res, vox);
  return { vox, res };
}
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
/** The mirror image of a brick across the middle of the grid. */
function flip(b: ResultBrick, shape: readonly number[], axis: "x" | "y"): ResultBrick {
  const q = axis === "x" ? 0 : 1, turned = b.dir !== undefined && b.dir % 2 === q ? (b.dir + 2) % 4 : b.dir;
  return axis === "x" ? { ...b, x: shape[0] - b.x - b.w, dir: turned } : { ...b, y: shape[1] - b.y - b.d, dir: turned };
}
/** The share of bricks whose mirror image is also a brick. With colors: of the same color too. */
function twins(res: Result, colors = false): number {
  const key = (b: ResultBrick) => [b.x, b.y, b.z, b.w, b.d, b.kind, b.dir, colors ? b.color : 0].join();
  const have = new Set(res.bricks.map(key));
  return res.bricks.filter((b) => have.has(key(flip(b, res.shape, res.stats.symmetry!.axis)))).length / res.bricks.length;
}
/** Does the sloped side of this slope point away from the middle of the model? */
function outward(b: ResultBrick, shape: readonly number[]): boolean {
  const [dx, dy] = DIRS[b.dir!];
  return dx * (b.x + b.w / 2 - shape[0] / 2) + dy * (b.y + b.d / 2 - shape[1] / 2) > 0;
}
const count = (res: Result, kind?: string) => res.bricks.filter((b) => b.kind === kind).length;

test.each([15, 16, 24, 33])("a ball of %i studs: the mirror plane lies between two studs and both halves are equal", (size) => {
  const { vox, res } = run(SHAPES.sphere(), size);
  const [nx] = vox.dims, { axis } = res.stats.symmetry!;
  expect(vox.dims[axis === "x" ? 0 : 1] % 2).toBe(0);
  expect(Math.max(...vox.dims)).toBeLessThanOrEqual(size);
  each(vox.dims, (x, y, z, i) => {
    const j = axis === "x" ? i + nx - 1 - 2 * x : i + (vox.dims[1] - 1 - 2 * y) * nx;
    if (vox.filled[i] !== vox.filled[j] || vox.color[i] !== vox.color[j]) throw new Error(`cell ${x},${y},${z} differs from its mirror image`);
  });
  expect(twins(res, true)).toBe(1);
  expect(res.stats.symmetry).toMatchObject({ match: expect.closeTo(1, 2), twins: 1 });
});

test("the samples: most bricks have a mirror image, and the reported share is right", async () => {
  for (const [name, least] of [["duck", 0.97], ["robot", 0.85], ["avocado", 0.8]] as const) {
    const { res } = run(await loadMesh(samplePath(name)), 40);
    expect(res.stats.symmetry!.twins, name).toBeGreaterThan(least);
    expect(res.stats.symmetry!.twins, name).toBeCloseTo(twins(res), 3);
  }
});

test("without a mirror plane, or when switched off, nothing is mirrored", () => {
  expect(run(ell(), 20)).toMatchObject({ vox: { mirror: undefined }, res: { stats: { symmetry: null } } });
  const off = run(SHAPES.sphere(), 15, { symmetry: false });
  expect(off).toMatchObject({ vox: { mirror: undefined, dims: [15, 15, 13] }, res: { stats: { symmetry: null }, options: { symmetry: false } } });
});

test("what exists on one side only stays on that side", () => {
  const { vox, res } = run(pole(new BoxGeometry(1, 1, 3.6), 2.5, 2.5), 8);
  expect(vox.mirror).toBeDefined();
  expect(res.bricks.filter((b) => b.z >= 2).map((b) => [b.x, b.y, b.w, b.d])).toEqual([[6, 6, 1, 1], [6, 6, 1, 1], [6, 6, 1, 1]]);
});

test("slanted sides get slopes that point outward, a block gets none", () => {
  const { res } = run(pyramid(), 20), slopes = res.bricks.filter((b) => b.kind === "slope");
  expect(res.shape).toEqual([20, 20, 9]);
  expect(slopes.length).toBeGreaterThan(80);
  expect(slopes.filter((b) => !outward(b, res.shape))).toEqual([]);
  expect(count(res, "inverted")).toBe(0);
  // Every side has them on every layer but the top one, and each sits at the edge of its layer.
  for (let z = 0; z < 8; z++) expect(new Set(slopes.filter((b) => b.z === z).map((b) => b.dir)).size, `layer ${z}`).toBe(4);
  for (const b of slopes) expect([b.x + b.w, b.y + b.d, 20 - b.x, 20 - b.y][b.dir!], JSON.stringify(b)).toBe(20 - b.z);

  expect(run(block(), 20).res.bricks.filter((b) => b.kind)).toEqual([]);
  expect(run(pyramid(), 20, { slopes: false }).res.bricks.filter((b) => b.kind)).toEqual([]);
});

test("a ball: slopes on the upper half, upside-down slopes on the lower half", () => {
  const { res } = run(SHAPES.sphere(), 24), middle = res.shape[2] / 2;
  expect(count(res, "slope")).toBeGreaterThan(60);
  expect(count(res, "inverted")).toBeGreaterThan(60);
  for (const b of res.bricks.filter((b) => b.dir !== undefined)) {
    expect(outward(b, res.shape), JSON.stringify(b)).toBe(true);
    expect(b.z >= middle, JSON.stringify(b)).toBe(b.kind === "slope");
  }
});

test("a slope faces the same way in the building file, for all four directions and both kinds", () => {
  const bricks: ResultBrick[] = [];
  for (const [kind, part, w] of [["slope", "3040b", 1], ["slope", "3037", 4], ["inverted", "3665a", 1], ["inverted", "3660a", 2]] as const)
    for (let dir = 0; dir < 4; dir++)
      bricks.push({ x: 6 * bricks.length, y: 3, z: bricks.length % 3, w: dir % 2 ? w : 2, d: dir % 2 ? 2 : w, part, color: 4, interior: false, support: false, kind, dir });
  const cells = cellsFromLdr(toLdr(bricks));
  expect(cells.size).toBe(bricks.reduce((sum, b) => sum + b.w * b.d, 0));
  expect([...cells.sloped].map(([k, kind]) => `${k} ${kind}`).sort()).toEqual(bricks.flatMap((b) => slopedCells(b).map((k) => `${k} ${b.kind}`)).sort());
});

test("a round pole gets round bricks, a square one does not", () => {
  const top = (m: Mesh, options?: VoxelOptions) => run(m, 8, options).res.bricks.filter((b) => b.z >= 2).map((b) => `${b.part} at ${b.x},${b.y}`);
  expect(top(pole(round(1)))).toEqual(Array(3).fill("3941 at 3,3"));
  expect(top(pole(new BoxGeometry(2, 2, 3.6)))).toEqual(Array(3).fill("3003 at 3,3"));
  expect(top(pole(round(0.5), 2.5, 2.5))).toEqual(Array(3).fill("3062b at 6,6"));
  expect(top(pole(new BoxGeometry(1, 1, 3.6), 2.5, 2.5))).toEqual(Array(3).fill("3005 at 6,6"));
  expect(top(pole(round(1)), { slopes: false })).toEqual(Array(3).fill("3003 at 3,3"));
});
