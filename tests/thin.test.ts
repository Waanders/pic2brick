import { expect, test } from "vitest";
import { label } from "../pipeline/grid.ts";
import { loadMesh } from "../pipeline/mesh.ts";
import { loadPalette } from "../pipeline/palette.ts";
import { voxelize } from "../pipeline/voxelize.ts";
import { samplePath } from "./helpers.ts";

test.each([16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64])("the robot keeps its antenna at %i studs", async (size) => {
  // The ball on top is thick enough to fill cells, the rod below it is not.
  const v = voxelize(await loadMesh(samplePath("robot")), size, loadPalette());
  expect(v.dims[2]).toBeGreaterThanOrEqual((size * 8) / 9.6 - 1);
  expect(label(v.filled, v.dims).sizes.length).toBe(2);
  expect(v.warnings).toEqual([]);
});
