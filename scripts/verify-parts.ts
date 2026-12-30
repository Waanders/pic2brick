/**
 * Check assets/parts.json against real LDraw part files: title and measured size.
 * npm run verify-parts [-- URL_OF_LDRAW_FOLDER]. The default is a GitHub mirror of the official library.
 */
import { CATALOG } from "../pipeline/parts.ts";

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
/** Corners of everything the file draws, with sub-files placed by their matrix. */
async function points(name: string): Promise<Point[]> {
  const parts = await Promise.all((await read(name)).split(/\r?\n/).map(async (line): Promise<Point[]> => {
    const t = line.trim().split(/\s+/), v = t.slice(2, 14).map(Number);
    if (t[0] === "1")
      return (await points(t.slice(14).join(" "))).map((p) => [0, 1, 2].map((r) => v[r] + v[3 + 3 * r] * p[0] + v[4 + 3 * r] * p[1] + v[5 + 3 * r] * p[2]));
    if (!["2", "3", "4"].includes(t[0])) return [];
    return Array.from({ length: Number(t[0]) }, (_, i) => v.slice(3 * i, 3 * i + 3));
  }));
  return parts.flat();
}

const results = await Promise.all(CATALOG.map(async ({ short: s, long: l, ldraw }) => {
  const title = (await read(`${ldraw}.dat`)).split(/\r?\n/)[0].split(/\s+/).slice(1).join(" "), all = await points(`${ldraw}.dat`);
  const lo = [0, 1, 2].map((k) => all.reduce((m, p) => Math.min(m, p[k]), Infinity)), hi = [0, 1, 2].map((k) => all.reduce((m, p) => Math.max(m, p[k]), -Infinity));
  const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 0.01);
  const ok = title === `Brick ${s} x ${l}` && near(lo, [-10 * l, -4, -10 * s]) && near(hi, [10 * l, 24, 10 * s]);
  console.log(ok ? "ok " : "BAD", ldraw, title, lo, hi);
  return ok;
}));
process.exitCode = results.every(Boolean) ? 0 : 1;
