/**
 * Part catalog, read from assets/parts.json.
 *
 * Every part is one brick high. Plates would need a finer vertical grid (1 brick = 3 plates),
 * so heights live in units.ts and parts carry their footprint only.
 */
import { readText } from "./assets.ts";

/** What a part looks like. Its footprint on the grid is always a rectangle. */
export const PLAIN = 0, SLOPE = 1, INVERTED = 2, ROUND = 3;
export type Kind = 0 | 1 | 2 | 3;
export const KIND_NAMES = ["brick", "slope", "inverted", "round"] as const;
/** The four ways a slope can face: the direction in which it goes down (or, upside down, up). */
export const DIRS: readonly (readonly [number, number])[] = [[1, 0], [0, 1], [-1, 0], [0, -1]];

/**
 * short and long are in studs. LDraw models every brick with the long side on X.
 * hiddenOnly: use it only where no cell of it is visible, because it exists in few colors.
 */
export interface Part { kind: Kind; short: number; long: number; ldraw: string; bricklink: string; bricklinkChecked: boolean; name: string; hiddenOnly: boolean }

interface Row { size?: [number, number]; width?: number; ldraw: string; bricklink?: string; bricklink_unchecked?: boolean; name: string; hidden_only?: boolean }
const raw = JSON.parse(readText("parts.json")) as { families: Record<string, { parts: Row[] }> };
const read = (family: string, kind: Kind, size: (r: Row) => [number, number]): Part[] => raw.families[family].parts.map((p) => ({
  kind, short: Math.min(...size(p)), long: Math.max(...size(p)), ldraw: p.ldraw, bricklink: p.bricklink ?? p.ldraw,
  bricklinkChecked: p.bricklink_unchecked !== true, name: p.name, hiddenOnly: p.hidden_only === true,
}));

/** The plain bricks, which the tiler chooses from. */
export const CATALOG: Part[] = read("brick", PLAIN, (p) => p.size!);
/** Slopes are 2 studs deep and `width` wide. Round bricks are width x width. */
export const SPECIAL: Part[] = [
  ...read("slope", SLOPE, (p) => [2, p.width!]), ...read("inverted", INVERTED, (p) => [2, p.width!]), ...read("round", ROUND, (p) => [p.width!, p.width!]),
];
export const ALL_PARTS: Part[] = [...CATALOG, ...SPECIAL];

/** Widths that exist, widest first. */
const widths = (kind: Kind) => SPECIAL.filter((p) => p.kind === kind).map((p) => (kind === ROUND ? p.long : widthOf(p))).sort((a, b) => b - a);
/** A 2 x 1 slope is 1 wide, a 2 x 4 slope is 4 wide. */
function widthOf(p: Part): number { return p.short === 2 ? p.long : p.short; }
export const SLOPE_WIDTHS = widths(SLOPE), INVERTED_WIDTHS = widths(INVERTED), ROUND_SIZES = widths(ROUND);

/** The footprint of a placed part, as the grid sees it. dir is only set on slopes. */
export interface Shape { w: number; d: number; kind?: Kind; dir?: number }
/** How wide a slope is, across the direction it faces. */
export const slopeWidth = (b: Shape) => (b.dir! % 2 === 0 ? b.d : b.w);

const byKey = new Map(ALL_PARTS.map((p) => [`${p.kind}:${p.kind === SLOPE || p.kind === INVERTED ? widthOf(p) : `${p.short}x${p.long}`}`, p]));
export function partFor(b: Shape): Part {
  const kind = b.kind ?? PLAIN, sloped = kind === SLOPE || kind === INVERTED;
  const p = byKey.get(`${kind}:${sloped ? slopeWidth(b) : `${Math.min(b.w, b.d)}x${Math.max(b.w, b.d)}`}`);
  if (!p || (sloped && (b.dir! % 2 === 0 ? b.w : b.d) !== 2)) throw new Error(`No ${KIND_NAMES[kind]} of ${b.w} x ${b.d}`);
  return p;
}
const byLdraw = new Map(ALL_PARTS.map((p) => [p.ldraw, p]));
export const partByLdraw = (ldraw: string): Part | undefined => byLdraw.get(ldraw);

/** Every [x size, y size, hidden only] footprint of a plain brick in both orientations, largest first. */
export const FOOTPRINTS: [number, number, boolean][] = CATALOG
  .flatMap((p): [number, number, boolean][] => (p.short === p.long ? [[p.short, p.long, p.hiddenOnly]] : [[p.short, p.long, p.hiddenOnly], [p.long, p.short, p.hiddenOnly]]))
  .sort((a, b) => b[0] * b[1] - a[0] * a[1] || a[0] - b[0]);
/** Lengths of the 1-wide bricks, longest first. */
export const BEAM_LENGTHS = CATALOG.filter((p) => p.short === 1).map((p) => p.long).sort((a, b) => b - a);
