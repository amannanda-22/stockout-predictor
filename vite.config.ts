import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8787" } },
  build: { target: "es2022" },
  test: {
    projects: [
      { extends: true, test: { name: "server", include: ["tests/unit/**/*.test.ts"], environment: "node", env: { WORKFLOW_DB: ":memory:" } } },
      { extends: true, test: { name: "browser", include: ["tests/unit/**/*.test.tsx"], environment: "jsdom", setupFiles: ["tests/unit/setup.ts"] } },
    ],
  },
});
