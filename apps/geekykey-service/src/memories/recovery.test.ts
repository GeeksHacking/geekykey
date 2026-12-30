import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, afterEach, expect, test } from "vitest";
import { backup, restore, type Delivery } from "../../test-support/memory-recovery.ts";
import { accounts, type Account } from "./accounts.ts";
import { inspectPng } from "./png.ts";
import { publishRelease, stagingWriter } from "./releases.ts";

const {
  TEST_MEMORIES_DB: db,
  TEST_RESTORE_DB: target,
  TEST_RELEASE_ARCHIVE: archive,
  TEST_RELEASE_STAGING: staging,
  TEST_MEMORY_MIGRATIONS: migrations,
  TEST_PRIVATE_BACKUPS: backups,
} = env as typeof env & {
  TEST_MEMORIES_DB: D1Database;
  TEST_RESTORE_DB: D1Database;
  TEST_RELEASE_ARCHIVE: R2Bucket;
  TEST_RELEASE_STAGING: R2Bucket;
  TEST_MEMORY_MIGRATIONS: D1Migration[];
  TEST_PRIVATE_BACKUPS: R2Bucket;
};
beforeAll(async () => {
  await applyD1Migrations(db, migrations);
  await applyD1Migrations(target, migrations);
});
afterEach(async () => {
  await target.batch(
    [
      "DROP TRIGGER IF EXISTS block_deleted",
      "DROP TABLE IF EXISTS recovery_deletions",
      "DROP TABLE IF EXISTS retired_grants",
      "DELETE FROM memory_spaces",
      "DELETE FROM memory_items",
      "DELETE FROM memory_collections",
      "DELETE FROM memory_receipts",
      "DELETE FROM memory_releases",
    ].map((sql) => target.prepare(sql)),
  );
});

function pending(
  account: Account,
  event_id: string,
  type: "activate" | "award" = "activate",
): Delivery {
  const item_ids = type === "activate" ? ["hat"] : ["arm"];
  return {
    account,
    title: event_id,
    receipt: null,
    request: {
      version: 1,
      event_id,
      release_id: "first",
      operation_id: crypto.randomUUID(),
      evidence_ref: crypto.randomUUID(),
      grant: { type, item_ids },
    },
  };
}
async function fixture() {
  const environment = crypto.randomUUID();
  const owner = { environment, issuer: "https://portal.test", subject: "owner" };
  const source = accounts(db);
  const deliveries: Delivery[] = [];
  const bytes = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
    ),
    (c) => c.charCodeAt(0),
  );
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const config = { db, environment, archive, staging, inspect: inspectPng, maxAssetBytes: 1024 };
  async function activate(account: Account, eventId: string) {
    const d = pending(account, eventId);
    const receipt = await source.commit(account, d.request, d.title);
    if (typeof receipt === "string") throw new Error(receipt);
    deliveries.push({ ...d, receipt });
  }
  for (const eventId of ["one", "two"]) {
    const scope = { eventId, releaseId: "first" };
    const manifest = {
      version: 1,
      viewer_version: 1,
      event_id: eventId,
      release_id: "first",
      assets: [{ asset_id: "art", bytes: bytes.length, sha256 }],
      items: ["hat", "arm"].map((item_id) => ({ item_id, asset_id: "art" })),
    };
    await stagingWriter(config, scope, manifest)("art", bytes);
    await publishRelease(config, scope, manifest);
    await activate(owner, eventId);
  }
  return { owner, source, environment, deliveries, activate };
}

test("restore two events offline, preserve edits and receipts and replay an award once", async () => {
  const { environment, owner, source, deliveries } = await fixture();
  await source.save(owner, "one", "first", { revision: 0, avatar: "hat", layout: ["hat"] }, [
    "hat",
  ]);
  const copy = await backup(environment);
  expect(await archive.get(copy.key)).toBeNull();
  const award = pending(owner, "one", "award");
  const { store, replayed } = await restore(environment, copy, [], [...deliveries, award, award]);
  expect(replayed).toHaveLength(2);
  expect(replayed[0]).toEqual(replayed[1]);
  expect(await store.retry(environment, deliveries[0].request)).toMatchObject({
    receipt: deliveries[0].receipt,
  });
  expect(await store.read(owner, "one")).toMatchObject({
    items: ["arm", "hat"],
    revision: 1,
    avatar: "hat",
    layout: ["hat"],
  });
  expect(await store.read(owner, "two")).toMatchObject({ items: ["hat"], revision: 0 });
  expect(await store.list({ ...owner, subject: "replacement-holder" })).toEqual([]);
  expect(await source.read(owner, "one")).toMatchObject({ items: ["hat"] });
  await expect(restore(environment, copy, [], deliveries)).rejects.toThrow("empty D1");
});

test("independent post-backup collection and account deletions survive replay and late delivery", async () => {
  const { environment, owner, source, deliveries, activate } = await fixture();
  const removed = { ...owner, subject: "removed" };
  const otherIssuer = { ...removed, issuer: "https://other.test" };
  await activate(removed, "one");
  await activate(removed, "two");
  await activate(otherIssuer, "one");
  const copy = await backup(environment);
  const deleted = [
    { ...owner, event_id: "one" },
    { ...removed, event_id: null },
  ];
  const { store, replayed } = await restore(environment, copy, deleted, [
    ...deliveries,
    pending(owner, "one"),
    pending(removed, "two"),
  ]);
  expect(replayed).toEqual([]);
  expect(await store.list(owner)).toEqual([{ event_id: "two", title: "two", release_id: "first" }]);
  expect(await store.list(removed)).toEqual([]);
  expect(await store.list(otherIssuer)).toHaveLength(1);
  for (const d of [deliveries[0], deliveries[2], deliveries[3], pending(removed, "one")]) {
    expect(await store.retry(environment, d.request)).toBeNull();
    await expect(store.commit(d.account, d.request, d.title)).rejects.toThrow("Deleted collection");
    expect(await store.read(d.account, d.request.event_id)).toBeNull();
  }
  const replacement = { ...owner, subject: "replacement" };
  const old = deliveries[0].request;
  for (const request of [
    { ...old, evidence_ref: crypto.randomUUID() },
    { ...old, operation_id: crypto.randomUUID() },
  ]) {
    await expect(store.commit(replacement, request, "one")).rejects.toThrow("Deleted collection");
  }
  expect(await store.list(replacement)).toEqual([]);
  expect(await source.list(removed)).toHaveLength(2);
});

test("reject a wrong environment and damaged private backup", async () => {
  const { environment, deliveries } = await fixture();
  const copy = await backup(environment);
  await expect(restore("other", copy, [], deliveries)).rejects.toThrow("scope");
  await backups.put(copy.key, "{}");
  await expect(restore(environment, copy, [], deliveries)).rejects.toThrow("checksum");
});

test("reject a changed archived asset", async () => {
  const { environment, deliveries } = await fixture();
  const copy = await backup(environment);
  const asset = (await archive.list({ prefix: environment + "/one/" })).objects.find((o) =>
    o.key.endsWith("/art"),
  )!;
  await archive.put(asset.key, new Uint8Array(asset.size));
  await expect(restore(environment, copy, [], deliveries)).rejects.toThrow("digest");
});
test("stop on conflicting receipt evidence", async () => {
  const { environment, deliveries } = await fixture();
  const copy = await backup(environment);
  deliveries[0].receipt!.receipt_id = crypto.randomUUID();
  await expect(restore(environment, copy, [], deliveries)).rejects.toThrow("Receipt mismatch");
});
test("stop on a missing receipt", async () => {
  const { environment, deliveries } = await fixture();
  await db.prepare("DELETE FROM memory_receipts WHERE environment=?").bind(environment).run();
  await expect(restore(environment, await backup(environment), [], deliveries)).rejects.toThrow(
    "Receipt count",
  );
});
test("reject conflicting replay under an existing operation", async () => {
  const { environment, deliveries } = await fixture();
  const original = deliveries[0];
  const conflict = {
    ...original,
    receipt: null,
    request: { ...original.request, evidence_ref: crypto.randomUUID() },
  };
  await expect(
    restore(environment, await backup(environment), [], [...deliveries, conflict]),
  ).rejects.toThrow("operation_conflict");
});

test("a pending delivery with a lost acknowledgement recovers the original receipt", async () => {
  const { environment, deliveries } = await fixture();
  const expected = deliveries[0].receipt;
  deliveries[0].receipt = null;
  const { replayed } = await restore(environment, await backup(environment), [], deliveries);
  expect(replayed).toEqual([expected]);
});

test("restore mixed spaces, invalidate a deleted slot once and purge a deleted account", async () => {
  const { environment, owner, activate, deliveries } = await fixture();
  const retained = { ...owner, subject: "retained" };
  const erased = { ...owner, subject: "erased" };
  const space = JSON.stringify({
    theme_event_id: "two",
    avatar: null,
    layout: { left: { event_id: "one", release_id: "first", item_id: "hat" }, right: null },
  });
  for (const account of [owner, retained, erased]) {
    if (account !== owner) for (const event of ["one", "two"]) await activate(account, event);
    await db
      .prepare("INSERT INTO memory_spaces VALUES (?,?,?,?,?)")
      .bind(environment, account.issuer, account.subject, 3, space)
      .run();
  }
  await restore(
    environment,
    await backup(environment),
    [
      { ...owner, event_id: "one" },
      { ...erased, event_id: null },
    ],
    deliveries,
  );
  const { results } = await target
    .prepare("SELECT subject, revision, space FROM memory_spaces ORDER BY subject")
    .all();
  expect(results).toEqual([
    { subject: "owner", revision: 4, space: "null" },
    { subject: "retained", revision: 3, space },
  ]);
});

test("reject a mismatched inventory even when the receipt matches", async () => {
  const { environment, deliveries } = await fixture();
  await db.prepare("DELETE FROM memory_items WHERE environment=?").bind(environment).run();
  await expect(restore(environment, await backup(environment), [], deliveries)).rejects.toThrow(
    "Inventory mismatch",
  );
});

test("replay a pending activation before an award delivered first", async () => {
  const { environment, owner, deliveries } = await fixture();
  const late = { ...owner, subject: "late" };
  const { store } = await restore(
    environment,
    await backup(environment),
    [],
    [...deliveries, pending(late, "one", "award"), pending(late, "one")],
  );
  expect(await store.read(late, "one")).toMatchObject({ items: ["arm", "hat"] });
});
