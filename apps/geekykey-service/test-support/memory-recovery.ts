import { spaceEdit } from "../src/memories/space.ts";
// Local rehearsal only. Neither database nor the private bucket is caller selectable.
import { z } from "zod";
import { env } from "cloudflare:workers";
import {
  memoryGrantForRelease,
  memoryGrantReceiptMatching,
  sameMemoryGrant,
  type MemoryGrantRequest,
  type MemoryGrantReceipt,
} from "@geekshacking/handoff";
import { accounts, type Account } from "../src/memories/accounts.ts";
import { releaseReader, verifyPublishedRelease } from "../src/memories/releases.ts";

const {
  TEST_MEMORIES_DB: source,
  TEST_RESTORE_DB: target,
  TEST_PRIVATE_BACKUPS: backups,
  TEST_RELEASE_ARCHIVE: archive,
} = env as typeof env & {
  TEST_MEMORIES_DB: D1Database;
  TEST_RESTORE_DB: D1Database;
  TEST_PRIVATE_BACKUPS: R2Bucket;
  TEST_RELEASE_ARCHIVE: R2Bucket;
};

type Owner = Pick<Account, "issuer" | "subject">;
type CollectionKey = Owner & { event_id: string };
type Deletion = Account & { event_id: string | null };
export interface Delivery {
  account: Account;
  request: MemoryGrantRequest;
  title: string;
  receipt: MemoryGrantReceipt | null;
}

async function snapshot(db: D1Database, environment: string) {
  const query = (sql: string) => db.prepare(sql).bind(environment);
  const [releases, collections, items, receipts, spaces] = await db.batch([
    query("SELECT event_id, release_id, manifest_json FROM memory_releases WHERE environment=?"),
    query(
      "SELECT issuer, subject, event_id, title, release_id, avatar, layout, revision FROM memory_collections WHERE environment=?",
    ),
    query(
      "SELECT issuer, subject, event_id, item_id FROM memory_items WHERE environment=? ORDER BY issuer, subject, event_id, item_id",
    ),
    query(
      "SELECT issuer, subject, event_id, operation_id, evidence_ref, receipt_id, request, activation_title FROM memory_receipts WHERE environment=? ORDER BY rowid",
    ),
    query("SELECT issuer, subject, revision, space FROM memory_spaces WHERE environment=?"),
  ]);
  return {
    spaces: spaces.results as (Owner & { revision: number; space: string })[],
    version: 1,
    environment,
    releases: releases.results as { event_id: string; release_id: string; manifest_json: string }[],
    collections: collections.results as (CollectionKey & {
      title: string;
      release_id: string;
      avatar: string;
      layout: string;
      revision: number;
    })[],
    items: items.results as (CollectionKey & { item_id: string })[],
    receipts: receipts.results as (CollectionKey & {
      operation_id: string;
      evidence_ref: string;
      receipt_id: string;
      request: string;
      activation_title: string | null;
    })[],
  };
}

async function digest(bytes: ArrayBuffer | Uint8Array) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function backup(environment: string) {
  const bytes = new TextEncoder().encode(JSON.stringify(await snapshot(source, environment)));
  const key = crypto.randomUUID();
  await backups.put(key, bytes);
  return { key, checksum: await digest(bytes) };
}

function sameOwner(a: Owner, b: Owner) {
  return a.issuer === b.issuer && a.subject === b.subject;
}

const id = z.string().min(1);
const savedSpace = spaceEdit.shape.space.nullable();

export async function restore(
  environment: string,
  copy: Awaited<ReturnType<typeof backup>>,
  deletions: Deletion[],
  deliveries: Delivery[],
) {
  const object = await backups.get(copy.key);
  if (!object) throw new Error("Missing backup");
  const bytes = await object.arrayBuffer();
  if ((await digest(bytes)) !== copy.checksum) throw new Error("Backup checksum mismatch");
  const data: Awaited<ReturnType<typeof snapshot>> = JSON.parse(new TextDecoder().decode(bytes));
  if (data.version !== 1 || data.environment !== environment) throw new Error("Wrong backup scope");
  if (
    deletions.some((d) => d.environment !== environment) ||
    deliveries.some((d) => d.account.environment !== environment)
  )
    throw new Error("Wrong ledger scope");
  z.array(
    z.strictObject({ environment: id, issuer: id, subject: id, event_id: id.nullable() }),
  ).parse(deletions);
  const keep = (row: CollectionKey) =>
    !deletions.some(
      (d) => sameOwner(row, d) && (d.event_id === null || d.event_id === row.event_id),
    );
  const collections = data.collections.filter(keep);
  const receipts = data.receipts.filter(keep);
  const retained = (d: Delivery) => keep({ ...d.account, event_id: d.request.event_id });
  const active = deliveries.filter(retained);
  // Reserve operation and evidence keys without copying the deleted request or owner.
  const retired = [
    ...data.receipts.filter((row) => !keep(row)),
    ...deliveries.filter((d) => !retained(d)).map((d) => d.request),
  ];
  const reader = releaseReader(target, environment);
  async function validate(request: MemoryGrantRequest) {
    const release = await reader.getPublishedRelease(request.event_id, request.release_id);
    if (!release) throw new Error("Missing catalogue entry");
    memoryGrantForRelease(release).parse(request);
  }

  // A failed rehearsal leaves the target quarantined. Never merge into an old restore.
  const occupied = await target
    .prepare(`SELECT 1 FROM memory_releases UNION ALL SELECT 1 FROM memory_collections
    UNION ALL SELECT 1 FROM memory_items UNION ALL SELECT 1 FROM memory_receipts UNION ALL SELECT 1 FROM memory_spaces LIMIT 1`)
    .first();
  if (occupied) throw new Error("Restore requires empty D1");
  await target.batch([
    target.prepare(
      "CREATE TABLE recovery_deletions (environment TEXT, issuer TEXT, subject TEXT, event_id TEXT)",
    ),
    ...deletions.map((d) =>
      target
        .prepare("INSERT INTO recovery_deletions VALUES (?,?,?,?)")
        .bind(environment, d.issuer, d.subject, d.event_id),
    ),
    target.prepare(
      "CREATE TABLE retired_grants (event_id TEXT, operation_id TEXT, evidence_ref TEXT)",
    ),
    ...retired.map((r) =>
      target
        .prepare("INSERT INTO retired_grants VALUES (?,?,?)")
        .bind(r.event_id, r.operation_id, r.evidence_ref),
    ),
    target.prepare(`CREATE TRIGGER block_deleted BEFORE INSERT ON memory_receipts
      WHEN EXISTS (SELECT 1 FROM recovery_deletions d WHERE d.environment=NEW.environment
        AND d.issuer=NEW.issuer AND d.subject=NEW.subject AND (d.event_id IS NULL OR d.event_id=NEW.event_id))
      OR EXISTS (SELECT 1 FROM retired_grants r WHERE r.evidence_ref=NEW.evidence_ref
        OR (r.event_id=NEW.event_id AND r.operation_id=NEW.operation_id))
      BEGIN SELECT RAISE(ABORT, 'Deleted collection'); END`),
    ...data.releases.map((r) =>
      target
        .prepare("INSERT INTO memory_releases VALUES (?,?,?,?)")
        .bind(environment, r.event_id, r.release_id, r.manifest_json),
    ),
  ]);
  for (const r of data.releases)
    await verifyPublishedRelease({ db: target, environment, archive }, r.event_id, r.release_id);

  const acknowledged = active.filter((d) => d.receipt !== null);
  const missing = new Set(acknowledged);
  const seen = new Set<string>();
  for (const row of receipts) {
    const request: MemoryGrantRequest = JSON.parse(row.request);
    await validate(request);
    const matches = (d: Delivery) =>
      d.request.event_id === row.event_id && d.request.operation_id === row.operation_id;
    // The event may still be waiting for a response that D1 already committed.
    const delivery = acknowledged.find(matches) ?? active.find(matches);
    if (
      !delivery ||
      !sameOwner(row, delivery.account) ||
      !sameMemoryGrant(request, delivery.request) ||
      request.evidence_ref !== row.evidence_ref ||
      row.activation_title !== (request.grant.type === "activate" ? delivery.title : null) ||
      (delivery.receipt &&
        memoryGrantReceiptMatching(request).parse(delivery.receipt).receipt_id !==
          row.receipt_id) ||
      seen.has(row.receipt_id)
    )
      throw new Error("Receipt mismatch");
    memoryGrantReceiptMatching(request).parse({
      version: 1,
      event_id: row.event_id,
      release_id: request.release_id,
      operation_id: row.operation_id,
      receipt_id: row.receipt_id,
    });
    missing.delete(delivery);
    seen.add(row.receipt_id);
    const collection = collections.find((c) => sameOwner(c, row) && c.event_id === row.event_id);
    if (!collection || collection.release_id !== request.release_id)
      throw new Error("Collection mismatch");
  }
  if (missing.size) throw new Error("Receipt count mismatch");
  // The normal grant trigger reconstructs inventory. Compare it to the independent snapshot.
  if (receipts.length)
    await target.batch(
      receipts.map((r) =>
        target
          .prepare("INSERT INTO memory_receipts VALUES (?,?,?,?,?,?,?,?,?)")
          .bind(
            environment,
            r.event_id,
            r.operation_id,
            r.evidence_ref,
            r.issuer,
            r.subject,
            r.receipt_id,
            r.request,
            r.activation_title,
          ),
      ),
    );
  const rebuilt = await snapshot(target, environment);
  if (
    rebuilt.collections.length !== collections.length ||
    JSON.stringify(rebuilt.items) !== JSON.stringify(data.items.filter(keep))
  )
    throw new Error("Inventory mismatch");
  for (const c of collections) {
    JSON.parse(c.avatar);
    JSON.parse(c.layout);
    const result = await target
      .prepare(`UPDATE memory_collections SET avatar=?, layout=?, revision=?
      WHERE environment=? AND issuer=? AND subject=? AND event_id=? AND title=? AND release_id=?`)
      .bind(
        c.avatar,
        c.layout,
        c.revision,
        environment,
        c.issuer,
        c.subject,
        c.event_id,
        c.title,
        c.release_id,
      )
      .run();
    if (result.meta.changes !== 1) throw new Error("Collection mismatch");
  }
  for (const row of data.spaces) {
    if (deletions.some((d) => sameOwner(d, row) && d.event_id === null)) continue;
    const space = savedSpace.parse(JSON.parse(row.space));
    let clear = false;
    if (space) {
      const slots = [space.avatar, space.layout.left, space.layout.right].filter((s) => s !== null);
      const events = [space.theme_event_id, ...slots.map((s) => s.event_id)];
      clear = events.some((event_id) => !keep({ ...row, event_id }));
      if (!clear) {
        const owned = rebuilt.collections.filter((c) => sameOwner(c, row));
        if (
          !owned.some((c) => c.event_id === space.theme_event_id) ||
          slots.some(
            (s) =>
              !owned.some((c) => c.event_id === s.event_id && c.release_id === s.release_id) ||
              !rebuilt.items.some(
                (i) => sameOwner(i, row) && i.event_id === s.event_id && i.item_id === s.item_id,
              ),
          )
        )
          throw new Error("Unowned space reference");
      }
    }
    await target
      .prepare("INSERT INTO memory_spaces VALUES (?,?,?,?,?)")
      .bind(
        environment,
        row.issuer,
        row.subject,
        row.revision + Number(clear),
        clear ? "null" : row.space,
      )
      .run();
  }
  const store = accounts(target);
  const replayed: MemoryGrantReceipt[] = [];
  const pending = active.filter((d) => !d.receipt);
  const ordered = [
    ...pending.filter((d) => d.request.grant.type === "activate"),
    ...pending.filter((d) => d.request.grant.type !== "activate"),
  ];
  for (const { account, request, title } of ordered) {
    await validate(request);
    const result = await store.commit(account, request, title);
    if (typeof result === "string") throw new Error("Replay failed: " + result);
    replayed.push(memoryGrantReceiptMatching(request).parse(result));
  }
  return { store, replayed };
}
