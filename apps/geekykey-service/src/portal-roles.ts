import { loginTransactionId, newLoginTransactionId, roleGrant } from "@geekykey/login-link";
import { Hono } from "hono";
import { z } from "zod";
import type { EventServiceEntry, PortalConfig } from "./config.ts";
import { jsonBody } from "./lib/validate.ts";
import { askService, type Send, Unanswered } from "./service-request.ts";
import { eventServiceAuth } from "./station-message-routes.ts";

// The Portal sets sub to User.Id.ToString(). Keep the canonical UUID as the
// same user_id the claims backend supplies for station taps.
export const portalUserId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const identity = z.object({
  sub: z.string().regex(portalUserId),
  hackathon_id: roleGrant.shape.hackathon_id,
});
const stored = identity.extend({
  event: z.string(),
  token: z.string().min(1),
  expires_at: z.int(),
  issuer: z.string(),
  client: z.string(),
});
const userInfo = identity.extend({ organizer_role: roleGrant.shape.organizer_role });

async function check(
  portal: PortalConfig,
  send: Send,
  record: z.infer<typeof stored>,
  grant: string,
) {
  const checked_at = Date.now();
  if (
    record.expires_at <= checked_at ||
    record.issuer !== portal.issuer.href ||
    record.client !== portal.clientId
  )
    throw new Error("Expired grant");
  const url = new URL("/connect/userinfo", portal.issuer);
  url.searchParams.set("hackathon_id", record.hackathon_id);
  const result = await askService(send, {
    method: "GET",
    url: url.href,
    key: record.token,
    signal: AbortSignal.timeout(4000),
    answer: userInfo,
    fail: Unanswered,
  });
  if (
    result.sub !== record.sub ||
    result.hackathon_id !== record.hackathon_id ||
    record.expires_at <= Date.now()
  )
    throw new Error("Invalid Portal identity");
  return {
    grant,
    checked_at,
    expires_at: record.expires_at,
    hackathon_id: record.hackathon_id,
    organizer_role: result.organizer_role,
  };
}

export async function issueGrant(
  portal: PortalConfig,
  send: Send,
  event: string,
  hackathon_id: string,
  sub: string,
  token: string,
  lifetime: number,
) {
  const grant = newLoginTransactionId();
  const ttl = Math.min(43200, Math.floor(lifetime));
  const record = stored.parse({
    sub,
    hackathon_id,
    event,
    token,
    expires_at: Date.now() + ttl * 1000,
    issuer: portal.issuer.href,
    client: portal.clientId,
  });
  const permissions = await check(portal, send, record, grant);
  await portal.grants!.put(grant, JSON.stringify(record), { expirationTtl: Math.max(60, ttl) });
  return permissions;
}

export function roleRoutes(portal: PortalConfig, events: EventServiceEntry[], send: Send) {
  const app = new Hono();
  app.post(
    "/check",
    eventServiceAuth(events, 5000),
    jsonBody(identity.extend({ grant: loginTransactionId }).strict()),
    async (c) => {
      const { sender } = c.var;
      const { grant, sub, hackathon_id } = c.req.valid("json");
      if (!sender.portalSignIn || sender.hackathonId !== hackathon_id)
        return c.json({ error: "forbidden" }, 403);
      try {
        const record = stored.parse(await portal.grants!.get(grant, "json"));
        if (
          record.event !== sender.id ||
          record.sub !== sub ||
          record.hackathon_id !== hackathon_id
        )
          return c.json({ error: "forbidden" }, 403);
        const permissions = await check(portal, send, record, grant);
        return c.json({ sub, ...permissions });
      } catch {
        return c.json({ error: "login_unavailable" }, 503);
      }
    },
  );
  return app;
}
