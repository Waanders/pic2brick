/** LDraw, CSV, parts list and BrickLink wanted list output. */
import { readText } from "./assets.ts";
import type { ResultBrick, PartRow, Result } from "./pipeline.ts";
import { DIRS, partByLdraw } from "./parts.ts";
import { SOLID } from "./palette.ts";
import { BRICK_LDU, PLATE_LDU, STUD_LDU } from "./units.ts";

/** An LDraw slope goes down toward -Z, which is our -y. These turn that side to +x, +y, -x and -y. All are rotations. */
const SLOPE_TURNS = ["0 0 -1 0 1 0 1 0 0", "-1 0 0 0 1 0 0 0 -1", "0 0 1 0 1 0 -1 0 0", "1 0 0 0 1 0 0 0 1"];

/** The origin of an LDraw brick or plate is the center of its top face, below the studs. -Y is up. */
export function ldrawLine(b: ResultBrick): string {
  let x = b.x + b.w / 2, z = b.y + b.d / 2, up = (b.z + 1) * BRICK_LDU;
  // The long side of every brick lies on LDraw X. Turn 90 degrees when ours is on Y.
  let turn = b.w >= b.d ? "1 0 0 0 1 0 0 0 1" : "0 0 1 0 1 0 -1 0 0";
  if (b.kind === "plate" || b.kind === "round_plate") up = b.z * BRICK_LDU + ((b.lift ?? 0) + 1) * PLATE_LDU;
  else if (b.kind === "cheese") {
    // The origin of a small slope is the middle of its underside.
    up = b.z * BRICK_LDU;
    turn = SLOPE_TURNS[b.dir!];
  } else if (b.dir !== undefined) {
    // The origin of a slope is the middle of its full row, not of the whole part.
    x -= DIRS[b.dir][0] / 2;
    z -= DIRS[b.dir][1] / 2;
    if (b.kind === "corner" || b.kind === "corner_inverted") {
      // A corner slope goes down toward its -Z and its +X, and its origin is the middle of its one full cell.
      x -= DIRS[(b.dir + 1) % 4][0] / 2;
      z -= DIRS[(b.dir + 1) % 4][1] / 2;
    }
    turn = SLOPE_TURNS[b.dir];
  }
  return `1 ${b.color} ${x * STUD_LDU} ${-up} ${z * STUD_LDU} ${turn} ${b.part}.dat`;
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
      rows.set(key, { part: b.part, name: partByLdraw(b.part)!.name, color_code: b.color, color: c.name, hex: c.hex, quantity: 0, any_color: 0 });
    const r = rows.get(key)!;
    r.quantity++;
    r.any_color += +b.interior;
  }
  return [...rows.values()].sort((a, b) => b.quantity - a.quantity || a.part.localeCompare(b.part) || a.color_code - b.color_code);
}

const BRICKLINK_COLORS = (JSON.parse(readText("bricklink-colors.json")) as { colors: Record<string, { id: number; name: string }> }).colors;

export function toCsv(result: Result): string {
  const head = ["ldraw_part", "part_name", "ldraw_color_code", "color_name", "color_hex", "quantity", "of_which_hidden_any_color_works", "bricklink_item", "bricklink_color_id"];
  const rows = result.stats.parts.map((r) =>
    [r.part, r.name, r.color_code, r.color, r.hex, r.quantity, r.any_color, partByLdraw(r.part)!.bricklink, BRICKLINK_COLORS[r.color_code]?.id ?? ""]);
  return [head, ...rows].map((r) => r.join(",") + "\r\n").join(""); // no value contains a comma or quote
}

/**
 * A BrickLink wanted list, for Wanted > Upload on bricklink.com. One lot per part and color.
 * Bricks that nobody can see are listed per part without a color, which BrickLink reads as "any color".
 */
export function toBrickLinkXml(result: Result): string {
  const lots: string[] = [], hidden = new Map<string, number>();
  const lot = (item: string, qty: number, color?: number, remark?: string) => lots.push(
    `<ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>${item}</ITEMID>${color === undefined ? "" : `<COLOR>${color}</COLOR>`}<MINQTY>${qty}</MINQTY>${remark ? `<REMARKS>${remark}</REMARKS>` : ""}</ITEM>`);
  for (const r of result.stats.parts) {
    const item = partByLdraw(r.part)!.bricklink, color = BRICKLINK_COLORS[r.color_code];
    if (r.any_color) hidden.set(item, (hidden.get(item) ?? 0) + r.any_color);
    if (r.quantity > r.any_color) lot(item, r.quantity - r.any_color, color?.id, color ? "" : `No BrickLink color known for LDraw color ${r.color_code}`);
  }
  for (const [item, qty] of hidden) lot(item, qty, undefined, "Hidden inside, any color");
  return ["<INVENTORY>", ...lots, "</INVENTORY>", ""].join("\r\n");
}
