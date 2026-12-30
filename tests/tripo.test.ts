import { expect, test } from "vitest";
import { PipelineError } from "../pipeline/errors.ts";
import { makeProvider, type Photo, tripoProvider } from "../server/providers.ts";
import { fakeTripo, refuse } from "./fakeTripo.ts";

const photo: Photo = { data: new Uint8Array([1, 2, 3]), type: "image/jpeg" };
const run = (fake: ReturnType<typeof fakeTripo>, options = {}, progress = (_: string, _f: number) => {}) =>
  tripoProvider("KEY-123", { poll: 0, fetch: fake.fetch, ...options }).imageToMesh(photo, progress);
const creates = (fake: ReturnType<typeof fakeTripo>) => fake.calls.filter((c) => c.url.endsWith("image-to-model")).length;

test("happy path", async () => {
  const fake = fakeTripo(), seen: number[] = [];
  const glb = await run(fake, {}, (_, f) => seen.push(f));
  expect(Buffer.from(glb.subarray(0, 4)).toString()).toBe("glTF");
  const file = (fake.calls[0].body as FormData).get("file") as File;
  expect([file.name, file.type, file.size]).toEqual(["photo.jpg", "image/jpeg", 3]);
  expect(JSON.parse(fake.calls[1].body as string)).toMatchObject({ input: "file_abc", model: "v3.5-20261108", texture: true });
  expect(fake.calls.slice(0, -1).every((c) => c.key === "Bearer KEY-123")).toBe(true);
  expect(fake.calls.at(-1)).toMatchObject({ url: "https://cdn.example/m.glb", key: null }); // the file server never sees the key
  expect(seen.every((f) => f >= 0 && f <= 1)).toBe(true);
});

test.each([
  ["no credits", () => fakeTripo({ create: [refuse(403, 2010)] }), "credits"],
  ["a wrong key", () => fakeTripo({ create: [refuse(401, 1002)] }), "TRIPO_API_KEY"],
  ["a server error, which may already be billed", () => fakeTripo({ create: [refuse(500, 1000)] }), "HTTP 500"],
  ["an answer that is not JSON", () => fakeTripo({ create: [new Response("<html>")] }), "HTTP 200"],
  ["a failed task", () => fakeTripo({ tasks: [{ status: "failed", error_message: "blurry" }] }), "blurry"],
  ["a missing file", () => fakeTripo({ tasks: [{ status: "success", output: {} }] }), "no model file"],
])("%s is reported, and paid work is not started twice", async (_, make, text) => {
  const fake = make(), error = await run(fake).then(() => null, (e: Error) => e);
  expect(error).toBeInstanceOf(PipelineError);
  expect(error!.message).toContain(text);
  expect(error!.message).not.toContain("KEY-123");
  expect(creates(fake)).toBe(1);
});

test("retries what is safe: refusals for being busy, and status checks", async () => {
  const fake = fakeTripo({ create: [refuse(429, 2000)], tasks: [refuse(503, 1008), { status: "success", output: { model_url: "https://cdn.example/m.glb" } }] });
  await run(fake);
  expect(creates(fake)).toBe(2);
});

test("network errors: the paid call is not repeated, the others are", async () => {
  const cut = (part: string) => {
    const fake = fakeTripo();
    let first = true;
    const send = ((url: string, init?: RequestInit) => {
      if (first && url.includes(part)) { first = false; return Promise.reject(new TypeError("fetch failed", { cause: { code: "ECONNRESET" } })); }
      return fake.fetch(url, init);
    }) as typeof fetch;
    return run({ ...fake, fetch: send });
  };
  await expect(cut("image-to-model")).rejects.toThrow("Could not reach Tripo (ECONNRESET)");
  await cut("/tasks/");
  await cut("cdn.example");
});

test("gives up on a stuck task", async () => {
  await expect(run(fakeTripo({ tasks: [{ status: "unknown" }] }), { timeout: -1 })).rejects.toThrow("did not finish");
});

test("which provider is used", () => {
  expect(makeProvider({}).name).toBe("mock");
  expect(makeProvider({ TRIPO_API_KEY: "k" }).name).toBe("tripo");
  expect(makeProvider({ TRIPO_API_KEY: "k", PIC2BRICK_PROVIDER: "mock" }).name).toBe("mock");
  expect(() => makeProvider({ PIC2BRICK_PROVIDER: "tripo" })).toThrow("TRIPO_API_KEY");
  expect(() => makeProvider({ PIC2BRICK_PROVIDER: "other" })).toThrow("other");
});
