import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { testTimeout: 30_000, experimental: { viteModuleRunner: false } }, // Node runs the .ts files itself, like in production
});
