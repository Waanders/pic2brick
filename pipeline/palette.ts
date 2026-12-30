/** Brick colors, read from LDraw's LDConfig.ldr. No RGB value is defined here. */
import { readText } from "./assets.ts";

/**
 * LDraw codes of solid colors believed to be in current production. This list is a
 * judgment call, LDConfig does not record availability. Names and RGB values still come
 * from LDConfig. Use palette "all" to match against every solid color.
 */
export const COMMON_CODES = [
  0, 1, 2, 3, 4, 10, 14, 15, 19, 25, 26, 27, 28, 29, 30, 31, 70, 71, 72, 73, 78,
  84, 92, 191, 212, 226, 272, 288, 308, 320, 321, 322, 326, 330, 353, 378, 379, 484,
];
/** Light Bluish Grey, used for bricks nobody can see. */
export const INTERIOR_CODE = 71;

export type Triple = [number, number, number];
export interface Color { code: number; name: string; hex: string; rgb: Triple }

export const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

const labCurve = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
/** Linear RGB (0..1) to CIELAB, D65. */
export function linearToLab(r: number, g: number, b: number): Triple {
  const x = labCurve((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047);
  const y = labCurve(0.2126729 * r + 0.7151522 * g + 0.072175 * b);
  const z = labCurve((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
export const srgbToLab = (rgb: Triple): Triple =>
  linearToLab(srgbToLinear(rgb[0] / 255), srgbToLinear(rgb[1] / 255), srgbToLinear(rgb[2] / 255));

const LINE = /^0\s+!COLOUR\s+(\S+)\s+CODE\s+(\d+)\s+VALUE\s+#([0-9A-Fa-f]{6})\s+EDGE\s+(\S+)(.*)$/;

/** Solid, opaque, plain-finish colors only (the "LDraw Solid Colours" section). */
export function parseLdConfig(text: string): Color[] {
  const out: Color[] = [];
  let section = "";
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (s.startsWith("0 // LDraw ")) section = s.slice("0 // LDraw ".length);
    const m = LINE.exec(s);
    if (!m || section !== "Solid Colours" || m[5].trim()) continue;
    const v = parseInt(m[3], 16);
    out.push({ code: +m[2], name: m[1].replaceAll("_", " "), hex: `#${m[3].toUpperCase()}`, rgb: [v >> 16, (v >> 8) & 255, v & 255] });
  }
  if (!out.length) throw new Error("No solid colors found in LDConfig");
  return out;
}

export class Palette {
  readonly colors: Color[];
  readonly lab: Triple[];
  constructor(colors: Color[]) {
    this.colors = colors;
    this.lab = colors.map((c) => srgbToLab(c.rgb));
  }
  /** Index of the nearest color by Euclidean CIELAB distance (Delta E 1976). */
  nearest(l: number, a: number, b: number): number {
    let best = 0, dist = Infinity;
    this.lab.forEach((c, i) => {
      const d = (c[0] - l) ** 2 + (c[1] - a) ** 2 + (c[2] - b) ** 2;
      if (d < dist) { dist = d; best = i; }
    });
    return best;
  }
}

export const SOLID = new Map(parseLdConfig(readText("LDConfig.ldr")).map((c) => [c.code, c]));
export type PaletteName = "common" | "all";
const palettes: Record<PaletteName, Palette> = {
  common: new Palette(COMMON_CODES.map((c) => SOLID.get(c)!)),
  all: new Palette([...SOLID.values()]),
};
export const loadPalette = (name: PaletteName = "common"): Palette => palettes[name];
