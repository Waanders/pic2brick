/** Mesh in, finished brick model out. No web server, no AI. */
import { components } from "./connectivity.ts";
import { PipelineError } from "./errors.ts";
import { partsList } from "./export.ts";
import { at, coords, count, type Dims } from "./grid.ts";
import { hollow } from "./hollow.ts";
import { build } from "./layout.ts";
import type { Matrix, Mesh } from "./mesh.ts";
import { DEFAULTS, type Options } from "./options.ts";
import { INTERIOR_CODE, loadPalette, SOLID } from "./palette.ts";
import { KIND_NAMES, partFor, PLATE, ROUND, ROUND_PLATE, ROUND_PLATE_SIZES, ROUND_SIZES } from "./parts.ts";
import { plural, Repairer, type RepairReport } from "./repair.ts";
import { BRICK_MM, STUD_MM } from "./units.ts";
import { FREE, voxelize, type VoxelModel } from "./voxelize.ts";

export interface ResultBrick {
  x: number; y: number; z: number; w: number; d: number;
  part: string; color: number; // LDraw part number and color code
  interior: boolean;           // nobody can see it, any color works
  support: boolean;            // covers cells that are not in the original shape
  kind?: "slope" | "inverted" | "round" | "plate" | "cheese" | "round_plate" | "corner" | "corner_inverted"; // left out for a plain brick
  /** Slopes, also the small ones ("cheese"): index into DIRS (+x, +y, -x, -y) of the sloped side. A corner slope is also sloped toward the next direction in that list. */
  dir?: number;
  lift?: number;               // plates: how many thirds of a brick it lies above the floor of layer z (0 or 1)
}
export interface PartRow {
  part: string; name: string; color_code: number; color: string; hex: string; quantity: number; any_color: number;
}
/** Everything the viewer and the exports need, as plain JSON. */
export interface Result {
  options: Options;
  shape: Dims;
  mesh_to_grid: Matrix;
  colors: { code: number; name: string; hex: string }[];
  bricks: ResultBrick[];
  support_cells: [number, number, number][];
  warnings: string[];
  stats: {
    pieces: number; layers: number; cells: number;
    dimensions_cm: { width: number; depth: number; height: number };
    parts: PartRow[];
    single_connected: boolean; components: number; stable: boolean;
    pillars: number; hanging_bricks: number;
    repair: RepairReport;
    /** Set when the two halves of the model were made equal. match: how alike they were (0 to 1). twins: the share of bricks whose mirror image is also a brick. */
    symmetry: { axis: "x" | "y"; match: number; twins: number } | null;
  };
}
/** Step 2 is meshing to cells, step 3 is placing and repairing bricks. fraction is within the step. */
export type Progress = (step: 2 | 3, fraction: number) => void;

/** Is the center of mass above the footprint of the lowest layer? Assumes equal density. */
export function standsUp(filled: (i: number) => boolean, d: Dims): boolean {
  let n = 0, cx = 0, cy = 0;
  const base: [number, number][] = [];
  for (let i = 0; i < d[0] * d[1] * d[2]; i++) {
    if (!filled(i)) continue;
    const [x, y, z] = coords(d, i);
    n++; cx += x + 0.5; cy += y + 0.5;
    if (z === 0) base.push([x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]);
  }
  cx /= n; cy /= n;
  // Convex hull (monotone chain, counterclockwise), then check every edge.
  base.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (pts: [number, number][]) => {
    const h: [number, number][] = [];
    for (const p of pts) {
      while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
      h.push(p);
    }
    return h.slice(0, -1);
  };
  const hull = [...half(base), ...half(base.reverse())];
  return hull.every((p, i) => cross(p, hull[(i + 1) % hull.length], [cx, cy]) >= -1e-9);
}

/** Stage 3. Gives the same answer every time for the same input and options. */
export function bricksFromVoxels(input: VoxelModel, options: Partial<Options> = {}, progress?: Progress): Result {
  const opt = { ...DEFAULTS, ...options }, { dims } = input, warnings = [...input.warnings];
  if (!input.filled.subarray(0, dims[0] * dims[1]).includes(1)) throw new PipelineError("The model does not touch the ground.");
  let vox = input, pillars = 0;
  if (opt.hollow) {
    ({ model: vox, pillars } = hollow(input, opt.shell));
    if (count(vox.filled) === count(input.filled))
      warnings.push("The model is too thin to hollow at this wall thickness, so it stayed solid.");
  }
  const lay = build(vox.color.slice(), dims, { seed: opt.seed, ramp: vox.ramp, plates: vox.plates, mirror: vox.mirror, progress: (f) => progress?.(3, 0.9 * f) });
  const fix = new Repairer(lay).run((f) => progress?.(3, 0.9 + 0.1 * f)), { report } = fix;
  // A brick or plate that stands free on all four sides, in cells the mesh does not fill to the corners, becomes a round one.
  if (vox.soft)
    for (const b of lay.bricks.values()) {
      const flat = b.kind === PLATE;
      if ((b.kind && !flat) || b.w !== b.d || !(flat ? ROUND_PLATE_SIZES : ROUND_SIZES).includes(b.w)) continue;
      let round = true;
      for (let y = b.y - 1; y <= b.y + b.d && round; y++)
        for (let x = b.x - 1; x <= b.x + b.w && round; x++) {
          const own = x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.d, corner = (x < b.x || x >= b.x + b.w) && (y < b.y || y >= b.y + b.d);
          if (own) round = vox.soft[at(dims, x, y, b.z)] === 1;
          else if (!corner && x >= 0 && y >= 0 && x < dims[0] && y < dims[1]) round = lay.ids[at(dims, x, y, b.z)] < 0;
        }
      if (round) b.kind = flat ? ROUND_PLATE : ROUND;
    }

  const palette = loadPalette(opt.palette);
  let hanging = 0;
  const bricks = [...lay.bricks.values()].sort((a, b) => a.z - b.z || a.y - b.y || a.x - b.x).flatMap((b): ResultBrick[] => {
    let below = b.z === 0;
    for (let x = b.x; x < b.x + b.w && !below; x++) for (let y = b.y; y < b.y + b.d; y++) below ||= lay.holds(at(dims, x, y, b.z - 1));
    if (!below) hanging++;
    const support = fix.isSupport(b);
    const one: ResultBrick = {
      x: b.x, y: b.y, z: b.z, w: b.w, d: b.d, part: partFor(b).ldraw,
      color: b.color === FREE ? INTERIOR_CODE : palette.colors[b.color].code, interior: b.color === FREE && !support, support,
      ...(b.kind ? { kind: KIND_NAMES[b.kind] as ResultBrick["kind"] } : {}), ...(b.dir === undefined ? {} : { dir: b.dir }),
    };
    // A stack of plates is one entry in the layout and one part per plate in the result.
    return b.n ? Array.from({ length: b.n }, (_, lift) => ({ ...one, lift })) : [one];
  });
  let twins = 0;
  if (lay.mirror) for (const [id, b] of lay.bricks) if (lay.twin(id) >= 0) twins += b.n ?? 1; // a stack of plates counts per plate
  const filled = (i: number) => lay.ids[i] >= 0, stable = standsUp(filled, dims), { n } = components(lay);
  if (hanging) warnings.push(`${plural(hanging, "brick")} with nothing underneath. Clip these to the layer above before placing that layer.`);
  if (!stable) warnings.push("The model may tip over: its center of mass is not above its base. Consider a baseplate or stand.");
  if (report.recolored_cells) warnings.push(`${plural(report.recolored_cells, "visible cell")} got a neighboring color so that a brick could lock parts together.`);
  if (report.support_bricks) warnings.push(`${plural(report.support_bricks, "brick")} added outside the original shape, to hold loose parts up.`);
  warnings.push(...fix.unresolved);

  const cm = (cells: number, mm: number) => Math.round(cells * mm) / 10;
  // The top layer may hold only plates or small slopes, which end below the top of their cell. In thirds of a brick, without the studs.
  const top = bricks.reduce((m, b) => Math.max(m, 3 * b.z + (b.kind === "plate" || b.kind === "round_plate" ? (b.lift ?? 0) + 1 : b.kind === "cheese" ? 2 : 3)), 0);
  return {
    options: opt, shape: dims, mesh_to_grid: vox.meshToGrid,
    colors: [...new Set(bricks.map((b) => b.color))].sort((a, b) => a - b).map((c) => ({ code: c, name: SOLID.get(c)!.name, hex: SOLID.get(c)!.hex })),
    bricks,
    support_cells: [...fix.support.keys()].filter((i) => fix.support[i]).map((i) => coords(dims, i)),
    warnings,
    stats: {
      pieces: bricks.length, layers: dims[2], cells: bricks.reduce((s, b) => s + (b.lift ? 0 : b.w * b.d), 0),
      dimensions_cm: { width: cm(dims[0], STUD_MM), depth: cm(dims[1], STUD_MM), height: cm(top / 3, BRICK_MM) },
      parts: partsList(bricks),
      single_connected: n === 1, components: n, stable, pillars, hanging_bricks: hanging, repair: report,
      symmetry: vox.mirror ? { axis: vox.mirror.axis === 0 ? "x" : "y", match: Math.round(vox.mirror.match * 1000) / 1000, twins: Math.round((twins / Math.max(bricks.length, 1)) * 1000) / 1000 } : null,
    },
  };
}

export function run(mesh: Mesh, options: Partial<Options> = {}, progress?: Progress): Result {
  const opt = { ...DEFAULTS, ...options };
  progress?.(2, 0);
  const vox = voxelize(mesh, opt.size, loadPalette(opt.palette), { up: opt.up, yaw: opt.yaw, symmetry: opt.symmetry, slopes: opt.slopes });
  return bricksFromVoxels(vox, opt, progress);
}
