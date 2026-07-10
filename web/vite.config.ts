/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Vite + Vitest config. Tests laufen unter jsdom (WebCrypto via Node globalThis.crypto).
export default defineConfig({
  // Same-origin-Auslieferung: der Schnack-Server serviert das gebaute SPA statisch
  // unter <server>/app. Alle Asset-URLs müssen daher mit /app/ präfigiert sein.
  base: "/app/",
  plugins: [react()],
  server: {
    port: 5173,
  },
  test: {
    globals: true,
    environment: "jsdom",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
