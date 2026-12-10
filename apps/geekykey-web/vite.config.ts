import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const backend = "http://localhost:8000";

export default defineConfig({
  plugins: [
    // Must run before the React plugin so route files are transformed first. Tests sit next
    // to the routes they cover, so the router skips *.test.ts(x) rather than warn about them.
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      routeFileIgnorePattern: "\\.test\\.tsx?$",
    }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    port: 5174,
    strictPort: true,
    // Same-origin in dev so the HttpOnly session cookie needs no CORS setup.
    proxy: {
      "/api": { target: backend, changeOrigin: false },
      // Wrangler checks the proxy Host. Keep the browser's Origin for token launch forms.
      "/auth": { target: backend, changeOrigin: true },
    },
  },
});
