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
});

test("reports errors", async () => {
  expect(await run(join(dir, "nope.glb"))).toMatchObject({ code: 1, err: expect.stringContaining("not found") });
  expect(await run("tee", "--size", "big")).toMatchObject({ code: 1, err: expect.stringContaining("--size") });
  expect(await run("tee", "--up", "sideways")).toMatchObject({ code: 1, err: expect.stringContaining("--up") });
  expect(await run("tee", "--wrong")).toMatchObject({ code: 1, err: expect.stringContaining("--wrong") });
});
