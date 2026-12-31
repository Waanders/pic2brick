import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Document, NodeIO } from "@gltf-transform/core";
import sharp from "sharp";
import { BoxGeometry, type BufferGeometry, CylinderGeometry, SphereGeometry } from "three";
import { describe, expect, test } from "vitest";
import { at, type Dims, exposed, label } from "../pipeline/grid.ts";
import { hollow, wallDistance } from "../pipeline/hollow.ts";
import { bounds, loadMesh, type Mesh, transform } from "../pipeline/mesh.ts";
import { loadPalette, SOLID, srgbToLab, srgbToLinear, type Triple } from "../pipeline/palette.ts";
import { part, SHAPES } from "../pipeline/shapes.ts";
import { EMPTY, voxelize, type VoxelModel } from "../pipeline/voxelize.ts";
import { each, grid } from "./helpers.ts";

const PAL = loadPalette(), GRAY: Triple = [100, 100, 100];
const RED = PAL.nearest(...srgbToLab([255, 0, 0])), BLUE = PAL.nearest(...srgbToLab([0, 0, 255]));
const solid = (...g: BufferGeometry[]): Mesh => ({ yUp: false, parts: g.map((x) => part(x, GRAY)) });
const cells = (v: VoxelModel) => v.filled.reduce((s, f) => s + f, 0);
/** The volume in cells: a plate counts for a third, a small slope for its own volume (0.4), a sloped cell for a whole one as before. */
const volumeOf = (v: VoxelModel) => v.filled.reduce((s, f, i) => s + (v.plates?.[i] ? v.plates[i] / 3 : v.ramp && v.ramp[i] > 8 ? 0.4 : f), 0);
const layer = (v: VoxelModel, z: number) => { const s = v.dims[0] * v.dims[1]; return v.color.slice(z * s, (z + 1) * s); };
const colors = (c: ArrayLike<number>) => [...new Set(Array.from(c).filter((i) => i >= 0))];

test("the palette comes from LDConfig", () => {
  expect(SOLID.get(4)).toMatchObject({ name: "Red", hex: "#B40000" });
  expect(SOLID.get(71)!.name).toBe("Light Bluish Grey");
  for (const c of [0, 15, 19, 70, 72]) expect(SOLID.has(c)).toBe(true);
  PAL.lab.forEach((lab, i) => expect(PAL.nearest(...lab)).toBe(i)); // each color is nearest to itself
});

test("CIELAB conversion matches known values", () => {
  // sRGB red and blue under D65, as listed by common color calculators.
  srgbToLab([255, 0, 0]).forEach((v, i) => expect(v).toBeCloseTo([53.24, 80.09, 67.2][i], 1));
  srgbToLab([0, 0, 255]).forEach((v, i) => expect(v).toBeCloseTo([32.3, 79.19, -107.86][i], 1));
});

test("a sphere is solid, with the right volume, proportions and colors", () => {
  const v = voxelize(SHAPES.sphere(), 32, PAL), volume = (4 / 3) * Math.PI * 128 ** 3;
  expect(Math.abs((volumeOf(v) * 8 * 8 * 9.6) / volume - 1)).toBeLessThan(0.02);
  expect(v.dims.slice(0, 2)).toEqual([32, 32]);
  expect([26, 27]).toContain(v.dims[2]);
  const names = (c: ArrayLike<number>) => colors(c).map((i) => PAL.colors[i].name).sort();
  expect(names(v.color)).toEqual(["Red", "White"]);
  expect(names(layer(v, v.dims[2] - 1))).toEqual(["Red"]);
  expect(names(layer(v, 0))).toEqual(["White"]);
  // No enclosed holes: all empty cells, plus a border, are one group.
  const big = v.dims.map((n) => n + 2) as unknown as Dims, open = new Uint8Array(big[0] * big[1] * big[2]).fill(1);
  each(v.dims, (x, y, z, i) => { open[at(big, x + 1, y + 1, z + 1)] = 1 - v.filled[i]; });
  expect(label(open, big).sizes.length).toBe(2);
});

test("a torus keeps its hole", () => {
  const v = voxelize(SHAPES.torus(), 32, PAL);
  for (let z = 0; z < v.dims[2]; z++) expect(v.filled[at(v.dims, 16, 16, z)]).toBe(0);
});

test("the longest side counts, also when it is the height", () => {
  expect(voxelize(solid(new BoxGeometry(1, 1, 4)), 24, PAL).dims).toEqual([6, 6, 20]); // 24 studs = 192 mm = 20 bricks
});

/** Write geometries as a .glb with vertex colors or a texture, then read it back. */
async function viaGlb(items: { g: BufferGeometry; color?: Triple; image?: Uint8Array }[]): Promise<Mesh> {
  const doc = new Document(), buffer = doc.createBuffer(), scene = doc.createScene();
  for (const { g, color, image } of items) {
    const attr = (name: string, type: "VEC2" | "VEC3") => doc.createAccessor().setType(type).setArray(new Float32Array(g.getAttribute(name).array)).setBuffer(buffer);
    const n = g.getAttribute("position").count, prim = doc.createPrimitive().setAttribute("POSITION", attr("position", "VEC3"))
      .setIndices(doc.createAccessor().setType("SCALAR").setArray(Uint32Array.from(g.getIndex()!.array)).setBuffer(buffer));
    if (color) prim.setAttribute("COLOR_0", doc.createAccessor().setType("VEC3").setBuffer(buffer)
      .setArray(Float32Array.from({ length: 3 * n }, (_, i) => srgbToLinear(color[i % 3] / 255))));
    if (image) prim.setAttribute("TEXCOORD_0", attr("uv", "VEC2"))
      .setMaterial(doc.createMaterial().setBaseColorTexture(doc.createTexture().setImage(image as Uint8Array<ArrayBuffer>).setMimeType("image/png")));
    scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  }
  return loadMesh(await new NodeIO().writeBinary(doc));
}

test("a .glb is y-up and keeps its vertex colors", async () => {
  const v = voxelize(await viaGlb([
    { g: new BoxGeometry(4, 1, 4), color: [0, 0, 255] },
    { g: new BoxGeometry(1, 5, 1).translate(0, 3, 0), color: [255, 0, 0] },
  ]), 24, PAL);
  const area = (z: number) => layer(v, z).filter((c) => c !== EMPTY).length, top = v.dims[2] - 1;
  expect(area(0)).toBeGreaterThan(4 * area(top));
  expect(colors(layer(v, top))).toEqual([RED]);
  expect(colors(layer(v, 0))).toEqual([BLUE]);
});

test("the texture is not upside down", async () => {
  // Top half of the image red, bottom half blue. In glTF, v = 0 is the top row.
  const pixels = Buffer.alloc(8 * 8 * 3);
  for (let i = 0; i < 64; i++) pixels[3 * i + (i < 32 ? 0 : 2)] = 255;
  const image = new Uint8Array(await sharp(pixels, { raw: { width: 8, height: 8, channels: 3 } }).png().toBuffer());
  const g = new BoxGeometry(1, 1, 1), pos = g.getAttribute("position"), uv = g.getAttribute("uv");
  for (let i = 0; i < pos.count; i++) uv.setXY(i, 0.5, pos.getY(i) > 0 ? 0.001 : 0.999);
  const v = voxelize(await viaGlb([{ g, image }]), 12, PAL);
  expect(colors(layer(v, v.dims[2] - 1))).toEqual([RED]);
  expect(colors(layer(v, 0))).toEqual([BLUE]);
});

describe("imperfect meshes stay solid", () => {
  const ball = () => solid(new SphereGeometry(1, 64, 32)), good = cells(voxelize(ball(), 24, PAL));
  const near = (m: Mesh) => expect(Math.abs(cells(voxelize(m, 24, PAL)) / good - 1)).toBeLessThan(0.03);
  test("holes", () => {
    const m = ball(), [p] = m.parts, faces = p.indices.length / 3;
    p.indices = p.indices.filter((_, i) => (Math.floor(i / 3) * 7919) % faces >= 60); // drops 60 scattered triangles
    expect(p.indices.length / 3).toBe(faces - 60);
    near(m);
  });
  test("every third triangle flipped", () => {
    const m = ball(), { indices } = m.parts[0];
    for (let i = 0; i < indices.length; i += 9) [indices[i], indices[i + 1]] = [indices[i + 1], indices[i]];
    near(m);
  });
  test("a second closed surface inside", () => near(solid(new SphereGeometry(1, 64, 32), new SphereGeometry(0.6, 32, 16))));
});

test("a thin pole is kept and attached", () => {
  const pole = new CylinderGeometry(0.12, 0.12, 8.1, 16).rotateX(Math.PI / 2).translate(1.1, 1.3, 5.95);
  const v = voxelize(solid(new BoxGeometry(10, 10, 4), pole), 20, PAL);
  expect([1, 2]).toContain(layer(v, v.dims[2] - 2).filter((c) => c !== EMPTY).length);
  expect(label(v.filled, v.dims).sizes.length).toBe(2);
});

test("the transform maps the mesh onto the grid", () => {
  for (const yaw of [0, 90]) {
    const mesh = SHAPES.tee(), v = voxelize(mesh, 32, PAL, { yaw }), { lo, hi } = bounds(transform(mesh, v.meshToGrid));
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(lo[i])).toBeLessThanOrEqual(0.75);
      // On top a cell is used from a sixth full, for a plate.
      expect(Math.abs(hi[i] - v.dims[i])).toBeLessThanOrEqual(i === 2 ? 5 / 6 : 0.75);
    }
    expect(v.dims[0] > v.dims[1]).toBe(yaw === 0);
  }
});

test("only visible cells carry a color", () => {
  const plain = voxelize(SHAPES.sphere(), 24, PAL, { slopes: false }), sloped = voxelize(SHAPES.sphere(), 24, PAL);
  expect(sloped.ramp!.some((code) => code > 0)).toBe(true);
  for (const v of [plain, sloped]) {
    // You can look past the sloped half of a slope part, and over a plate, so such a cell counts as open for its neighbors, and is visible itself.
    const open = (i: number) => !!v.ramp?.[i] || !!v.plates?.[i];
    const full = v.filled.map((f, i) => +(f && !open(i))), seen = exposed(full, v.dims);
    expect(v.plates?.some((n) => n > 0) ?? false).toBe(v === sloped);
    v.color.forEach((c, i) => {
      const visible = !!seen[i] || open(i);
      if (c >= 0 !== visible || (c === EMPTY) !== !v.filled[i]) throw new Error(`cell ${i}: color ${c}, visible ${visible}`);
    });
  }
});

test.each([1, 2, 3])("hollowing with a shell of %i keeps the outside and limits the ceiling span", (shell) => {
  const v = grid([32, 32, 14], () => true), { model: h, pillars } = hollow(v, shell);
  expect(cells(h)).toBeLessThan(0.75 * cells(v));
  expect(pillars).toBeGreaterThan(0);
  const seen = exposed(v.filled, v.dims), open = (x: number, y: number, z: number) => { const i = at(v.dims, x, y, z); return v.filled[i] > h.filled[i]; };
  expect(seen.some((s, i) => s && !h.filled[i])).toBe(false);
  let widest = 0;
  for (let z = 0; z < v.dims[2] - 1; z++) {
    const far = wallDistance((x, y) => open(x, y, z), v.dims[0], v.dims[1]);
    for (let y = 0; y < v.dims[1]; y++) for (let x = 0; x < v.dims[0]; x++)
      if (open(x, y, z) && !open(x, y, z + 1)) widest = Math.max(widest, far[x + v.dims[0] * y]);
  }
  expect(widest).toBeLessThanOrEqual(4);
});

test("bad input gives readable errors", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "p2b-")), "x.glb");
  writeFileSync(file, "not a glb");
  await expect(loadMesh(file)).rejects.toThrow("damaged");
  await expect(loadMesh("x.txt")).rejects.toThrow("Unsupported");
  expect(() => voxelize(SHAPES.sphere(), 500, PAL)).toThrow("between");
});
