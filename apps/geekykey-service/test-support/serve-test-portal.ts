/** Local HTTP entry point for browser checks. This fixture uses a single test account. */
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { fakePortal } from "./portal-provider.ts";

const issuer = "http://127.0.0.1:9099/";
const redirectUri = process.argv[2] ?? "http://localhost:5174/auth/callback";
const provider = await fakePortal(issuer, redirectUri);

createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", issuer);
    const body = request.method === "POST" ? new URLSearchParams(await text(request)) : undefined;
    const result =
      url.pathname === "/test-authorizations"
        ? Response.json(provider.authorizations)
        : await provider.respond(url, body, request.headers.authorization);
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    response.writeHead(500).end();
  }
}).listen(9099, "127.0.0.1", () => console.log("Test Portal listening at", issuer));
