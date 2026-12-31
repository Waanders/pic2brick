/** Command line: node pipeline/cli.ts model.glb -o out --size 48 --hollow */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { parseArgs } from "node:util";
import { PipelineError } from "./errors.ts";
import { toBrickLinkXml, toCsv, toLdr } from "./export.ts";
import { loadMesh } from "./mesh.ts";
import type { PaletteName } from "./palette.ts";
import { DEFAULTS, MAX_SIZE } from "./options.ts";
import { run } from "./pipeline.ts";
import { SHAPES } from "./shapes.ts";
import { UPS } from "./voxelize.ts";

const HELP = `Turn a 3D mesh into a buildable brick model.

  npm run -s brick -- <mesh.glb | ${Object.keys(SHAPES).join(" | ")}> [options]

  -o, --out <folder>   output folder (default: out)
  --size <studs>       longest side in studs, 4 to ${MAX_SIZE} (default: ${DEFAULTS.size})
  --hollow             remove hidden cells inside
  --shell <cells>      shell thickness when hollow (default: 2)
  --up <axis>          which mesh axis is up: auto, x, -x, y, -y, z, -z
  --yaw <degrees>      turn around the vertical axis
  --palette <name>     common or all (default: common)
  --seed <number>      try another layout
  --no-symmetry        do not make the two halves of a mirrored model equal
  --no-slopes          plain bricks only: no slopes, plates or round parts
`;

/** Exit code: 0 fine, 1 error, 2 the bricks do not form one connected piece. */
export async function main(args: string[], log = console.log, err = console.error): Promise<number> {
  try {
    const { values: v, positionals: [input] } = parseArgs({
      args, allowPositionals: true, allowNegative: true,
      options: {
        out: { type: "string", short: "o", default: "out" }, size: { type: "string" }, hollow: { type: "boolean", default: false },
        shell: { type: "string" }, up: { type: "string", default: "auto" }, yaw: { type: "string" },
        palette: { type: "string", default: "common" }, seed: { type: "string" }, help: { type: "boolean", short: "h" },
        symmetry: { type: "boolean", default: true }, slopes: { type: "boolean", default: true },
      },
    });
    if (v.help || !input) { log(HELP); return v.help ? 0 : 1; }
    const num = (name: "size" | "shell" | "yaw" | "seed", min: number, max: number) => {
      const n = v[name] === undefined ? DEFAULTS[name] : Number(v[name]);
      if (!(n >= min && n <= max)) throw new PipelineError(`--${name} must be a number from ${min} to ${max}.`);
      return n;
    };
    const oneOf = <T extends string>(name: string, value: string, all: readonly T[]) => {
      if (!all.includes(value as T)) throw new PipelineError(`--${name} must be one of ${all.join(", ")}.`);
      return value as T;
    };
    const options = {
      size: num("size", 4, MAX_SIZE), shell: num("shell", 1, 20), yaw: num("yaw", -360, 360), seed: num("seed", 0, 2 ** 32 - 1), hollow: v.hollow,
      up: oneOf("up", v.up, UPS), palette: oneOf<PaletteName>("palette", v.palette, ["common", "all"]), symmetry: v.symmetry, slopes: v.slopes,
    };
    const start = performance.now(), res = run(SHAPES[input]?.() ?? (await loadMesh(input)), options), s = res.stats, d = s.dimensions_cm;
    const name = basename(input, extname(input)), file = (ext: string) => join(v.out, `${name}.${ext}`);
    mkdirSync(v.out, { recursive: true });
    writeFileSync(file("json"), JSON.stringify(res));
    writeFileSync(file("ldr"), toLdr(res.bricks, name));
    writeFileSync(file("csv"), toCsv(res));
    writeFileSync(file("xml"), toBrickLinkXml(res));
    log(`${s.pieces} bricks, ${s.layers} layers, ${d.width} x ${d.depth} x ${d.height} cm, ${s.single_connected ? "one connected piece" : `${s.components} SEPARATE PIECES`}, ${((performance.now() - start) / 1000).toFixed(1)} s`);
    log("repair:", Object.entries(s.repair).map((e) => e.join(" ")).join(", "));
    if (s.symmetry) log(`mirrored across ${s.symmetry.axis}: the halves were ${Math.round(100 * s.symmetry.match)}% alike and were made equal, ${Math.round(100 * s.symmetry.twins)}% of the bricks have a mirror twin`);
    for (const w of res.warnings) log("note:", w);
    log("written to", file("[json|ldr|csv|xml]"));
    return s.single_connected ? 0 : 2;
  } catch (e) {
    const known = e instanceof PipelineError || String((e as { code?: string }).code).startsWith("ERR_PARSE_ARGS");
    err("error:", known ? (e as Error).message : e);
    return 1;
  }
}

if (import.meta.main ?? process.argv[1]?.endsWith("cli.ts")) process.exitCode = await main(process.argv.slice(2));
