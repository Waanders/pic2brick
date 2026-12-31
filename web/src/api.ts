import type { Config, Job, Options, Result } from "./types";

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, init);
  } catch {
    throw new ApiError("The server cannot be reached. Check that it is running.", 0);
  }
  if (r.ok) return r.json() as Promise<T>;
  let text = `The server answered with an error (${r.status}).`;
  try {
    const { detail } = await r.json();
    if (typeof detail === "string") text = detail;
  } catch { /* not JSON, keep the general text */ }
  throw new ApiError(text, r.status);
}

export const fileUrl = (id: string, name: "mesh.glb" | "result.json" | "model.ldr" | "parts.csv" | "wanted.xml") => `/api/jobs/${id}/${name}`;
export const getConfig = () => call<Config>("/api/config");
export const getJob = (id: string) => call<Job>(`/api/jobs/${id}`);
export const getResult = (id: string) => call<Result>(fileUrl(id, "result.json"));

export function createJob(input: { photo: File } | { sample: string }, o: Options) {
  const f = new FormData();
  if ("photo" in input) f.append("photo", input.photo);
  else f.append("sample", input.sample);
  f.append("size", String(o.size));
  f.append("hollow", String(o.hollow));
  f.append("shell", String(o.shell));
  return call<{ id: string }>("/api/jobs", { method: "POST", body: f });
}

export const rebuildJob = (id: string, o: Options) =>
  call<{ id: string }>(`/api/jobs/${id}/rebuild`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(o),
  });
