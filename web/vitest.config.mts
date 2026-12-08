import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["lib/**/*.test.ts"],
  },
  resolve: {
    alias: {
      // `server-only` throws outside a React Server Component. The functions under
      // test do not touch a request; the alias only lets the import resolve.
      "server-only": path.resolve(import.meta.dirname, "test/server-only.ts"),
      "@": path.resolve(import.meta.dirname, "."),
    },
  },
});
