/** Procedural test shapes. All are built z-up. */
import { BoxGeometry, type BufferGeometry, SphereGeometry, TorusGeometry } from "three";
import type { Mesh, MeshPart } from "./mesh.ts";
import { srgbToLinear, type Triple } from "./palette.ts";

/** color: sRGB 0..255. */
export const part = (g: BufferGeometry, color: Triple): MeshPart => ({
  positions: Float64Array.from(g.getAttribute("position").array),
  indices: Uint32Array.from(g.getIndex()!.array),
  factor: color.map((c) => srgbToLinear(c / 255)) as Triple,
});
/** Half a ball, starting at an angle from the top. */
const half = (from: number) => new SphereGeometry(1, 96, 24, 0, 2 * Math.PI, from, Math.PI / 2).rotateX(Math.PI / 2);
const mesh = (...parts: MeshPart[]): Mesh => ({ parts, yUp: false });

export const SHAPES: Record<string, () => Mesh> = {
  /** Red on top, white below. */
  sphere: () => mesh(part(half(0), [180, 0, 0]), part(half(Math.PI / 2), [244, 244, 244])),
  /** Lying flat. */
  torus: () => mesh(part(new TorusGeometry(3, 1, 48, 96), [250, 200, 10])),
  "torus-upright": () => mesh(part(new TorusGeometry(3, 1, 48, 96).rotateX(Math.PI / 2), [30, 90, 168])),
  /** A T with arms that overhang by five times the stem width on either side. */
  tee: () => mesh(part(new BoxGeometry(1, 1, 6).translate(0, 0, 3), [100, 100, 100]), part(new BoxGeometry(11, 1, 1.5).translate(0, 0, 6.75), [0, 133, 43])),
};
