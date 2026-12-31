/**
 * Part catalog. New families (plates, slopes, tiles) go in assets/parts.json.
 *
 * The tiler only uses the "brick" family. Plates would need a finer vertical grid
 * (1 brick = 3 plates), so bricks carry their footprint only and heights live in units.ts.
 */
import { readText } from "./assets.ts";

/**
 * short and long are in studs. LDraw models every one of these with the long side on X.
 * hiddenOnly: use it only where no cell of it is visible, because it exists in few colors.
 */
export interface Part { short: number; long: number; ldraw: string; name: string; hiddenOnly: boolean }

const raw = JSON.parse(readText("parts.json")) as {
  families: Record<string, { parts: { size: [number, number]; ldraw: string; name: string; hidden_only?: boolean }[] }>;
};
export const CATALOG: Part[] = raw.families.brick.parts.map((p) => ({
  short: Math.min(...p.size), long: Math.max(...p.size), ldraw: p.ldraw, name: p.name, hiddenOnly: p.hidden_only === true,
}));

const bySize = new Map(CATALOG.map((p) => [`${p.short}x${p.long}`, p]));
export function partFor(w: number, d: number): Part {
  const p = bySize.get(`${Math.min(w, d)}x${Math.max(w, d)}`);
  if (!p) throw new Error(`No part of ${w} x ${d}`);
  return p;
}

/** Every [x size, y size, hidden only] footprint in both orientations, largest first. */
export const FOOTPRINTS: [number, number, boolean][] = CATALOG
  .flatMap((p): [number, number, boolean][] => (p.short === p.long ? [[p.short, p.long, p.hiddenOnly]] : [[p.short, p.long, p.hiddenOnly], [p.long, p.short, p.hiddenOnly]]))
  .sort((a, b) => b[0] * b[1] - a[0] * a[1] || a[0] - b[0]);
/** Lengths of the 1-wide bricks, longest first. */
export const BEAM_LENGTHS = CATALOG.filter((p) => p.short === 1).map((p) => p.long).sort((a, b) => b - a);
