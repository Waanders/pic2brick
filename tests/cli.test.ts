import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { main } from "../pipeline/cli.ts";
import { parseLdr } from "../pipeline/export.ts";

const dir = mkdtempSync(join(tmpdir(), "p2b-"));
async function run(...args: string[]) {
  const out: string[] = [], err: string[] = [];
  const code = await main(args, (...a) => out.push(a.join(" ")), (...a) => err.push(a.join(" ")));
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("writes all outputs", async () => {
  const r = await run("tee", "-o", dir, "--size", "16");
  expect(r.code).toBe(0);
  expect(r.out).toContain("one connected piece");
  const read = (ext: string) => readFileSync(join(dir, `tee.${ext}`), "utf8");
  expect(parseLdr(read("ldr")).length).toBe(JSON.parse(read("json")).stats.pieces);
  expect(read("csv")).toContain("Brick 2 x");
  expect(read("csv").split("\r\n")[0]).toMatch(/,bricklink_item,bricklink_color_id$/);
  expect(read("xml")).toMatch(/^<INVENTORY>\r\n<ITEM><ITEMTYPE>P<\/ITEMTYPE><ITEMID>\d+<\/ITEMID>/);
});

test("mirroring and slopes can be switched off", async () => {
  const stats = async (...flags: string[]) => {
    expect((await run("sphere", "-o", dir, "--size", "15", ...flags)).code).toBe(0);
    const { stats, bricks, shape } = JSON.parse(readFileSync(join(dir, "sphere.json"), "utf8"));
    return { mirrored: stats.symmetry !== null, width: shape[0], special: bricks.some((b: { kind?: string }) => b.kind) };
  };
  expect(await stats()).toEqual({ mirrored: true, width: 14, special: true });
  expect(await stats("--no-symmetry")).toEqual({ mirrored: false, width: 15, special: true });
  expect(await stats("--no-slopes")).toEqual({ mirrored: true, width: 14, special: false });
  expect((await run("sphere", "-o", dir, "--size", "15")).out).toContain("mirrored");
});

test("reports errors", async () => {
  expect(await run(join(dir, "nope.glb"))).toMatchObject({ code: 1, err: expect.stringContaining("not found") });
  expect(await run("tee", "--size", "big")).toMatchObject({ code: 1, err: expect.stringContaining("--size") });
  expect(await run("tee", "--up", "sideways")).toMatchObject({ code: 1, err: expect.stringContaining("--up") });
  expect(await run("tee", "--wrong")).toMatchObject({ code: 1, err: expect.stringContaining("--wrong") });
});
