import { env } from "cloudflare:workers";
import { forward } from "./forward.ts";
import { hashedFile, isHashedFilePath } from "./hashed-files.ts";

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (isHashedFilePath(pathname)) return hashedFile(env.ASSETS, request);
    return forward(env.GEEKYKEY_SERVICE, request);
  },
} satisfies ExportedHandler<Env>;
