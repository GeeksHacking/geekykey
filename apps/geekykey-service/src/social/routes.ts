import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Account } from "../memories/accounts.ts";
import { jsonBody } from "../lib/validate.ts";
import { rateLimited } from "../rate-limit.ts";
import { accountKey, bound, encode, friendships, type Reader, type Scope } from "./store.ts";

export interface SocialPolicy extends Scope {
  origin: string;
  userLimit: RateLimit;
  cursorKey: CryptoKey;
  reader?: Reader;
  /** Verify a current Portal-backed gk_session. Reject ambiguous sessions. */
  session(request: Request): Promise<Account | "ineligible" | null>;
}

const name = z
  .string()
  .trim()
  .refine((s) => s.length > 0 && [...s].length <= 32 && !/[\p{Cc}\p{Cs}]/u.test(s));
const named = z.strictObject({ name });
const code = z.strictObject({ code: z.string().min(1) });
const nfc = z.strictObject({ introduction_id: z.string().min(1) });
const invalid = (c: Context) =>
  c.json({ error: "validation_failed", issues: [{ path: [], message: "Invalid request" }] }, 400);
const missing = (c: Context) => c.json({ error: "not_found" }, 404);
const conflict = (c: Context) => c.json({ error: "pair_exists" }, 409);

function wire<T extends { created?: number; expires?: number }>({ expires, ...fields }: T) {
  delete fields.created;
  return expires === undefined
    ? fields
    : { ...fields, expires_at: new Date(expires).toISOString() };
}

export async function cursor(
  key: CryptoKey,
  account: string,
  route: string,
  time: number,
  id: string,
) {
  const bytes = new TextEncoder().encode(JSON.stringify([account, route, time, id]));
  const mac = await crypto.subtle.sign("HMAC", key, bytes);
  return time + "." + id + "." + encode(new Uint8Array(mac));
}

export async function pageStart(key: CryptoKey, account: string, route: string, token?: string) {
  if (token === undefined) return { time: 0, id: "" };
  const [stamp, id] = token.split(".");
  const time = Number(stamp);
  if (!Number.isSafeInteger(time) || !id || token !== (await cursor(key, account, route, time, id)))
    return null;
  return { time, id };
}

// Standalone until a trusted session policy and hosted access are approved.
export function socialRoutes(db: D1Database, policy?: SocialPolicy) {
  const app = new Hono<{
    Variables: { store: ReturnType<typeof friendships>; account: string };
  }>().basePath("/api/v1/me/social");
  app.onError((error, c) =>
    error instanceof HTTPException && error.status === 400
      ? invalid(c)
      : c.json({ error: "social_unavailable" }, 503),
  );
  app.notFound(missing);
  for (const path of ["/introductions/*", "/requests/*", "/friends/*", "/blocks/*"])
    app.use(path, async (c, next) => {
      c.header("Cache-Control", "private, no-store");
      c.header("Referrer-Policy", "no-referrer");
      if (!policy?.origin || !policy.issuer || !policy.environment)
        return c.json({ error: "social_unavailable" }, 503);
      const origin = c.req.header("Origin");
      const read = c.req.method === "GET";
      if (
        origin !== policy.origin &&
        !(origin === undefined && read && c.req.header("Sec-Fetch-Site") === "same-origin")
      )
        return c.json({ error: "forbidden" }, 403);
      const user = await policy.session(c.req.raw);
      if (!user) return c.json({ error: "unauthenticated" }, 401);
      if (user === "ineligible" || !bound(policy, user)) return c.json({ error: "forbidden" }, 403);
      if ((await policy.userLimit.limit({ key: user.subject })).success !== true)
        return rateLimited(c, { user_id: user.subject });
      const account = accountKey(user);
      const store = friendships(db, account);
      if (!(await store.active())) return c.json({ error: "forbidden" }, 403);
      const keys = [...new URL(c.req.url).searchParams.keys()];
      if (keys.length && (!read || keys.length !== 1 || keys[0] !== "cursor")) return invalid(c);
      if ((c.req.method !== "POST" || c.req.path.endsWith("/accept")) && c.req.raw.body !== null)
        return invalid(c);
      c.set("store", store);
      c.set("account", account);
      return next();
    });
  if (!policy) return app;
  for (const kind of ["introductions", "requests", "friends", "blocks"] as const) {
    app.get("/" + kind, async (c) => {
      const start = await pageStart(policy.cursorKey, c.var.account, kind, c.req.query("cursor"));
      if (!start) return invalid(c);
      const rows =
        kind === "introductions" && !policy.reader
          ? []
          : await c.var.store.list(kind, start.time, start.id);
      const last = rows[49];
      const next_cursor =
        rows.length > 50
          ? await cursor(policy.cursorKey, c.var.account, kind, last.created, last.id)
          : null;
      return c.json({ [kind]: rows.slice(0, 50).map(wire), next_cursor });
    });
    app.delete("/" + kind + "/:id", async (c) =>
      (await c.var.store.remove(kind, c.req.param("id") ?? "")) ? c.body(null, 204) : missing(c),
    );
  }
  app.post("/introductions", jsonBody(named), async (c) =>
    c.json(wire(await c.var.store.create(c.req.valid("json").name)), 201),
  );
  app.post("/introductions/:id/offer", jsonBody(named), async (c) => {
    if (!policy.reader) return missing(c);
    const row = await c.var.store.offer(c.req.param("id"), c.req.valid("json").name);
    return !row ? missing(c) : row === "pair_exists" ? conflict(c) : c.json(wire(row));
  });
  app.post("/introductions/preview", jsonBody(z.union([code, nfc])), async (c) => {
    const input = c.req.valid("json");
    if ("introduction_id" in input && !policy.reader) return missing(c);
    const row = await c.var.store.preview(input);
    return row ? c.json(wire(row)) : missing(c);
  });
  app.post(
    "/requests",
    jsonBody(z.union([code.extend({ name }), nfc.extend({ name })])),
    async (c) => {
      const input = c.req.valid("json");
      if ("introduction_id" in input && !policy.reader) return missing(c);
      const row = await c.var.store.request(input, input.name);
      return !row ? missing(c) : row === "pair_exists" ? conflict(c) : c.json(wire(row), 201);
    },
  );
  app.post("/requests/:id/accept", async (c) => {
    const row = await c.var.store.accept(c.req.param("id"));
    return row ? c.json(row) : missing(c);
  });
  app.post("/blocks", jsonBody(z.strictObject({ peer_id: z.string().min(1) })), async (c) => {
    const result = await c.var.store.block(c.req.valid("json").peer_id);
    return result ? c.json(result.row, result.created ? 201 : 200) : missing(c);
  });
  return app;
}
