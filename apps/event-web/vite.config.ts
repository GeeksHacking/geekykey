import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const backend = process.env.EVENT_API_URL ?? "http://localhost:8001";

export default defineConfig(({ mode }) => {
  const starter = mode === "starter";
  const source = (path: string) => fileURLToPath(new URL("./src/" + path, import.meta.url));
  return {
    publicDir: starter ? false : "public",
    plugins: [
      // Must run before the React plugin so route files are transformed first. Tests sit next
      // to the routes they cover, so the router skips *.test.ts(x) rather than warn about them.
      tanstackRouter({
        target: "react",
        autoCodeSplitting: true,
        ...(starter
          ? {
              generatedRouteTree: ".tanstack/starter-tree.ts",
              routeFileIgnorePattern: "(what-stays|\\.test)\\.tsx?$",
            }
          : { routeFileIgnorePattern: "\\.test\\.tsx?$" }),
      }),
      ...(starter
        ? [
            {
              name: "starter-assets",
              enforce: "pre" as const,
              transform(code: string, id: string) {
                if (id === source("styles/globals.css")) {
                  return code.replace(
                    /\/\* exhibit-print:start \*\/[\s\S]*?\/\* exhibit-print:end \*\//,
                    "",
                  );
                }
              },
              transformIndexHtml: (html: string) => html.replace(/<link rel="icon"[^>]*>/, ""),
            },
          ]
        : []),
      react(),
      tailwindcss(),
    ],
    resolve: {
      alias: {
        ...(starter
          ? {
              "@/event-profile": source("starter/profile.ts"),
              "@/api/create-client": source("starter/client.ts"),
              "@/routeTree.gen": source("../.tanstack/starter-tree.ts"),
            }
          : {}),
        "@": source(""),
      },
    },
    server: {
      port: 5173,
      // A phone on your Tailscale network can open the dev server through `tailscale serve`.
      allowedHosts: [".ts.net"],
      // Same-origin in dev so the HttpOnly session cookie needs no CORS setup.
      proxy: {
        "/api": { target: backend, changeOrigin: false },
        "/auth": { target: backend, changeOrigin: false },
      },
    },
  };
});
