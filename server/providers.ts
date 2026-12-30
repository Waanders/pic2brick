/**
 * Stage 1: photo to mesh, behind one small interface.
 *
 * Add a provider by writing an object with imageToMesh() and listing it in makeProvider().
 * API facts for Tripo were taken from https://developers.tripo3d.ai/en/docs on 2026-12-30
 * (files, generation-image-to-model/standard, task-query, error-handling).
 */
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { readBytes } from "../pipeline/assets.ts";
import { PipelineError } from "../pipeline/errors.ts";

export type StageProgress = (label: string, fraction: number) => void;
export interface Photo { data: Uint8Array<ArrayBuffer>; type: "image/jpeg" | "image/png" }
export interface Provider {
  name: string;
  demo: boolean; // true when the photo is not really used
  /** Return a binary glTF file. Throw PipelineError with a readable message on failure. */
  imageToMesh(photo: Photo, progress: StageProgress): Promise<Uint8Array>;
}

export const SAMPLES = ["duck", "robot", "mushroom", "avocado"];

export function sampleGlb(name: string): Uint8Array {
  if (!SAMPLES.includes(name)) throw new PipelineError(`Unknown sample "${name}".`);
  return readBytes(`samples/${name}.glb`);
}

/** Ignores the photo and returns a bundled sample, chosen by the photo's hash. */
export const mockProvider = (delay = 1500): Provider => ({
  name: "mock",
  demo: true,
  async imageToMesh({ data }, progress) {
    for (let i = 0; i < 5; i++) {
      progress("Demo mode: loading a sample instead of your photo", i / 5);
      await sleep(delay / 5);
    }
    return sampleGlb(SAMPLES[createHash("sha256").update(data).digest()[0] % SAMPLES.length]);
  },
});

const BASE = "https://openapi.tripo3d.ai/v3", MODEL = "v3.5-20261108", MAX_MODEL_BYTES = 200_000_000;
const HINTS: Record<number, string> = {
  2: "The Tripo API key was not accepted. Check TRIPO_API_KEY.",
  1002: "The Tripo API key was not accepted. Check TRIPO_API_KEY.",
  2000: "Tripo is already working on the maximum number of models for this account. Try again in a minute.",
  1007: "Tripo is rate limiting this account. Try again in a minute.",
  2008: "Tripo rejected this photo under its content policy. Try a different photo.",
  2010: "The Tripo account has not enough credits. Top it up in the Tripo console.",
  2015: "The configured Tripo model version has been retired. Set TRIPO_MODEL to a current version.",
};

export interface TripoOptions { model?: string; timeout?: number; poll?: number; fetch?: typeof fetch }

export function tripoProvider(key: string, { model = MODEL, timeout = 900_000, poll = 3000, fetch: send = fetch }: TripoOptions = {}): Provider {
  const pause = (attempt: number, most: number) => sleep(Math.min(1000 * 2 ** attempt, most) * Math.min(poll / 1000, 1));
  const reason = (e: unknown) => (e as Error).name === "TimeoutError" ? "it took too long to answer"
    : ((e as { cause?: { code?: string } }).cause?.code ?? "network error");

  /** Creating a task costs credits, so that call is never repeated after an unclear failure. */
  async function call(method: "GET" | "POST", path: string, body?: FormData | object): Promise<Record<string, any>> {
    const retry = method === "GET";
    for (let attempt = 0; ; attempt++) {
      const last = attempt === 4;
      let r: Response, answer: { code?: number; data?: Record<string, any>; message?: string } | null;
      try {
        r = await send(BASE + path, {
          method, redirect: "error", signal: AbortSignal.timeout(60_000),
          headers: { Authorization: `Bearer ${key}`, ...(body && !(body instanceof FormData) && { "Content-Type": "application/json" }) },
          body: body instanceof FormData ? body : body && JSON.stringify(body),
        });
        const text = await r.text();
        try { answer = JSON.parse(text); } catch { answer = null; }
      } catch (e) {
        if (retry && !last) { await pause(attempt, 10_000); continue; }
        throw new PipelineError(`Could not reach Tripo (${reason(e)}).`);
      }
      if (r.status === 200 && answer?.code === 0 && answer.data) return answer.data;
      // 429 means the request was refused, so repeating it is safe for every call.
      if ((r.status === 429 || (retry && r.status >= 500)) && !last) {
        const wait = Number(r.headers.get("retry-after"));
        await (wait > 0 ? sleep(Math.min(wait, 60) * Math.min(poll, 1000)) : pause(attempt, 60_000));
        continue;
      }
      const code = answer?.code;
      const text = HINTS[code ?? -1] ?? `Tripo refused the request: ${answer?.message || "no reason given"}.`;
      throw new PipelineError(`${text} (HTTP ${r.status}, code ${code ?? "none"})`);
    }
  }

  /** The signed link points to another server, so this request does not carry the API key. */
  async function download(url: string): Promise<Uint8Array> {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await send(url, { signal: AbortSignal.timeout(300_000) });
        if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of r.body) {
          chunks.push(chunk);
          size += chunk.length;
          if (size > MAX_MODEL_BYTES) throw new PipelineError("The 3D file from Tripo is too large to process.");
        }
        const data = Buffer.concat(chunks);
        if (data.toString("latin1", 0, 4) !== "glTF") throw new PipelineError("Tripo returned a file that is not a GLB model.");
        return data;
      } catch (e) {
        if (e instanceof PipelineError) throw e;
        const { message } = e as Error;
        if (attempt === 2) throw new PipelineError(`Could not download the model from Tripo (${message.startsWith("HTTP") ? message : reason(e)}).`);
        await pause(attempt, 10_000);
      }
    }
  }

  return {
    name: "tripo",
    demo: false,
    async imageToMesh(photo, progress) {
      progress("Sending the photo to Tripo", 0);
      const form = new FormData();
      form.append("file", new Blob([photo.data], { type: photo.type }), photo.type === "image/png" ? "photo.png" : "photo.jpg");
      const { file_token } = await call("POST", "/files", form);
      if (!file_token) throw new PipelineError("Tripo did not confirm the upload.");
      const { task_id } = await call("POST", "/generation/image-to-model", {
        input: file_token, model, texture: true, pbr: true, texture_quality: "standard",
        delight: true,       // remove shadows from the texture, they would turn into wrong brick colors
        face_limit: 100_000, // far more detail than 64 studs can show
      });
      if (!task_id) throw new PipelineError("Tripo did not start a task.");
      const end = Date.now() + timeout;
      for (;;) {
        const t = await call("GET", `/tasks/${encodeURIComponent(task_id)}`);
        if (t.status === "success") {
          const url = t.output?.model_url;
          if (typeof url !== "string" || !url.startsWith("https://")) throw new PipelineError("Tripo finished but returned no model file.");
          progress("Downloading the 3D shape", 0.92);
          return download(url);
        }
        if (["failed", "cancelled", "banned", "expired"].includes(t.status))
          throw new PipelineError(`Tripo could not make a model from this photo (${t.error_message || t.status}).`);
        if (Date.now() > end)
          throw new PipelineError(`Tripo did not finish within ${Math.round(timeout / 60_000)} minutes. Its task id is ${task_id}.`);
        progress(t.status === "queued" ? "Waiting in Tripo's queue" : "Tripo is building the 3D shape",
          0.05 + 0.85 * Math.min(Number(t.progress) || 0, 100) / 100);
        await sleep(poll);
      }
    },
  };
}

/** PIC2BRICK_PROVIDER is "mock" or "tripo". Unset: tripo when TRIPO_API_KEY exists, else mock. */
export function makeProvider(env: Record<string, string | undefined> = process.env): Provider {
  const key = env.TRIPO_API_KEY?.trim();
  const name = env.PIC2BRICK_PROVIDER?.trim().toLowerCase() || (key ? "tripo" : "mock");
  if (name === "mock") return mockProvider();
  if (name !== "tripo") throw new Error(`Unknown PIC2BRICK_PROVIDER "${name}". Use mock or tripo.`);
  if (!key) throw new Error("PIC2BRICK_PROVIDER is tripo, but TRIPO_API_KEY is not set.");
  return tripoProvider(key, { model: env.TRIPO_MODEL?.trim() || MODEL });
}
