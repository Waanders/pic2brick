import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { Jobs } from "./jobs.ts";
import { makeProvider } from "./providers.ts";

const root = join(import.meta.dirname, "..");
const stop = (message: string) => { console.error(message); process.exit(1); };

try {
  const provider = makeProvider(), port = Number(process.env.PORT || 8000);
  const jobs = new Jobs(join(process.env.PIC2BRICK_DATA || join(root, "data"), "jobs"), provider);
  const app = createApp(provider, jobs, join(root, "web/dist"));
  // Only this computer can connect. There is no login, see the README before you change this.
  const server = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => {
    console.log(`Pic2Brick runs at http://127.0.0.1:${port}`);
    console.log(provider.demo ? "Demo mode: photos are not used. Set TRIPO_API_KEY in .env to use them." : `Photos are sent to ${provider.name}.`);
  });
  server.on("error", (e: Error & { code?: string }) =>
    stop(e.code === "EADDRINUSE" ? `Port ${port} is in use. Stop the other program, or set PORT in .env.` : e.message));
} catch (e) {
  stop((e as Error).message);
}
