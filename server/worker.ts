/** Turns mesh.glb in a job folder into bricks. Runs in its own thread, so the server keeps answering. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { PipelineError } from "../pipeline/errors.ts";
import { toBrickLinkXml, toCsv, toLdr } from "../pipeline/export.ts";
import { loadMesh } from "../pipeline/mesh.ts";
import type { Options } from "../pipeline/options.ts";
import { run } from "../pipeline/pipeline.ts";

export interface WorkerInput { folder: string; options: Options }
export type WorkerMessage = { step: 2 | 3; progress: number } | { done: true } | { error: string };

const { folder, options } = workerData as WorkerInput;
const send = (m: WorkerMessage) => parentPort!.postMessage(m);
try {
  let sent = 0;
  const result = run(await loadMesh(join(folder, "mesh.glb")), options, (step, progress) => {
    const now = Date.now();
    if (now - sent < 100) return;
    sent = now;
    send({ step, progress });
  });
  writeFileSync(join(folder, "model.ldr"), toLdr(result.bricks, "brick-model"));
  writeFileSync(join(folder, "parts.csv"), toCsv(result));
  writeFileSync(join(folder, "wanted.xml"), toBrickLinkXml(result));
  writeFileSync(join(folder, "result.json"), JSON.stringify(result));
  send({ done: true });
} catch (e) {
  if (!(e instanceof PipelineError)) throw e; // reported by the "error" event in jobs.ts
  send({ error: e.message });
}
