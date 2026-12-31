/**
 * Check assets/parts.json against real LDraw part files: title, measured size, where the studs are,
 * which side of a slope is the low one, and that a round part is round.
 * npm run verify-parts [-- URL_OF_LDRAW_FOLDER]. The default is a GitHub mirror of the official library.
 * BrickLink numbers are not checked here: BrickLink has no public catalog download.
 */
import { ALL_PARTS, CHEESE, CORNER, CORNER_INVERTED, INVERTED, type Part, PLAIN, PLATE, ROUND, ROUND_PLATE, SLOPE } from "../pipeline/parts.ts";

const base = process.argv[2] ?? "https://raw.githubusercontent.com/gkjohnson/ldraw-parts-library/master/complete/ldraw";
const files = new Map<string, Promise<string>>();

function read(name: string): Promise<string> {
  const path = name.toLowerCase().replaceAll("\\", "/");
  if (!files.has(path)) files.set(path, (async () => {
    for (const folder of ["parts", "p"]) {
      const r = await fetch(`${base}/${folder}/${path}`);
      if (r.ok) return r.text();
      if (r.status !== 404) throw new Error(`${path}: HTTP ${r.status}`);
    }
    throw new Error(`${path} was not found`);
  })());
  return files.get(path)!;
}

type Point = number[];
/** Position, then the 3 x 3 matrix by rows, as on an LDraw line. */
type Placement = number[];
const START: Placement = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const move = (m: Placement, p: Point): Point => [0, 1, 2].map((r) => m[r] + m[3 + 3 * r] * p[0] + m[4 + 3 * r] * p[1] + m[5 + 3 * r] * p[2]);
function chain(a: Placement, b: Placement): Placement {
  const out = move(a, b.slice(0, 3));
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out.push(a[3 + 3 * r] * b[3 + c] + a[4 + 3 * r] * b[6 + c] + a[5 + 3 * r] * b[9 + c]);
  return out;
}
/** Corners of everything the file draws, and the studs that point up (the tubes underneath point down). */
async function measure(name: string, m: Placement = START, out = { points: [] as Point[], studs: new Set<string>() }) {
  for (const line of (await read(name)).split(/\r?\n/)) {
    const t = line.trim().split(/\s+/), v = t.slice(2, 14).map(Number);
    if (t[0] === "1") {
      const file = t.slice(14).join(" ").toLowerCase(), placed = chain(m, v);
      if (file.startsWith("stud") && placed[7] > 0) out.studs.add(`${Math.round(placed[0])},${Math.round(placed[2])}`);
      await measure(file, placed, out);
    } else if (["2", "3", "4"].includes(t[0])) for (let i = 0; i < Number(t[0]); i++) out.points.push(move(m, v.slice(3 * i, 3 * i + 3)));
  }
  return out;
}

const range = (n: number) => Array.from({ length: n }, (_, i) => 20 * i - 10 * (n - 1));
/** What the pipeline assumes about a part: title, box (low and high corner) and stud positions as "x,z". */
function expected(p: Part): { title: RegExp; lo: Point; hi: Point; studs: string[] } {
  const { short: s, long: l } = p;
  if (p.kind === PLAIN) return { title: new RegExp(`^Brick ${s} x ${l}$`), lo: [-10 * l, -4, -10 * s], hi: [10 * l, 24, 10 * s], studs: range(l).flatMap((x) => range(s).map((z) => `${x},${z}`)) };
  // A plate is 8 high instead of 24. A small slope is 1 deep and has its origin underneath: its top is rounded off, a little under 16.
  if (p.kind === PLATE) return { title: new RegExp(`^Plate ${s} x ${l}$`), lo: [-10 * l, -4, -10 * s], hi: [10 * l, 8, 10 * s], studs: range(l).flatMap((x) => range(s).map((z) => `${x},${z}`)) };
  if (p.kind === ROUND_PLATE) return { title: new RegExp(`^Plate ${s} x ${s} Round\\b`), lo: [-10 * s, -4, -10 * s], hi: [10 * s, 8, 10 * s], studs: range(s).flatMap((x) => range(s).map((z) => `${x},${z}`)) };
  if (p.kind === CHEESE) return { title: new RegExp(`^Slope Brick 31 1 x ${l} x 0\\.667$`), lo: [-10 * l, -15.6, -10], hi: [10 * l, 0, 10], studs: [] };
  // A corner slope: the full cell is at the origin, the part reaches one stud toward +X and one toward -Z. Upside down it has studs on all four cells.
  if (p.kind === CORNER) return { title: /^Slope Brick 45 2 x 2 Double Convex$/, lo: [-10, -4, -30], hi: [30, 24, 10], studs: ["0,0"] };
  if (p.kind === CORNER_INVERTED) return { title: /^Slope Brick 45 2 x 2 Inverted Double Convex$/, lo: [-10, -4, -30], hi: [30, 24, 10], studs: ["0,0", "20,0", "0,-20", "20,-20"] };
  if (p.kind === ROUND) return { title: new RegExp(`^Brick ${s} x ${s} Round\\b`), lo: [-10 * s, -4, -10 * s], hi: [10 * s, 24, 10 * s], studs: range(s).flatMap((x) => range(s).map((z) => `${x},${z}`)) };
  // A slope is 2 deep. Its origin is on top of the full row, the sloped row is the one at -Z. An upside-down slope has studs on both rows.
  const n = s === 2 ? l : s, rows = p.kind === INVERTED ? [0, -20] : [0];
  return { title: new RegExp(`^Slope Brick 45 2 x ${n}${p.kind === INVERTED ? " Inverted\\b" : "$"}`), lo: [-10 * n, -4, -30], hi: [10 * n, 24, 10], studs: range(n).flatMap((x) => rows.map((z) => `${x},${z}`)) };
}

const results = await Promise.all(ALL_PARTS.map(async (p) => {
  const title = (await read(`${p.ldraw}.dat`)).split(/\r?\n/)[0].trim().split(/\s+/).slice(1).join(" "), { points, studs } = await measure(`${p.ldraw}.dat`);
  const lo = [0, 1, 2].map((k) => points.reduce((m, q) => Math.min(m, q[k]), Infinity)), hi = [0, 1, 2].map((k) => points.reduce((m, q) => Math.max(m, q[k]), -Infinity));
  const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 0.01), want = expected(p), bad: string[] = [];
  if (!want.title.test(title)) bad.push("title");
  if (!near(lo, want.lo) || !near(hi, want.hi)) bad.push("size");
  if ([...studs].sort().join(" ") !== want.studs.sort().join(" ")) bad.push(`studs at ${[...studs].join(" ")}`);
  // The far edge (z = -30): a slope is only a low lip there (y 20 to 24, where 24 is the bottom), an upside-down slope only a thin top (y 0 to 4).
  const edge = points.filter((q) => q[2] < -29.99).map((q) => q[1]);
  if (p.kind === SLOPE && Math.min(...edge) < 19.99) bad.push("the low side is not at -Z");
  if (p.kind === INVERTED && Math.max(...edge) > 4.01) bad.push("the cut-away side is not at -Z");
  if ((p.kind === ROUND || p.kind === ROUND_PLATE) && points.some((q) => Math.hypot(q[0], q[2]) > 10 * p.short + 0.01)) bad.push("not round");
  // A small slope ends in a lip at z = -10 that is at most 4 high (its underside is at 0).
  if (p.kind === CHEESE && Math.min(...points.filter((q) => q[2] < -9.99).map((q) => q[1])) < -4.01) bad.push("the low side is not at -Z");
  // A corner slope has that low lip, or upside down that thin top, on its -Z side and on its +X side.
  const side = points.filter((q) => q[0] > 29.99).map((q) => q[1]);
  if (p.kind === CORNER && Math.min(...edge, ...side) < 19.99) bad.push("the low sides are not at -Z and +X");
  if (p.kind === CORNER_INVERTED && Math.max(...edge, ...side) > 4.01) bad.push("the cut-away sides are not at -Z and +X");
  console.log(bad.length ? `BAD (${bad.join(", ")})` : "ok ", p.ldraw, `"${title}"`, lo, hi, `${studs.size} studs`);
  return !bad.length;
}));
console.log(results.every(Boolean) ? `All ${results.length} parts match.` : "Some parts do not match.");
process.exitCode = results.every(Boolean) ? 0 : 1;
