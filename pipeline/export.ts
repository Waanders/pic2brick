/** LDraw, CSV and parts list output. */
import type { ResultBrick, PartRow, Result } from "./pipeline.ts";
import { partFor } from "./parts.ts";
import { SOLID } from "./palette.ts";
import { BRICK_LDU, STUD_LDU } from "./units.ts";

/** The origin of an LDraw brick is the center of its top face, below the studs. -Y is up. */
export function ldrawLine(b: ResultBrick): string {
  const x = b.x * STUD_LDU + (b.w * STUD_LDU) / 2, z = b.y * STUD_LDU + (b.d * STUD_LDU) / 2, y = -(b.z + 1) * BRICK_LDU;
  // The long side of every part lies on LDraw X. Turn 90 degrees when ours is on Y.
  const turn = b.w >= b.d ? "1 0 0 0 1 0 0 0 1" : "0 0 1 0 1 0 -1 0 0";
  return `1 ${b.color} ${x} ${y} ${z} ${turn} ${b.part}.dat`;
}

export function toLdr(bricks: ResultBrick[], name = "model"): string {
  const lines = [`0 ${name}`, `0 Name: ${name}.ldr`, "0 Author: pic2brick", "0 !LDRAW_ORG Unofficial_Model", "0 BFC CERTIFY CCW", ""];
  bricks.forEach((b, i) => {
    if (i && b.z !== bricks[i - 1].z) lines.push("0 STEP");
    lines.push(ldrawLine(b));
  });
  return [...lines, "0 STEP", "0", ""].join("\r\n");
}

export interface LdrPart { color: number; pos: number[]; matrix: number[]; file: string }
/** Strict reader for part lines (type 1). Throws on bad lines. */
export function parseLdr(text: string): LdrPart[] {
  const out: LdrPart[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const t = raw.trim().split(/\s+/);
    if (!t[0] || t[0] === "0") return;
    const n = t.slice(1, 14).map(Number);
    if (t[0] !== "1" || t.length !== 15 || n.some(Number.isNaN)) throw new Error(`line ${i + 1}: not a valid part reference: ${raw}`);
    out.push({ color: n[0], pos: n.slice(1, 4), matrix: n.slice(4), file: t[14] });
  });
  return out;
}

export function partsList(bricks: ResultBrick[]): PartRow[] {
  const rows = new Map<string, PartRow>();
  for (const b of bricks) {
    const key = `${b.part}/${b.color}`, c = SOLID.get(b.color)!;
    if (!rows.has(key))
      rows.set(key, { part: b.part, name: partFor(b.w, b.d).name, color_code: b.color, color: c.name, hex: c.hex, quantity: 0, any_color: 0 });
    const r = rows.get(key)!;
    r.quantity++;
    r.any_color += +b.interior;
  }
  return [...rows.values()].sort((a, b) => b.quantity - a.quantity || a.part.localeCompare(b.part) || a.color_code - b.color_code);
}

export function toCsv(result: Result): string {
  const head = ["ldraw_part", "part_name", "ldraw_color_code", "color_name", "color_hex", "quantity", "of_which_hidden_any_color_works"];
  const rows = result.stats.parts.map((r) => [r.part, r.name, r.color_code, r.color, r.hex, r.quantity, r.any_color]);
  return [head, ...rows].map((r) => r.join(",") + "\r\n").join(""); // no value contains a comma or quote
}
