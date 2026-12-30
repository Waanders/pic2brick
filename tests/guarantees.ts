/** The four guarantees for one model at several sizes. Split over files so that they run in parallel. */
import { expect, test } from "vitest";
import { toLdr } from "../pipeline/export.ts";
import { hollow } from "../pipeline/hollow.ts";
import { loadMesh } from "../pipeline/mesh.ts";
import { loadPalette } from "../pipeline/palette.ts";
import { bricksFromVoxels } from "../pipeline/pipeline.ts";
import { SHAPES } from "../pipeline/shapes.ts";
import { voxelize } from "../pipeline/voxelize.ts";
import { cellKey, cellsFromLdr, checkAll, each, samplePath } from "./helpers.ts";

export function guarantees(name: string, cases: [size: number, hollow: boolean][]): void {
  test.each(cases)(`${name} at %i studs, hollow: %s`, async (size, hollowed) => {
    const vox = voxelize(SHAPES[name]?.() ?? (await loadMesh(samplePath(name))), size, loadPalette());
    const res = bricksFromVoxels(vox, { size, hollow: hollowed });
    const at = checkAll(res, hollowed ? hollow(vox).model : vox);
    // The .ldr parses and describes exactly the same cells and colors.
    const fromJson = new Map([...at].map(([k, i]) => [k, res.bricks[i].color]));
    const fromLdr = cellsFromLdr(toLdr(res.bricks));
    expect(fromLdr.size).toBe(fromJson.size);
    expect([...fromJson].filter(([k, c]) => fromLdr.get(k) !== c)).toEqual([]);
    // Visible colors are right, apart from the cells reported as recolored.
    let wrong = 0, visible = 0;
    each(vox.dims, (x, y, z, i) => {
      if (vox.color[i] < 0) return;
      visible++;
      wrong += +(fromJson.get(cellKey(x, y, z)) !== loadPalette().colors[vox.color[i]].code);
    });
    expect(wrong).toBe(res.stats.repair.recolored_cells);
    expect(wrong).toBeLessThanOrEqual(0.03 * visible + 2);
  });
}
export const SMALL: [number, boolean][] = [[16, false], [16, true], [32, false], [32, true]];
