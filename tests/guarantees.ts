/** The four guarantees for one model at several sizes. Split over files so that they run in parallel. */
import { expect, test } from "vitest";
import { toLdr } from "../pipeline/export.ts";
import { hollow } from "../pipeline/hollow.ts";
import { loadMesh } from "../pipeline/mesh.ts";
import { loadPalette } from "../pipeline/palette.ts";
import { bricksFromVoxels } from "../pipeline/pipeline.ts";
import { SHAPES } from "../pipeline/shapes.ts";
import { FREE, voxelize } from "../pipeline/voxelize.ts";
import { cellKey, cellsFromLdr, cellsOf, checkAll, each, HIDDEN_ONLY, samplePath, slopedCells } from "./helpers.ts";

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
    // Slopes face the same way in the file as in the result.
    const sloped = res.bricks.flatMap((b) => slopedCells(b).map((k) => `${k} ${b.kind}`)).sort();
    expect([...fromLdr.sloped].map(([k, kind]) => `${k} ${kind}`).sort()).toEqual(sloped);
    // Small slopes too, and every cell has as many plates in the file as in the result.
    const small = res.bricks.filter((b) => b.kind === "cheese").flatMap((b) => cellsOf(b).map((k) => `${k} ${b.dir}`)).sort();
    expect([...fromLdr.cheese].map(([k, dir]) => `${k} ${dir}`).sort()).toEqual(small);
    const plates = new Map<string, number>();
    for (const b of res.bricks) if (b.kind === "plate" || b.kind === "round_plate") for (const k of cellsOf(b)) plates.set(k, (plates.get(k) ?? 0) + 1);
    expect([...fromLdr.plates].sort()).toEqual([...plates].sort());
    // Visible colors are right, apart from the cells reported as recolored.
    let wrong = 0, visible = 0;
    each(vox.dims, (x, y, z, i) => {
      if (vox.color[i] < 0) return;
      visible++;
      wrong += +(fromJson.get(cellKey(x, y, z)) !== loadPalette().colors[vox.color[i]].code);
    });
    // Wide bricks only where every cell is hidden.
    const model = hollowed ? hollow(vox).model : vox;
    for (const b of res.bricks.filter((b) => HIDDEN_ONLY.includes(b.part)))
      for (let x = b.x; x < b.x + b.w; x++) for (let y = b.y; y < b.y + b.d; y++)
        if (model.color[x + vox.dims[0] * (y + vox.dims[1] * b.z)] !== FREE) throw new Error(`a visible cell under wide brick ${JSON.stringify(b)}`);
    expect(wrong).toBe(res.stats.repair.recolored_cells);
    expect(wrong).toBeLessThanOrEqual(0.03 * visible + 2);
  }, 120_000); // the large cases take 20 to 30 seconds on their own, and more while other test files run
}
export const SMALL: [number, boolean][] = [[16, false], [16, true], [32, false], [32, true]];
