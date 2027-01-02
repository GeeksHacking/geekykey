import { readSpace, saveSpace, spaceEdit, type Compatible } from "./space.ts";
import {
  memoryGrantForRelease,
  memoryGrantRequest,
  type MemoryGrantRequest,
  type ReleaseManifest,
} from "@geekshacking/handoff";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { bearerKey } from "../lib/bearer-key.ts";
import { noStore } from "../lib/no-store.ts";
import { jsonBody, pathParams } from "../lib/validate.ts";
import { accounts, type Account } from "./accounts.ts";

import { releaseReader } from "./releases.ts";

const eventPath = z.strictObject({ event_id: memoryGrantRequest.shape.event_id });
const edit = z.strictObject({
  revision: z.int().nonnegative(),
  avatar: z.json(),
  layout: z.json(),
});

interface Delivery {
  environment: string;
  eventId: string;
  title: string;
  enabled: boolean;
}

interface Evidence extends Account {
  eventId: string;
  evidenceRef: string;
  stationId: string;
  clientTapId: string;
}

/** Trusted adapters only. None of these checks can use current card ownership. */
export interface MemoryPolicy {
  /** Invalidate only after the owner edit has committed. */
  changed?(owner: Account): Promise<void>;
  compatible?: Compatible;
  authenticate(key: string): Promise<Delivery | null>;
  session(request: Request): Promise<Account | null>;
  /** Recover the immutable verified owner at use, including on retries. */
  evidence(environment: string, eventId: string, reference: string): Promise<Evidence | null>;
  /** Approve only a qualifying accepted action for this exact tap and grant. */
  approve(evidence: Evidence, request: MemoryGrantRequest): Promise<boolean>;
  /** Validate both documents and enumerate every item they use, or reject. */
  referencedItems(input: z.infer<typeof edit>, release: ReleaseManifest): string[] | null;
}

function validAccount(account: Account | null, environment: string): account is Account {
  return (
    !!environment && account?.environment === environment && !!account.issuer && !!account.subject
  );
}

// Deliberately unmounted. The current cookie cannot prove issuer and environment.
export function memoryRoutes(db: D1Database, environment: string, policy?: MemoryPolicy) {
  const app = new Hono<{ Variables: { account: Account; delivery: Delivery } }>();
  app.use(noStore);
  app.onError((error, c) => {
    if (error instanceof HTTPException && error.status === 400)
      return c.json(
        { error: "validation_failed", issues: [{ path: [], message: error.message }] },
        400,
      );
    return c.json({ error: "memories_unavailable" }, 503);
  });
  if (!policy) return app.use(async (c) => c.json({ error: "memories_unavailable" }, 503));
  const store = accounts(db);
  const reader = releaseReader(db, environment);

  app.post(
    "/memory-grants",
    async (c, next) => {
      const key = bearerKey(c.req.header("Authorization"));
      const delivery = key && (await policy.authenticate(key));
      if (!delivery || delivery.environment !== environment)
        return c.json({ error: "invalid_event_service_key" }, 401);
      if (delivery.enabled !== true) return c.json({ error: "forbidden" }, 403);
      c.set("delivery", delivery);
      return next();
    },
    jsonBody(memoryGrantRequest),
    async (c) => {
      const request = c.req.valid("json");
      const { event_id, release_id, evidence_ref } = request;
      const delivery = c.var.delivery;
      if (event_id !== delivery.eventId) return c.json({ error: "forbidden" }, 403);
      const retry = await store.retry(environment, request);
      if (retry === "operation_conflict") return c.json({ error: retry }, 409);
      const proof = await policy.evidence(environment, event_id, evidence_ref);
      // The scoped receipt already binds this exact payload and account.
      // Expired evidence permits replaying that receipt, never a new write.
      if (retry && proof === null) return c.json(retry.receipt);
      if (
        !validAccount(proof, environment) ||
        proof.eventId !== event_id ||
        proof.evidenceRef !== evidence_ref ||
        !proof.stationId ||
        !proof.clientTapId
      )
        return c.json({ error: "forbidden" }, 403);

      if (retry) {
        if (retry.issuer !== proof.issuer || retry.subject !== proof.subject)
          return c.json({ error: "operation_conflict" }, 409);
        return c.json(retry.receipt);
      }
      if ((await policy.approve(proof, request)) !== true)
        return c.json({ error: "forbidden" }, 403);
      const release = await reader.getPublishedRelease(event_id, release_id);
      if (!release) return c.json({ error: "release_unavailable" }, 409);
      const checked = memoryGrantForRelease(release).safeParse(request);
      if (!checked.success)
        return c.json({ error: "validation_failed", issues: checked.error.issues }, 400);
      const result = await store.commit(proof, request, delivery.title);
      if (typeof result === "string")
        return c.json({ error: result }, result === "forbidden" ? 403 : 409);
      return c.json(result);
    },
  );

  app.use("/me/*", async (c, next) => {
    const account = await policy.session(c.req.raw);
    if (!validAccount(account, environment)) return c.json({ error: "unauthenticated" }, 401);
    c.set("account", account);
    return next();
  });
  app.get("/me/space", async (c) => c.json(await readSpace(db, c.var.account)));
  app.put("/me/space", jsonBody(spaceEdit), async (c) => {
    const result = await saveSpace(db, c.var.account, c.req.valid("json"), policy.compatible);
    if (typeof result === "string")
      return c.json(
        { error: result },
        result === "forbidden" ? 403 : result === "not_found" ? 404 : 409,
      );
    await policy.changed?.(c.var.account);
    return c.json(result);
  });
  app.get("/me/memories", async (c) => c.json({ memories: await store.list(c.var.account) }));
  app.get("/me/memories/:event_id", pathParams(eventPath), async (c) => {
    const memory = await store.read(c.var.account, c.req.valid("param").event_id);
    return memory ? c.json(memory) : c.json({ error: "not_found" }, 404);
  });
  app.put("/me/memories/:event_id/layout", pathParams(eventPath), jsonBody(edit), async (c) => {
    const { event_id } = c.req.valid("param");
    const input = c.req.valid("json");
    const id = await store.release(c.var.account, event_id);
    if (!id) return c.json({ error: "not_found" }, 404);
    const release = await reader.getPublishedRelease(event_id, id);
    if (!release) return c.json({ error: "release_unavailable" }, 409);
    const items = policy.referencedItems(input, release);
    const catalogue = new Set(release.items.map((item) => item.item_id));
    if (!items || !items.every((item) => catalogue.has(item)))
      return c.json(
        {
          error: "validation_failed",
          issues: [{ code: "custom", path: [], message: "Invalid avatar or layout" }],
        },
        400,
      );
    const result = await store.save(c.var.account, event_id, id, input, items);
    if (typeof result === "string")
      return c.json(
        { error: result },
        result === "not_found" ? 404 : result === "forbidden" ? 403 : 409,
      );
    return c.json(result);
  });
  return app;
}
