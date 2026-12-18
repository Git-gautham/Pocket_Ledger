import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "server-only": path.resolve(import.meta.dirname, "tests/server-only-stub.ts"),
    },
  },
  // Each PGlite test file starts its own WASM Postgres; too many at once can fail to initialise.
  test: { environment: "node", include: ["tests/**/*.test.ts"], testTimeout: 30000, maxWorkers: 3 },
});
