/** The files for ordering bricks: the BrickLink wanted list and the BrickLink columns of the parts list. */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { toBrickLinkXml, toCsv } from "../pipeline/export.ts";
import { loadMesh } from "../pipeline/mesh.ts";
import { loadPalette } from "../pipeline/palette.ts";
import { ALL_PARTS } from "../pipeline/parts.ts";
import { run } from "../pipeline/pipeline.ts";
import { lots, samplePath } from "./helpers.ts";

const read = (name: string) => JSON.parse(readFileSync(new URL(`../assets/${name}`, import.meta.url), "utf8"));
const COLORS = read("bricklink-colors.json").colors as Record<string, { id: number; name: string }>;

test("every part has a BrickLink number and every color of the default palette a BrickLink color", () => {
  expect(ALL_PARTS.length).toBe(48);
  for (const p of ALL_PARTS) expect(p.bricklink, p.ldraw).toMatch(/^\d+$/);
  // BrickLink leaves out the letter that LDraw adds for a variant of the same part, and kept the old number of the round 1 x 1 plate.
  expect(ALL_PARTS.filter((p) => p.bricklink !== p.ldraw).map((p) => `${p.ldraw} ${p.bricklink}`).sort()).toEqual(["3040b 3040", "3062b 3062", "3660a 3660", "3665a 3665", "4032a 4032", "6141 4073"]);
  // Not looked up on BrickLink: the five wide bricks that only go where nobody sees them.
  expect(ALL_PARTS.filter((p) => !p.bricklinkChecked).map((p) => p.ldraw).sort()).toEqual(["2356", "4201", "4202", "4204", "6212"]);
  for (const c of loadPalette("common").colors) expect(COLORS[c.code], `LDraw color ${c.code}`).toBeDefined();
  expect(COLORS[0]).toEqual({ id: 11, name: "Black" });
  expect(COLORS[71]).toEqual({ id: 86, name: "Light Bluish Gray" });
  const ids = Object.values(COLORS).map((c) => c.id);
  expect(new Set(ids).size).toBe(ids.length);
});

test("the wanted list holds every brick once: visible ones by color, hidden ones in any color", async () => {
  const res = run(await loadMesh(samplePath("duck")), { size: 40 }), list = lots(toBrickLinkXml(res));
  const byPart = new Map(ALL_PARTS.map((p) => [p.ldraw, p.bricklink]));
  // Count from the bricks themselves, not from the parts list that the export uses.
  const want = new Map<string, number>();
  for (const b of res.bricks) {
    const key = `${byPart.get(b.part)} ${b.interior ? "any" : COLORS[b.color].id}`;
    want.set(key, (want.get(key) ?? 0) + 1);
  }
  expect(new Map(list.map((l) => [`${l.item} ${l.color ?? "any"}`, l.qty]))).toEqual(want);
  expect(list.length).toBe(want.size); // no lot twice
  expect(res.bricks.some((b) => b.interior) && res.bricks.some((b) => b.kind === "slope")).toBe(true);
  for (const l of list) expect(l.remark).toBe(l.color === undefined ? "Hidden inside, any color" : "");
  expect(toBrickLinkXml(res).length).toBeLessThan(204800); // BrickLink's limit for an upload
});

test("the parts list names the BrickLink part and color", async () => {
  const res = run(await loadMesh(samplePath("robot")), { size: 24 }), rows = toCsv(res).trimEnd().split("\r\n").map((r) => r.split(","));
  expect(rows[0].slice(-2)).toEqual(["bricklink_item", "bricklink_color_id"]);
  expect(rows.length - 1).toBe(res.stats.parts.length);
  for (const r of rows.slice(1)) {
    expect(r.length).toBe(rows[0].length);
    expect(r.at(-2)).toBe(ALL_PARTS.find((p) => p.ldraw === r[0])!.bricklink);
    expect(+r.at(-1)!).toBe(COLORS[r[2]].id);
  }
});
