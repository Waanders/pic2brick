import { sampleBytes } from "./helpers.ts";

export interface Call { url: string; method: string; key: string | null; body: unknown }
const ok = (data: object) => Response.json({ code: 0, data });
export const refuse = (status: number, code: number) => Response.json({ code, status: "error", message: "x" }, { status });

/** Stands in for Tripo and follows its documented answers. create and tasks replace the normal answers. */
export function fakeTripo({ create = [], tasks }: { create?: Response[]; tasks?: (object | Response)[] } = {}) {
  const calls: Call[] = [];
  const answers = tasks ?? [
    { status: "queued" }, { status: "running", progress: 40 }, { status: "running" },
    { status: "success", progress: 100, output: { model_url: "https://cdn.example/m.glb" } },
  ];
  const answer = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    calls.push({ url, method: init.method ?? "GET", key: new Headers(init.headers).get("authorization"), body: init.body });
    if (url.endsWith("/v3/files")) return ok({ file_token: "file_abc" });
    if (url.endsWith("/v3/generation/image-to-model")) return create.shift() ?? ok({ task_id: "t1" });
    if (url.endsWith("/v3/tasks/t1")) {
      const t = answers.shift()!;
      return t instanceof Response ? t : ok(t);
    }
    return new Response(sampleBytes("duck"));
  };
  return { calls, fetch: answer as typeof fetch };
}
