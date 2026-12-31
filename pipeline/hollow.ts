/** Optional hollowing, with internal pillars under wide ceilings. */
import { at, erode } from "./grid.ts";
import { EMPTY, type VoxelModel } from "./voxelize.ts";

/**
 * Remove hidden cells deeper than `shell`. Depth uses the full 3 x 3 x 3 neighborhood, so on
 * a slope the shell of one layer always overlaps the shell of the next. A ceiling cell further
 * than maxSpan studs from a wall or pillar gets a 2 x 2 pillar down to the first solid cell.
 * In a mirrored model every pillar gets its mirror image.
 */
export function hollow(model: VoxelModel, shell = 2, maxSpan = 4): { model: VoxelModel; pillars: number } {
  if (shell < 1) throw new Error("Shell thickness must be at least 1");
  const { dims, filled } = model, [nx, ny, nz] = dims;
  let hole = filled;
  for (let i = 0; i < shell; i++) hole = erode(hole, dims);
  let pillars = 0;
  for (let z = nz - 2; z >= 0; z--)
    for (;;) {
      const far = wallDistance((x, y) => hole[at(dims, x, y, z)] === 1, nx, ny);
      let best = maxSpan, bx = -1, by = -1;
      for (let x = 0; x < nx; x++)
        for (let y = 0; y < ny; y++)
          if (far[x + nx * y] > best && !hole[at(dims, x, y, z + 1)]) { best = far[x + nx * y]; bx = x; by = y; }
      if (bx < 0) break;
      const { mirror } = model, spots = [[bx, by]];
      if (mirror) spots.push(mirror.axis === 0 ? [mirror.sum - bx - 1, by] : [bx, mirror.sum - by - 1]);
      for (const [px, py] of spots) {
        let cut = false;
        for (const x of [px, px + 1])
          for (const y of [py, py + 1])
            for (let k = z; x >= 0 && y >= 0 && x < nx && y < ny && k >= 0 && hole[at(dims, x, y, k)]; k--) { hole[at(dims, x, y, k)] = 0; cut = true; }
        pillars += +cut;
      }
    }
  return {
    pillars,
    model: {
      ...model, warnings: [...model.warnings],
      filled: filled.map((f, i) => f & (hole[i] ^ 1)), color: model.color.map((c, i) => (hole[i] ? EMPTY : c)),
    },
  };
}

/** Chessboard distance from each open cell to the nearest closed one or the border. */
export function wallDistance(open: (x: number, y: number) => boolean, nx: number, ny: number): Int32Array {
  const d = new Int32Array(nx * ny);
  const get = (x: number, y: number) => (x < 0 || y < 0 || x >= nx || y >= ny ? 0 : d[x + nx * y]);
  for (let y = 0; y < ny; y++)
    for (let x = 0; x < nx; x++)
      d[x + nx * y] = open(x, y) ? 1 + Math.min(get(x - 1, y), get(x - 1, y - 1), get(x, y - 1), get(x + 1, y - 1)) : 0;
  for (let y = ny - 1; y >= 0; y--)
    for (let x = nx - 1; x >= 0; x--)
      if (d[x + nx * y]) d[x + nx * y] = Math.min(d[x + nx * y], 1 + Math.min(get(x + 1, y), get(x + 1, y + 1), get(x, y + 1), get(x - 1, y + 1)));
  return d;
}
