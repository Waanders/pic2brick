/** Background jobs. One folder per job, so finished models survive a restart. */
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { PipelineError } from "../pipeline/errors.ts";
import type { Options } from "../pipeline/options.ts";
import { type Photo, type Provider, sampleGlb, type StageProgress } from "./providers.ts";
import type { WorkerInput, WorkerMessage } from "./worker.ts";

export interface Job {
  id: string;
  state: "queued" | "running" | "done" | "failed";
  step: 1 | 2 | 3;
  label: string;
  progress: number; // within the step
  error: string | null;
  mesh_ready: boolean;
  source: "photo" | "sample";
  demo: boolean;
  options: Options;
}

const MAX_WORKERS = 2;

export class Jobs {
  private readonly jobs = new Map<string, Job>();
  private readonly root: string;
  private readonly provider: Provider;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(root: string, provider: Provider) {
    this.root = root;
    this.provider = provider;
    mkdirSync(root, { recursive: true });
    for (const id of readdirSync(root)) {
      try {
        const job: Job = JSON.parse(readFileSync(join(root, id, "state.json"), "utf8"));
        if (job.id !== id) continue;
        this.jobs.set(id, job);
        if (job.state === "queued" || job.state === "running")
          this.save(job, { state: "failed", error: "The server restarted while this model was being made. Please start again." });
      } catch { /* not a job folder, or half written */ }
    }
  }

  get(id: string): Job | undefined { return this.jobs.get(id); }
  file(id: string, name: string): string { return join(this.root, id, name); }

  private save(job: Job, change: Partial<Job>): void {
    Object.assign(job, change);
    const file = this.file(job.id, "state.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(job));
    renameSync(`${file}.tmp`, file);
  }

  private create(options: Options, source: Job["source"], demo: boolean): Job {
    const job: Job = {
      id: randomUUID().replaceAll("-", ""), state: "queued", step: 1, label: "Waiting to start", progress: 0,
      error: null, mesh_ready: false, source, demo, options,
    };
    mkdirSync(join(this.root, job.id));
    this.save(job, {});
    this.jobs.set(job.id, job);
    return job;
  }

  fromPhoto(photo: Photo, options: Options): string {
    const job = this.create(options, "photo", this.provider.demo);
    writeFileSync(this.file(job.id, photo.type === "image/png" ? "photo.png" : "photo.jpg"), photo.data);
    void this.work(job, (progress) => this.provider.imageToMesh(photo, progress));
    return job.id;
  }

  fromSample(name: string, options: Options): string {
    const data = sampleGlb(name), job = this.create(options, "sample", false);
    void this.work(job, async () => data);
    return job.id;
  }

  /** Same mesh, new settings. Does not call the provider, so it costs nothing. */
  rebuild(old: Job, options: Options): string {
    const job = this.create(options, old.source, old.demo);
    copyFileSync(this.file(old.id, "mesh.glb"), this.file(job.id, "mesh.glb"));
    void this.work(job);
    return job.id;
  }

  private async work(job: Job, getMesh?: (progress: StageProgress) => Promise<Uint8Array>): Promise<void> {
    try {
      Object.assign(job, { state: "running", label: "Generating the 3D model" });
      if (getMesh)
        writeFileSync(this.file(job.id, "mesh.glb"), await getMesh((label, progress) => Object.assign(job, { label, progress })));
      this.save(job, { mesh_ready: true, step: 2, label: "Waiting for a free processor", progress: 0 });
      if (this.active >= MAX_WORKERS) await new Promise<void>((go) => this.waiting.push(go));
      else this.active++;
      try {
        job.label = "Turning the shape into cells";
        await this.build(job);
      } finally {
        const next = this.waiting.shift(); // hand the slot over, or give it back
        if (next) next(); else this.active--;
      }
      this.save(job, { state: "done", label: "Done", progress: 1 });
    } catch (e) {
      let error = "Something went wrong on the server. The server log has the details.";
      if (e instanceof PipelineError) error = e.message;
      else console.error(`job ${job.id} failed`, e);
      this.save(job, { state: "failed", error });
    }
  }

  private build(job: Job): Promise<void> {
    const workerData: WorkerInput = { folder: join(this.root, job.id), options: job.options };
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL("./worker.ts", import.meta.url), { workerData, resourceLimits: { maxOldGenerationSizeMb: 4096 } });
      worker.on("message", (m: WorkerMessage) => {
        if ("done" in m) resolve();
        else if ("error" in m) reject(new PipelineError(m.error));
        else Object.assign(job, { ...m, label: m.step === 2 ? "Turning the shape into cells" : "Placing bricks" });
      });
      worker.on("error", (e: Error & { code?: string }) => reject(
        e.code === "ERR_WORKER_OUT_OF_MEMORY" || /Array buffer allocation failed/.test(e.message)
          ? new PipelineError("The server ran out of memory. Try a smaller size.") : e));
      worker.on("exit", (code) => reject(new Error(`The worker stopped early with code ${code}.`))); // no effect after "done"
    });
  }
}
