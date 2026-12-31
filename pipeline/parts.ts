/**
 * Part catalog, read from assets/parts.json.
 *
 * Bricks, slopes and round bricks are one brick high and fill their cells. Plates (a third of a
 * brick) and small slopes (two thirds) are lower: they only go on top, where nothing sits on them.
 */
import { readText } from "./assets.ts";

/** What a part looks like. Its footprint on the grid is always a rectangle. */
export const PLAIN = 0, SLOPE = 1, INVERTED = 2, ROUND = 3, PLATE = 4, CHEESE = 5, ROUND_PLATE = 6, CORNER = 7, CORNER_INVERTED = 8;
export type Kind = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export const KIND_NAMES = ["brick", "slope", "inverted", "round", "plate", "cheese", "round_plate", "corner", "corner_inverted"] as const;
/** Lower than a brick: a plate, a small slope or a round plate. */
export const isLow = (kind: Kind | undefined) => kind === PLATE || kind === CHEESE || kind === ROUND_PLATE;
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
/** Slopes are 2 studs deep and `width` wide. Round parts are width x width. Small slopes are 1 deep and `width` wide. */
export const SPECIAL: Part[] = [
  ...read("slope", SLOPE, (p) => [2, p.width!]), ...read("inverted", INVERTED, (p) => [2, p.width!]), ...read("round", ROUND, (p) => [p.width!, p.width!]),
  ...read("plate", PLATE, (p) => p.size!), ...read("cheese", CHEESE, (p) => [1, p.width!]), ...read("round_plate", ROUND_PLATE, (p) => [p.width!, p.width!]),
  ...read("corner", CORNER, (p) => [p.width!, p.width!]), ...read("corner_inverted", CORNER_INVERTED, (p) => [p.width!, p.width!]),
];
export const ALL_PARTS: Part[] = [...CATALOG, ...SPECIAL];

/** Widths that exist, widest first. */
const widths = (kind: Kind) => SPECIAL.filter((p) => p.kind === kind).map((p) => (kind === SLOPE || kind === INVERTED ? widthOf(p) : p.long)).sort((a, b) => b - a);
/** A 2 x 1 slope is 1 wide, a 2 x 4 slope is 4 wide. */
function widthOf(p: Part): number { return p.short === 2 ? p.long : p.short; }
export const SLOPE_WIDTHS = widths(SLOPE), INVERTED_WIDTHS = widths(INVERTED), ROUND_SIZES = widths(ROUND), CHEESE_WIDTHS = widths(CHEESE), ROUND_PLATE_SIZES = widths(ROUND_PLATE);

/**
 * The footprint of a placed part, as the grid sees it. dir is only set on slopes, large and small.
 * On a corner slope it names the first of its two sloped sides: the other one is DIRS[(dir + 1) % 4].
 */
export interface Shape { w: number; d: number; kind?: Kind; dir?: number }
/** How wide a slope is, across the direction it faces. */
export const slopeWidth = (b: Shape) => (b.dir! % 2 === 0 ? b.d : b.w);

const byKey = new Map(ALL_PARTS.map((p) => [`${p.kind}:${p.kind === SLOPE || p.kind === INVERTED ? widthOf(p) : `${p.short}x${p.long}`}`, p]));
export function partFor(b: Shape): Part {
  const kind = b.kind ?? PLAIN, sloped = kind === SLOPE || kind === INVERTED;
  const p = byKey.get(`${kind}:${sloped ? slopeWidth(b) : `${Math.min(b.w, b.d)}x${Math.max(b.w, b.d)}`}`);
  const deep = b.dir === undefined ? 0 : b.dir % 2 === 0 ? b.w : b.d; // along the direction it faces
  if (!p || (sloped && deep !== 2) || (kind === CHEESE && deep !== 1)) throw new Error(`No ${KIND_NAMES[kind]} of ${b.w} x ${b.d}`);
  return p;
}
/** Is there a plate with this footprint? */
export const hasPlate = (w: number, d: number) => byKey.has(`${PLATE}:${Math.min(w, d)}x${Math.max(w, d)}`);
const byLdraw = new Map(ALL_PARTS.map((p) => [p.ldraw, p]));
export const partByLdraw = (ldraw: string): Part | undefined => byLdraw.get(ldraw);

/** Every [x size, y size, hidden only] footprint of a plain brick in both orientations, largest first. */
export const FOOTPRINTS: [number, number, boolean][] = CATALOG
  .flatMap((p): [number, number, boolean][] => (p.short === p.long ? [[p.short, p.long, p.hiddenOnly]] : [[p.short, p.long, p.hiddenOnly], [p.long, p.short, p.hiddenOnly]]))
  .sort((a, b) => b[0] * b[1] - a[0] * a[1] || a[0] - b[0]);
/** Lengths of the 1-wide bricks, longest first. */
export const BEAM_LENGTHS = CATALOG.filter((p) => p.short === 1).map((p) => p.long).sort((a, b) => b - a);
