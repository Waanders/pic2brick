import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { expect, test, vi } from "vitest";
import { PipelineError } from "../pipeline/errors.ts";
import type { Result } from "../pipeline/pipeline.ts";
import { createApp } from "../server/app.ts";
import { type Job, Jobs } from "../server/jobs.ts";
import { mockProvider, type Photo, type Provider, tripoProvider } from "../server/providers.ts";
import { fakeTripo } from "./fakeTripo.ts";
import { cellsFromLdr, lots, sampleBytes } from "./helpers.ts";

const newDir = () => mkdtempSync(join(tmpdir(), "p2b-"));
const picture = (width = 300, height = 300) => sharp({ create: { width, height, channels: 3, background: { r: 200, g: 30, b: 30 } } });
const jpeg = async (w?: number, h?: number) => new Uint8Array(await picture(w, h).jpeg().toBuffer());

function client(provider: Provider = mockProvider(10), dir = newDir()) {
  const app = createApp(provider, new Jobs(dir, provider));
  const post = (url: string, body: BodyInit, headers: Record<string, string> = {}) =>
    app.request(url, { method: "POST", body, headers: { Origin: "http://localhost", ...headers } });
  return {
    get: (url: string) => app.request(url),
    post,
    /** A form with an optional photo and text fields. */
    create(fields: Record<string, string | number>, photo?: Uint8Array<ArrayBuffer>, headers?: Record<string, string>) {
      const f = new FormData();
      for (const [k, v] of Object.entries(fields)) f.append(k, String(v));
      if (photo) f.append("photo", new Blob([photo]), "a.jpg");
      return post("/api/jobs", f, headers);
    },
    async finish(r: Response) {
      expect(r.status).toBe(202);
      const { id } = (await r.json()) as { id: string };
      return vi.waitFor(async () => {
        const job = (await (await app.request(`/api/jobs/${id}`)).json()) as Job;
        if (job.state !== "done" && job.state !== "failed") throw new Error(`still ${job.label}`);
        return job;
      }, { timeout: 25_000, interval: 30 });
    },
  };
}

test("from photo to downloads, and rebuild", async () => {
  const c = client(), job = await c.finish(await c.create({ size: 16, hollow: "true" }, await jpeg()));
  expect(job).toMatchObject({ state: "done", demo: true, source: "photo", error: null, progress: 1 });
  const url = `/api/jobs/${job.id}`, res = (await (await c.get(`${url}/result.json`)).json()) as Result;
  expect((await (await c.get(`${url}/mesh.glb`)).text()).slice(0, 4)).toBe("glTF");
  expect(res.options).toMatchObject({ size: 16, hollow: true });
  expect(cellsFromLdr(await (await c.get(`${url}/model.ldr`)).text()).size).toBe(res.stats.cells);
  expect((await c.get(`${url}/parts.csv`)).headers.get("content-disposition")).toContain("brick-model-parts.csv");
  const wanted = await c.get(`${url}/wanted.xml`);
  expect(wanted.headers.get("content-disposition")).toContain("brick-model-bricklink-wanted-list.xml");
  expect(lots(await wanted.text()).reduce((sum, l) => sum + l.qty, 0)).toBe(res.stats.pieces);
  // Rebuild reuses the mesh with other settings.
  const again = await c.finish(await c.post(`${url}/rebuild`, JSON.stringify({ size: 20, yaw: 90 }), { "Content-Type": "application/json" }));
  expect(again).toMatchObject({ state: "done", source: "photo", options: { size: 20, yaw: 90, hollow: false, symmetry: true, slopes: true } });
  const plain = await c.finish(await c.post(`${url}/rebuild`, JSON.stringify({ size: 20, symmetry: false, slopes: false }), { "Content-Type": "application/json" }));
  expect(plain).toMatchObject({ state: "done", options: { symmetry: false, slopes: false } });
});

test("the server keeps answering while it places bricks", async () => {
  const c = client(), { id } = (await (await c.create({ sample: "duck", size: 48 })).json()) as { id: string };
  let slowest = 0, polls = 0, state = "";
  while (state !== "done") {
    const t = performance.now();
    ({ state } = (await (await c.get(`/api/jobs/${id}`)).json()) as Job);
    slowest = Math.max(slowest, performance.now() - t);
    polls++;
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(polls).toBeGreaterThan(10);
  expect(slowest).toBeLessThan(250);
});

test("more jobs than workers all finish", async () => {
  const c = client(), jobs = await Promise.all(["duck", "robot", "mushroom", "avocado", "duck"].map(async (sample) => c.finish(await c.create({ sample, size: 16 }))));
  expect(jobs.map((j) => j.state)).toEqual(Array(5).fill("done"));
});

test("finished jobs survive a restart, unfinished ones are marked as failed", async () => {
  const dir = newDir(), a = client(undefined, dir), done = await a.finish(await a.create({ sample: "duck", size: 16 }));
  const { id } = (await (await a.create({ size: 16 }, await jpeg())).json()) as { id: string };
  const b = client(undefined, dir);
  expect(await (await b.get(`/api/jobs/${done.id}`)).json()).toMatchObject({ state: "done" });
  expect(await (await b.get(`/api/jobs/${id}`)).json()).toMatchObject({ state: "failed", error: expect.stringContaining("restarted") });
  await vi.waitFor(async () => expect(((await (await a.get(`/api/jobs/${id}`)).json()) as Job).state).toBe("done"), { timeout: 20_000 });
});

test("bad requests get a readable answer", async () => {
  const c = client(), ok = await jpeg();
  const check = async (r: Response | Promise<Response>, status: number, text: string) => {
    const res = await r, { detail } = (await res.json()) as { detail: string };
    expect([res.status, detail]).toEqual([status, expect.stringContaining(text)]);
  };
  await check(c.create({}), 400, "Choose a photo");
  await check(c.create({}, new TextEncoder().encode("hello")), 400, "not a readable");
  await check(c.create({}, new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg' width='300' height='300'/>")), 400, "not a readable");
  await check(c.create({}, ok.slice(0, ok.length / 2)), 400, "not a readable");
  await check(c.create({}, await jpeg(40, 400)), 400, "too small");
  await check(c.create({}, await jpeg(10_000, 6_001)), 400, "too many pixels");
  await check(c.create({}, new Uint8Array(20_000_001)), 413, "larger than");
  await check(c.create({}, new Uint8Array(21_000_000)), 413, "larger than");
  for (const size of [257, 15, "abc", "", 20.5]) await check(c.create({ size }, ok), 400, "size must be");
  await check(c.create({ sample: "../../etc/passwd" }), 400, "Unknown sample");
  await check(c.get("/api/jobs/nope"), 404, "does not exist");
  const { id } = await c.finish(await c.create({ sample: "duck", size: 16 }));
  await check(c.get(`/api/jobs/${id}/state.json`), 404, "Unknown file");
  await check(c.get(`/api/jobs/${id}/constructor`), 404, "Unknown file");
  await check(c.post(`/api/jobs/${id}/rebuild`, "{", { "Content-Type": "application/json" }), 400, "could not be read");
  await check(c.post(`/api/jobs/${id}/rebuild`, '{"up":"w"}', { "Content-Type": "application/json" }), 400, "up must be");
  await check(c.create({ sample: "duck" }, undefined, { Origin: "https://evil.example" }), 403, "not allowed");
});

test("photos are turned upright, made smaller and lose their metadata", async () => {
  let seen: Photo | undefined;
  const c = client({ ...mockProvider(), imageToMesh: async (p) => { seen = p; return sampleBytes("duck"); } });
  const raw = await picture(3000, 1500).jpeg().withMetadata({ orientation: 6 }).withExifMerge({ IFD0: { Make: "SecretCam" } }).toBuffer();
  expect(raw.includes("SecretCam")).toBe(true);
  await c.finish(await c.create({ size: 16 }, new Uint8Array(raw)));
  const meta = await sharp(seen!.data).metadata();
  expect([seen!.type, meta.width, meta.height, meta.exif, meta.orientation]).toEqual(["image/jpeg", 1024, 2048, undefined, undefined]);
  expect(Buffer.from(seen!.data).includes("SecretCam")).toBe(false);
  await c.finish(await c.create({ size: 16 }, new Uint8Array(await picture().ensureAlpha(0.5).png().toBuffer())));
  expect(seen!.type).toBe("image/png");
});

test("failures are reported, and details stay in the log", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const failing = (e: Error) => client({ ...mockProvider(), imageToMesh: () => Promise.reject(e) });
  for (const [c, text] of [
    [failing(new PipelineError("no credits")), "no credits"],
    [failing(new Error("secret path")), "Something went wrong"],
    [client({ ...mockProvider(), imageToMesh: async () => new Uint8Array(9) }), "damaged"], // fails inside the worker
  ] as const) {
    const job = await c.finish(await c.create({}, await jpeg()));
    expect(job).toMatchObject({ state: "failed", error: expect.stringContaining(text) });
    expect(JSON.stringify(job)).not.toContain("secret");
  }
  expect(log).toHaveBeenCalledTimes(1);
  log.mockRestore();
});

test("the API key is never served", async () => {
  const c = client(tripoProvider("KEY-123", { poll: 0, fetch: fakeTripo().fetch }));
  const job = await c.finish(await c.create({ size: 16 }, await jpeg()));
  expect(job).toMatchObject({ state: "done", demo: false });
  for (const url of ["/api/config", `/api/jobs/${job.id}`, `/api/jobs/${job.id}/result.json`]) expect(await (await c.get(url)).text()).not.toContain("KEY-123");
});
