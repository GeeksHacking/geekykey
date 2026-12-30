import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { test, expect, vi } from "vitest";
import { startEvent } from "./events.mjs";
import { memoryRoutes } from "../../apps/geekykey-service/src/memories/routes.ts";
import { accounts } from "../../apps/geekykey-service/src/memories/accounts.ts";
import { inspectPng } from "../../apps/geekykey-service/src/memories/png.ts";
import {
  publishRelease,
  stagingWriter,
  verifyPublishedRelease,
} from "../../apps/geekykey-service/src/memories/releases.ts";
import { toMemory, eventEdit } from "../../apps/geekykey-web/src/api/memory-adapter.ts";

const service = createRequire(new URL("../../apps/geekykey-service/package.json", import.meta.url));
const { unstable_splitSqlQuery, getPlatformProxy } = service("wrangler");
const env = {};
vi.mock("cloudflare:workers", () => ({ env }));

const environment = "rehearsal";
const owner = { environment, issuer: "https://portal.invalid", subject: "player" };
const events = ["garden", "workshop"];
const title = (id) => "Event " + id;
const item = (event_id, item_id) => ({ event_id, item_id, release_id: "first" });
const space = {
  theme_event_id: "garden",
  avatar: item("workshop", "hat"),
  layout: { left: item("garden", "lamp"), right: item("workshop", "lamp") },
};

async function publish(storage, eventId) {
  const bytes = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const manifest = {
    version: 1,
    viewer_version: 1,
    event_id: eventId,
    release_id: "first",
    assets: [{ asset_id: "art", bytes: bytes.length, sha256 }],
    items: ["hat", "lamp"].map((item_id) => ({ item_id, asset_id: "art" })),
  };
  const scope = { eventId, releaseId: "first" };
  await stagingWriter(storage, scope, manifest)("art", bytes);
  await publishRelease(storage, scope, manifest);
}

function simulation() {
  const proofs = new Map();
  const keys = new Map();
  const sessions = new Map([
    ["owner", owner],
    ["next", { ...owner, subject: "new-holder" }],
  ]);
  const policy = {
    async session(req) {
      return sessions.get(req.headers.get("cookie")) ?? null;
    },
    async authenticate(key) {
      const eventId = keys.get(key);
      return eventId ? { environment, eventId, title: title(eventId), enabled: true } : null;
    },
    async evidence(scope, id, ref) {
      const proof = proofs.get(ref);
      return proof?.environment === scope && proof.eventId === id ? proof : null;
    },
    async approve(proof, request) {
      return proof.clientTapId === "entry"
        ? request.grant.type === "activate" && request.grant.item_ids.join() === "hat"
        : proof.clientTapId === "award" &&
            request.grant.type === "award" &&
            request.grant.item_ids.join() === "lamp";
    },
    compatible: (_, source, id, kind) =>
      source.viewer_version === 1 && id === (kind === "avatar" ? "hat" : "lamp"),
    referencedItems: ({ avatar, layout }) => [avatar, layout.left, layout.right].filter(Boolean),
  };
  // A simulated card can change hands after a tap. Evidence captures the
  // original account before the event sees the opaque reference.
  const card = { holder: owner };
  function capture(eventId, clientTapId) {
    const evidenceRef = randomUUID();
    proofs.set(evidenceRef, {
      ...card.holder,
      eventId,
      stationId: "reader",
      clientTapId,
      evidenceRef,
    });
    return evidenceRef;
  }
  return {
    policy,
    keys,
    proofs,
    card,
    capture,
    transfer: () => {
      card.holder = sessions.get("next");
    },
  };
}

function grantRequest(row) {
  return {
    version: 1,
    event_id: row.eventId,
    release_id: row.releaseId,
    operation_id: row.operationId,
    evidence_ref: row.evidenceRef,
    grant: row.grant,
  };
}

async function reconcile(storage, rows, proofs) {
  if (rows.length !== proofs.size || rows.some((row) => !events.includes(row.eventId)))
    throw Error("Missing grant");
  const ledger = [];
  const store = accounts(storage.db);
  for (const eventId of events) {
    await verifyPublishedRelease(storage, eventId, "first");
    const exported = rows.filter((r) => r.eventId === eventId);
    const count = await storage.db
      .prepare("SELECT count(*) AS n FROM memory_receipts WHERE environment=? AND event_id=?")
      .bind(environment, eventId)
      .first("n");
    if (exported.length !== count || new Set(exported.map((r) => r.operationId)).size !== count)
      throw Error("Missing grant");
    for (const row of exported) {
      if (row.state !== "delivered" || !row.receiptId) throw Error("Unresolved delivery");
      const proof = proofs.get(row.evidenceRef);
      if (
        row.environment !== environment ||
        proof?.environment !== environment ||
        proof.eventId !== eventId ||
        proof.stationId !== row.stationId ||
        proof.clientTapId !== row.clientTapId
      )
        throw Error("Evidence mismatch");
      const request = grantRequest(row);
      const saved = await store.retry(environment, request);
      if (
        saved?.receipt?.receipt_id !== row.receiptId ||
        saved.issuer !== proof.issuer ||
        saved.subject !== proof.subject
      )
        throw Error("Receipt mismatch");
      ledger.push({
        account: { environment, issuer: proof.issuer, subject: proof.subject },
        request,
        title: title(eventId),
        receipt: saved.receipt,
      });
    }
  }
  return ledger;
}

async function api(app, path, body, cookie = "owner", status = 200) {
  const res = await app.request("/me/" + path, {
    method: body ? "PUT" : "GET",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(status);
  return res.json();
}

async function checkArchive(app, expected) {
  expect((await api(app, "memories")).memories).toEqual(
    events.map((event_id) => ({ event_id, title: title(event_id), release_id: "first" })),
  );
  expect(await api(app, "space")).toEqual({ revision: 1, space });
  for (const id of events) {
    expect(toMemory(await api(app, "memories/" + id))).toEqual(expected.get(id));
    await api(app, "memories/" + id, undefined, "next", 404);
  }
  expect(await api(app, "memories", undefined, "next")).toEqual({ memories: [] });
  expect(await api(app, "space", undefined, "next")).toEqual({ revision: 0, space: null });
  await api(app, "memories", undefined, "", 401);
}

test("two events retire only after reconciliation and reopen from GeekyKey alone", async ({
  onTestFinished,
}) => {
  const cleanup = new Set();
  const mf = await getPlatformProxy({
    configPath: new URL("./wrangler.json", import.meta.url).pathname,
    persist: false,
  });
  onTestFinished(async () => {
    try {
      await Promise.all([...cleanup].map((stop) => stop()));
    } finally {
      await mf.dispose();
    }
  });
  const dir = new URL("../../apps/geekykey-service/migrations/memories/", import.meta.url);
  const migrations = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => unstable_splitSqlQuery(readFileSync(new URL(name, dir), "utf8")));
  async function database(name) {
    const db = mf.env[name];
    for (const migration of migrations) await db.batch(migration.map((sql) => db.prepare(sql)));
    return db;
  }
  const db = await database("source");
  const archive = mf.env.archive;
  const storage = {
    db,
    environment,
    archive,
    staging: mf.env.staging,
    inspect: inspectPng,
    maxAssetBytes: 1024,
  };
  const { policy, keys, proofs, card, capture, transfer } = simulation();
  const worker = memoryRoutes(db, environment, policy);
  const rows = [],
    expected = new Map();
  for (const eventId of events) {
    await publish(storage, eventId);
    const key = randomUUID();
    keys.set(key, eventId);
    const event = await startEvent({ environment, eventId }, key, cleanup);
    expect((await event.tap("entry", randomUUID(), card.holder.subject, "wrong")).status).toBe(401);
    for (const clientTapId of ["entry", "award"]) {
      const evidenceRef = capture(eventId, clientTapId);
      const accepted = await event.tap(clientTapId, evidenceRef, card.holder.subject);
      expect(await accepted.json()).toEqual({
        results: [{ client_tap_id: clientTapId, status: "accepted" }],
      });
    }
    const pending = await event.rows();
    expect(pending).toHaveLength(2);
    const entry = grantRequest(pending.find((row) => row.clientTapId === "entry"));
    const send = (credential, request) =>
      worker.request("/memory-grants", {
        method: "POST",
        headers: { authorization: "Bearer " + credential, "content-type": "application/json" },
        body: JSON.stringify(request),
      });
    expect((await send("wrong", entry)).status).toBe(401);
    expect((await send(key, { ...entry, evidence_ref: randomUUID() })).status).toBe(403);
    if (eventId === "workshop") {
      expect((await send([...keys.keys()][0], entry)).status).toBe(403);
      transfer();
      const duplicate = await event.tap("award", randomUUID(), card.holder.subject);
      expect(await duplicate.json()).toEqual({
        results: [{ client_tap_id: "award", status: "duplicate" }],
      });
      expect(await event.rows()).toEqual(expect.arrayContaining(pending));
    }
    await event.drain(worker);
    rows.push(...(await event.rows()));
    const record = toMemory(await api(worker, "memories/" + eventId));
    expect(record.items).toEqual([item(eventId, "hat"), item(eventId, "lamp")]);
    const edit = { ...record, avatar: record.items[0], layout: { left: null, right: null } };
    edit.layout[eventId === "garden" ? "left" : "right"] = record.items[1];
    expect(await api(worker, "memories/" + eventId + "/layout", eventEdit(edit))).toEqual({
      revision: 1,
    });
    expected.set(eventId, { ...edit, revision: 1 });
  }
  expect(await api(worker, "space", { revision: 0, space })).toEqual({ revision: 1 });
  await checkArchive(worker, expected);
  const check = (data) => reconcile(storage, data, proofs);
  await expect(check(rows.slice(1))).rejects.toThrow("Missing grant");
  const checkFirstRow = (changes) => check([{ ...rows[0], ...changes }, ...rows.slice(1)]);
  for (const state of ["pending", "inactive", "held", "unverified"])
    await expect(checkFirstRow({ state })).rejects.toThrow("Unresolved delivery");
  await expect(checkFirstRow({ receiptId: randomUUID() })).rejects.toThrow("Receipt mismatch");
  await expect(checkFirstRow({ operationId: randomUUID() })).rejects.toThrow("Receipt mismatch");
  await expect(checkFirstRow({ stationId: "other" })).rejects.toThrow("Evidence mismatch");
  const otherProofs = new Map(proofs);
  const ref = rows[0].evidenceRef;
  otherProofs.set(ref, { ...proofs.get(ref), environment: "other" });
  await expect(reconcile(storage, rows, otherProofs)).rejects.toThrow("Evidence mismatch");
  const art = (await archive.list({ prefix: environment + "/garden/" })).objects.find((o) =>
    o.key.endsWith("/art"),
  );
  const bytes = await (await archive.get(art.key)).arrayBuffer();
  await archive.delete(art.key);
  await expect(check(rows)).rejects.toThrow("Missing release object");
  await archive.put(art.key, bytes, { httpMetadata: { contentType: "image/png" } });
  const ledger = await check(rows);
  Object.assign(env, {
    TEST_MEMORIES_DB: db,
    TEST_RELEASE_ARCHIVE: archive,
    TEST_PRIVATE_BACKUPS: mf.env.backups,
  });
  // Recovery captures its bindings at import time. Give each replay an empty D1.
  const recover = async (name, deletions, copy) => {
    env.TEST_RESTORE_DB = await database(name);
    vi.resetModules();
    const { restore } = await import("../../apps/geekykey-service/test-support/memory-recovery.ts");
    const { store } = await restore(environment, copy, deletions, ledger);
    return {
      store,
      app: memoryRoutes(env.TEST_RESTORE_DB, environment, { session: policy.session }),
    };
  };
  const { backup } = await import("../../apps/geekykey-service/test-support/memory-recovery.ts");
  const copy = await backup(environment);
  await Promise.all([...cleanup].map((stop) => stop()));
  keys.clear();
  proofs.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw Error("Offline");
    }),
  );
  onTestFinished(() => vi.unstubAllGlobals());
  await checkArchive(memoryRoutes(db, environment, { session: policy.session }), expected);
  for (const id of events) await verifyPublishedRelease({ db, archive, environment }, id, "first");
  await checkArchive((await recover("restored", [], copy)).app, expected);
  const deleted = await recover("deleted", [{ ...owner, event_id: "workshop" }], copy);
  expect(await api(deleted.app, "space")).toEqual({ revision: 2, space: null });
  expect(toMemory(await api(deleted.app, "memories/garden"))).toEqual(expected.get("garden"));
  await api(deleted.app, "memories/workshop", undefined, "owner", 404);
  const erased = await recover("erased", [{ ...owner, event_id: null }], copy);
  expect(await api(erased.app, "memories")).toEqual({ memories: [] });
  expect(await api(erased.app, "space")).toEqual({ revision: 0, space: null });
  const late = ledger.find(
    (d) => d.request.event_id === "workshop" && d.request.grant.type === "activate",
  );
  for (const { store } of [deleted, erased])
    await expect(store.commit(owner, late.request, late.title)).rejects.toThrow(
      "Deleted collection",
    );
  expect(fetch).not.toHaveBeenCalled();
});
