/** HTTP API and the built web page. */
import { existsSync, readFileSync } from "node:fs";
import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { PipelineError } from "../pipeline/errors.ts";
import { DEFAULTS, MAX_SIZE, MIN_SIZE, type Options } from "../pipeline/options.ts";
import { type Up, UPS } from "../pipeline/voxelize.ts";
import type { Job, Jobs } from "./jobs.ts";
import { cleanPhoto } from "./photo.ts";
import { type Provider, SAMPLES } from "./providers.ts";

const MAX_PHOTO = 20_000_000;
const TOO_LARGE = "This photo is larger than 20 MB.";
const FILES: Record<string, { type: string; saveAs?: string }> = {
  "mesh.glb": { type: "model/gltf-binary" },
  "result.json": { type: "application/json" },
  "model.ldr": { type: "application/x-ldraw", saveAs: "brick-model.ldr" },
  "parts.csv": { type: "text/csv; charset=utf-8", saveAs: "brick-model-parts.csv" },
  "wanted.xml": { type: "application/xml; charset=utf-8", saveAs: "brick-model-bricklink-wanted-list.xml" },
};

/** Settings from a form (all text) or from JSON. Missing ones get their default, others are ignored. */
function readOptions(raw: Record<string, unknown>): Options {
  const num = (name: "size" | "shell" | "yaw", min: number, max: number, whole: boolean) => {
    const v = raw[name], n = v === undefined ? DEFAULTS[name] : typeof v === "string" && v.trim() ? Number(v) : v;
    if (typeof n !== "number" || !(n >= min && n <= max) || (whole && !Number.isInteger(n)))
      throw new PipelineError(`${name} must be a ${whole ? "whole " : ""}number from ${min} to ${max}.`);
    return n;
  };
  const up = (raw.up ?? DEFAULTS.up) as Up;
  if (!UPS.includes(up)) throw new PipelineError(`up must be one of ${UPS.join(", ")}.`);
  const flag = (name: "hollow" | "symmetry" | "slopes") => (raw[name] === undefined ? DEFAULTS[name] : raw[name] === true || raw[name] === "true");
  return {
    ...DEFAULTS, up, hollow: flag("hollow"), symmetry: flag("symmetry"), slopes: flag("slopes"),
    size: num("size", MIN_SIZE, MAX_SIZE, true), shell: num("shell", 1, 6, true), yaw: num("yaw", -360, 360, false),
  };
}

export function createApp(provider: Provider, jobs: Jobs, web?: string): Hono {
  const app = new Hono();
  const fail = (c: Context, status: 400 | 403 | 404 | 409 | 413 | 500, detail: string) => c.json({ detail }, status);
  const need = (id: string): Job => {
    const job = jobs.get(id);
    if (!job) throw new HTTPException(404, { message: "This model does not exist." });
    return job;
  };

  app.onError((e, c) => {
    if (e instanceof PipelineError) return fail(c, 400, e.message);
    if (e instanceof HTTPException) return fail(c, e.status as 404, e.message || "This request is not allowed.");
    console.error(e);
    return fail(c, 500, "Something went wrong on the server. The server log has the details.");
  });
  app.notFound((c) => fail(c, 404, "This page does not exist."));
  // There is no login, so do not let other web sites start (paid) jobs through the visitor's browser.
  app.use("/api/*", csrf(), bodyLimit({ maxSize: MAX_PHOTO + 100_000, onError: (c) => fail(c, 413, TOO_LARGE) }));

  app.get("/api/config", (c) => c.json({ provider: provider.name, demo: provider.demo, samples: SAMPLES }));

  app.post("/api/jobs", async (c) => {
    const form = await c.req.parseBody().catch(() => { throw new PipelineError("The form could not be read."); });
    const { photo, sample } = form, options = readOptions(form);
    if (typeof sample === "string" && sample) return c.json({ id: jobs.fromSample(sample, options) }, 202);
    if (!(photo instanceof File)) throw new PipelineError("Choose a photo first.");
    if (photo.size > MAX_PHOTO) return fail(c, 413, TOO_LARGE);
    return c.json({ id: jobs.fromPhoto(await cleanPhoto(new Uint8Array(await photo.arrayBuffer())), options) }, 202);
  });

  app.post("/api/jobs/:id/rebuild", async (c) => {
    const job = need(c.req.param("id")), settings: unknown = await c.req.json().catch(() => null);
    if (!settings || typeof settings !== "object") throw new PipelineError("The settings could not be read.");
    if (!job.mesh_ready) return fail(c, 409, "This model has no 3D shape to rebuild from.");
    return c.json({ id: jobs.rebuild(job, readOptions(settings as Record<string, unknown>)) }, 202);
  });

  app.get("/api/jobs/:id", (c) => c.json(need(c.req.param("id"))));

  app.get("/api/jobs/:id/:name", (c) => {
    const job = need(c.req.param("id")), name = c.req.param("name");
    if (!Object.hasOwn(FILES, name)) return fail(c, 404, "Unknown file.");
    if (!(name === "mesh.glb" ? job.mesh_ready : job.state === "done")) return fail(c, 409, "This file is not ready yet.");
    const { type, saveAs } = FILES[name];
    return c.body(new Uint8Array(readFileSync(jobs.file(job.id, name))), 200, {
      "Content-Type": type, ...(saveAs && { "Content-Disposition": `attachment; filename="${saveAs}"` }),
    });
  });

  if (web && existsSync(web)) app.use("*", serveStatic({ root: web }));
  return app;
}
