import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => ({
  plugins: [svelte()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  // The bundle is read from disk, so its size does not matter.
  build: { target: "es2022", chunkSizeWarningLimit: 800 },
  // Component tests mount in the browser build of Svelte.
  ...(mode === "test" && { resolve: { conditions: ["browser"] } }),
  test: { environment: "jsdom", include: ["src/**/*.test.ts"] },
}));
