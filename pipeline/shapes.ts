/** Procedural test shapes. All are built z-up. */
import { BoxGeometry, type BufferGeometry, SphereGeometry, TorusGeometry } from "three";
import type { Mesh, MeshPart } from "./mesh.ts";
import { srgbToLinear, type Triple } from "./palette.ts";

/** color: sRGB 0..255, or a function of the vertex position. */
export function part(g: BufferGeometry, color: Triple | ((x: number, y: number, z: number) => Triple)): MeshPart {
  const positions = Float64Array.from(g.getAttribute("position").array), vertexRgb = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const c = typeof color === "function" ? color(positions[i], positions[i + 1], positions[i + 2]) : color;
    for (let k = 0; k < 3; k++) vertexRgb[i + k] = srgbToLinear(c[k] / 255);
  }
  return { positions, indices: Uint32Array.from(g.getIndex()!.array), factor: [1, 1, 1], vertexRgb };
}
const mesh = (...parts: MeshPart[]): Mesh => ({ parts, yUp: false });

export const SHAPES: Record<string, () => Mesh> = {
  sphere: () => mesh(part(new SphereGeometry(1, 96, 48), (_x, _y, z) => (z > 0 ? [180, 0, 0] : [244, 244, 244]))),
  /** Lying flat. */
  torus: () => mesh(part(new TorusGeometry(3, 1, 48, 96), [250, 200, 10])),
  "torus-upright": () => mesh(part(new TorusGeometry(3, 1, 48, 96).rotateX(Math.PI / 2), [30, 90, 168])),
  /** A T with arms that overhang by five times the stem width on either side. */
  tee: () => mesh(part(new BoxGeometry(1, 1, 6).translate(0, 0, 3), [100, 100, 100]), part(new BoxGeometry(11, 1, 1.5).translate(0, 0, 6.75), [0, 133, 43])),
};
