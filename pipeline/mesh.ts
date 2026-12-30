/** Load a GLB or glTF file into plain arrays, with everything needed to look up surface colors. */
import { Accessor, type Material, type mat4, NodeIO, type Primitive } from "@gltf-transform/core";
import { KHRONOS_EXTENSIONS, EXTTextureWebP } from "@gltf-transform/extensions";
import { existsSync } from "node:fs";
import { extname } from "node:path";
import sharp from "sharp";
import { PipelineError } from "./errors.ts";
import { srgbToLinear, type Triple } from "./palette.ts";

const MAX_FACES = 5_000_000;

export interface Image { width: number; height: number; rgb: Uint8Array }
/** One primitive. Surface color = factor * texture(uv) * vertex color, all in linear RGB. */
export interface MeshPart {
  positions: Float64Array;
  indices: Uint32Array;
  factor: Triple;
  uv?: Float32Array;
  image?: Image;          // sRGB
  vertexRgb?: Float32Array; // linear
}
export interface Mesh { parts: MeshPart[]; yUp: boolean }

/** Row-major 4 x 4. */
export type Matrix = number[][];
export const multiply = (a: Matrix, b: Matrix): Matrix =>
  a.map((row) => b[0].map((_, j) => row.reduce((s, v, k) => s + v * b[k][j], 0)));

export function transform(mesh: Mesh, m: Matrix): Mesh {
  return {
    yUp: mesh.yUp,
    parts: mesh.parts.map((p) => {
      const s = p.positions, out = new Float64Array(s.length);
      for (let i = 0; i < s.length; i += 3)
        for (let r = 0; r < 3; r++) out[i + r] = m[r][0] * s[i] + m[r][1] * s[i + 1] + m[r][2] * s[i + 2] + m[r][3];
      return { ...p, positions: out };
    }),
  };
}

/** Bounding box of the vertices that triangles use. */
export function bounds(mesh: Mesh): { lo: Triple; hi: Triple } {
  const lo: Triple = [Infinity, Infinity, Infinity], hi: Triple = [-Infinity, -Infinity, -Infinity];
  for (const p of mesh.parts)
    for (const v of p.indices)
      for (let k = 0; k < 3; k++) {
        const c = p.positions[3 * v + k];
        if (c < lo[k]) lo[k] = c;
        if (c > hi[k]) hi[k] = c;
      }
  return { lo, hi };
}

function triangles(prim: Primitive, vertices: number): Uint32Array {
  const idx = prim.getIndices()?.getArray() ?? Uint32Array.from({ length: vertices }, (_, i) => i);
  const mode = prim.getMode();
  if (mode === 4) return Uint32Array.from(idx.subarray(0, idx.length - (idx.length % 3)));
  if (mode !== 5 && mode !== 6) return new Uint32Array(); // points and lines have no surface
  const out: number[] = [];
  for (let i = 0; i + 2 < idx.length; i++) {
    if (mode === 6) out.push(idx[0], idx[i + 1], idx[i + 2]);
    else out.push(idx[i], idx[i + 1 + (i % 2)], idx[i + 2 - (i % 2)]);
  }
  return Uint32Array.from(out);
}

const flat = (a: Accessor): Float32Array => {
  const n = a.getElementSize(), out = new Float32Array(a.getCount() * n), el: number[] = [];
  for (let i = 0; i < a.getCount(); i++) out.set(a.getElement(i, el), i * n); // getElement undoes normalization
  return out;
};

export async function loadMesh(source: string | Uint8Array): Promise<Mesh> {
  const io = new NodeIO().registerExtensions([...KHRONOS_EXTENSIONS, EXTTextureWebP]);
  if (typeof source === "string") {
    const ext = extname(source).toLowerCase();
    if (ext !== ".glb" && ext !== ".gltf") throw new PipelineError(`Unsupported mesh format ${ext || "(none)"}. Use a .glb or .gltf file.`);
    if (!existsSync(source)) throw new PipelineError(`Mesh file not found: ${source}`);
  }
  let doc;
  try {
    doc = await (typeof source === "string" ? io.read(source) : io.readBinary(source));
  } catch (e) {
    const why = /extension|draco|meshopt/i.test(String(e)) ? "it uses a compression this app does not support" : "it looks damaged";
    throw new PipelineError(`Could not read the 3D file, ${why}.`, { cause: e });
  }

  const images = new Map<object, Promise<Image>>();
  const texture = (m: Material | null) => {
    const t = m?.getBaseColorTexture(), data = t?.getImage();
    if (!t || !data) return undefined;
    if (!images.has(t))
      images.set(t, sharp(data).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true })
        .then(({ data, info }) => {
          if (info.channels === 3) return { width: info.width, height: info.height, rgb: new Uint8Array(data) };
          const rgb = new Uint8Array(info.width * info.height * 3); // grayscale
          for (let i = 0; i < rgb.length; i++) rgb[i] = data[Math.floor(i / 3) * info.channels];
          return { width: info.width, height: info.height, rgb };
        })
        .catch((e) => { throw new PipelineError("The texture inside the 3D file could not be read.", { cause: e }); }));
    return images.get(t)!;
  };

  const parts: MeshPart[] = [];
  let faces = 0;
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  const nodes: { matrix: mat4; prims: Primitive[] }[] = [];
  scene?.traverse((n) => { if (n.getMesh()) nodes.push({ matrix: n.getWorldMatrix(), prims: n.getMesh()!.listPrimitives() }); });
  for (const { matrix: m, prims } of nodes)
    for (const prim of prims) {
      const pos = prim.getAttribute("POSITION");
      if (!pos) continue;
      const src = flat(pos), n = pos.getCount(), positions = new Float64Array(3 * n);
      for (let i = 0; i < n; i++)
        for (let r = 0; r < 3; r++)
          positions[3 * i + r] = m[r] * src[3 * i] + m[4 + r] * src[3 * i + 1] + m[8 + r] * src[3 * i + 2] + m[12 + r];
      const ok = (v: number) => v < n && Number.isFinite(positions[3 * v] + positions[3 * v + 1] + positions[3 * v + 2]);
      const all = triangles(prim, n), keep: number[] = [];
      for (let i = 0; i < all.length; i += 3) if (ok(all[i]) && ok(all[i + 1]) && ok(all[i + 2])) keep.push(all[i], all[i + 1], all[i + 2]);
      if (!keep.length) continue;
      faces += keep.length / 3;
      if (faces > MAX_FACES) throw new PipelineError(`The mesh has more than ${MAX_FACES.toLocaleString("en")} triangles, which is too large to process.`);
      const mat = prim.getMaterial(), set = mat?.getBaseColorTextureInfo()?.getTexCoord() ?? 0;
      const uv = prim.getAttribute(`TEXCOORD_${set}`), col = prim.getAttribute("COLOR_0");
      const part: MeshPart = { positions, indices: Uint32Array.from(keep), factor: (mat?.getBaseColorFactor().slice(0, 3) ?? [1, 1, 1]) as Triple };
      const image = uv && (await texture(mat));
      if (image) { part.image = image; part.uv = flat(uv); }
      if (col) { // glTF stores vertex colors as linear RGB, with or without alpha
        const c = flat(col), k = col.getElementSize();
        part.vertexRgb = new Float32Array(3 * n);
        for (let i = 0; i < n; i++) for (let j = 0; j < 3; j++) part.vertexRgb[3 * i + j] = c[k * i + j];
      }
      parts.push(part);
    }
  if (!parts.length) throw new PipelineError("The 3D file has no usable surface (no triangles).");
  return { parts, yUp: true };
}

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => srgbToLinear(i / 255));
const wrap = (v: number, n: number) => Math.min(Math.floor((v - Math.floor(v)) * n), n - 1) || 0; // NaN becomes 0
const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Linear RGB at barycentric weights (a, b, c) of a face. */
export function colorAt(p: MeshPart, face: number, a: number, b: number, c: number, out: Triple): void {
  const i = p.indices[3 * face], j = p.indices[3 * face + 1], k = p.indices[3 * face + 2];
  out[0] = p.factor[0]; out[1] = p.factor[1]; out[2] = p.factor[2];
  if (p.image && p.uv) {
    const { uv, image } = p;
    const x = wrap(uv[2 * i] * a + uv[2 * j] * b + uv[2 * k] * c, image.width);
    const y = wrap(uv[2 * i + 1] * a + uv[2 * j + 1] * b + uv[2 * k + 1] * c, image.height); // v = 0 is the top row
    const t = 3 * (x + y * image.width);
    for (let q = 0; q < 3; q++) out[q] *= LINEAR[image.rgb[t + q]];
  }
  if (p.vertexRgb) for (let q = 0; q < 3; q++) out[q] *= p.vertexRgb[3 * i + q] * a + p.vertexRgb[3 * j + q] * b + p.vertexRgb[3 * k + q] * c;
  for (let q = 0; q < 3; q++) out[q] = clamp(out[q]);
}
