import assert from "node:assert/strict";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ReleaseManifest } from "@geekshacking/handoff";
import { beforeAll, test } from "vitest";
import { inspectPng } from "./png.ts";
import {
  publishRelease,
  releaseReader,
  stagingWriter,
  verifyPublishedRelease,
} from "./releases.ts";

const {
  TEST_MEMORIES_DB: db,
  TEST_RELEASE_STAGING: staging,
  TEST_RELEASE_ARCHIVE: archive,
  TEST_MEMORY_MIGRATIONS: migrations,
} = env as typeof env & {
  TEST_MEMORIES_DB: D1Database;
  TEST_RELEASE_STAGING: R2Bucket;
  TEST_RELEASE_ARCHIVE: R2Bucket;
  TEST_MEMORY_MIGRATIONS: D1Migration[];
};

beforeAll(async () => {
  await applyD1Migrations(db, migrations);
});

function png(base64: string) {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}
const black = png(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
);
const white = png(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==",
);

async function fixture(eventId: string, bytes: Uint8Array = black, environment = "test") {
  const config = { environment, db, staging, archive, maxAssetBytes: 1024, inspect: inspectPng };
  const scope = { eventId, releaseId: "first" };
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(hash, (x) => x.toString(16).padStart(2, "0")).join("");
  const manifest: ReleaseManifest = {
    version: 1,
    viewer_version: 1,
    event_id: eventId,
    release_id: scope.releaseId,
    assets: [{ asset_id: "art", bytes: bytes.length, sha256 }],
    items: [{ item_id: "hat", asset_id: "art" }],
  };
  const reader = releaseReader(db, environment);
  return {
    config,
    scope,
    manifest,
    prefix: [environment, eventId, scope.releaseId, ""].join("/"),
    upload: () => stagingWriter(config, scope, manifest)("art", bytes),
    publish: () => publishRelease(config, scope, manifest),
    read: () => reader.getPublishedRelease(eventId, scope.releaseId),
    verify: () => verifyPublishedRelease({ db, archive, environment }, eventId, scope.releaseId),
  };
}

test("scope, references, limits and bytes are checked before accepting uploads", async () => {
  const { config, scope, manifest, read } = await fixture("scope");
  for (const invalid of [
    { ...manifest, event_id: "other" },
    { ...manifest, release_id: "other" },
    { ...manifest, items: [{ item_id: "hat", asset_id: "absent" }] },
    { ...manifest, assets: [...manifest.assets, ...manifest.assets] },
    { ...manifest, viewer_version: 2 },
  ]) {
    assert.throws(() => stagingWriter(config, scope, invalid));
    await assert.rejects(publishRelease(config, scope, invalid));
  }
  assert.throws(() => stagingWriter({ ...config, maxAssetBytes: 1 }, scope, manifest), /limit/);
  const write = stagingWriter(config, scope, manifest);
  await assert.rejects(write("../art", black), /Unknown/);
  await assert.rejects(write("art", black.slice(1)), /size/);
  await assert.rejects(write("art", white), /digest/);
  for (const bytes of [
    new TextEncoder().encode("<svg/>"),
    black.slice(0, 8),
    black.with(-1, 0),
    new Uint8Array([...black, 0]),
  ]) {
    await assert.rejects((await fixture("scope", bytes)).upload(), /file type/);
  }
  assert.equal(await read(), null);
});

test("partial promotion stays hidden and resumes without rewriting verified objects", async () => {
  const f = await fixture("partial");
  f.manifest.assets.push({ ...f.manifest.assets[0], asset_id: "second" });
  await f.upload();
  await assert.rejects(f.publish(), /Missing/);
  assert.equal(await f.read(), null);
  const [first] = (await archive.list({ prefix: f.prefix })).objects;
  await stagingWriter(f.config, f.scope, f.manifest)("second", black);
  await f.publish();
  assert.equal((await archive.head(first.key))?.version, first.version);
  assert.deepEqual(await f.read(), f.manifest);
});

test("promotion rechecks staging and never overwrites a conflicting archive object", async () => {
  const f = await fixture("corrupt");
  await f.upload();
  const [{ key }] = (await staging.list({ prefix: "staging/" + f.prefix })).objects;
  await staging.put(key, white);
  await assert.rejects(f.upload(), /digest/);
  await assert.rejects(f.publish(), /digest/);
  await staging.put(key, white.slice(1));
  await assert.rejects(f.publish(), /size/);
  await staging.put(key, black);
  const archiveKey = key.slice("staging/".length);
  await archive.put(archiveKey, white);
  await assert.rejects(f.publish(), /digest/);
  assert.equal(await f.read(), null);
  assert.deepEqual(new Uint8Array(await (await archive.get(archiveKey))!.arrayBuffer()), white);
});

test("a staging bypass cannot publish disguised artwork with a matching digest", async () => {
  const f = await fixture("disguised", new Uint8Array(32));
  const write = stagingWriter({ ...f.config, inspect: () => "image/png" }, f.scope, f.manifest);
  await write("art", new Uint8Array(32));
  await assert.rejects(f.publish(), /file type/);
  assert.equal(await f.read(), null);
});

test("competing snapshots elect one complete release and allow identical retries", async () => {
  const a = await fixture("race");
  const b = await fixture("race", white);
  await Promise.all([a.upload(), b.upload()]);
  const results = await Promise.allSettled([a.publish(), b.publish()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const [winner, loser] = results[0].status === "fulfilled" ? [a, b] : [b, a];
  assert.deepEqual(await winner.read(), winner.manifest);
  await winner.verify();
  await winner.publish();
  await assert.rejects(loser.publish(), /already published/);
});

test("events and environments survive staging teardown independently", async () => {
  const a = await fixture("one");
  const b = await fixture("two", white);
  const c = await fixture("one", white, "separate");
  await a.upload();
  await Promise.all([a.publish(), a.publish()]);
  for (const other of [b, c]) {
    assert.equal(await other.read(), null);
    await assert.rejects(other.publish(), /Missing/);
    await other.upload();
    await other.publish();
  }
  for (const f of [a, b, c]) {
    await staging.delete(
      (await staging.list({ prefix: "staging/" + f.prefix })).objects.map((o) => o.key),
    );
    await f.verify();
    assert.deepEqual(await f.read(), f.manifest);
  }
  const objects = (await archive.list({ prefix: a.prefix })).objects;
  await archive.delete(objects.find((o) => o.key.endsWith("/manifest.json"))!.key);
  await assert.rejects(a.verify(), /Missing/);
  await b.verify();
  await c.verify();
});

test("a conflicting archive manifest blocks the catalogue insert", async () => {
  const f = await fixture("manifest");
  await f.upload();
  const [{ key }] = (await staging.list({ prefix: "staging/" + f.prefix })).objects;
  const manifestKey = key.slice("staging/".length, key.lastIndexOf("/") + 1) + "manifest.json";
  await archive.put(manifestKey, "{}");
  await assert.rejects(f.publish(), /size/);
  assert.equal(await f.read(), null);
  assert.equal(await (await archive.get(manifestKey))?.text(), "{}");
});

test("archive verification uses the exact manifest bytes published by an earlier writer", async () => {
  const f = await fixture("legacy");
  const json = JSON.stringify(Object.fromEntries(Object.entries(f.manifest).reverse()));
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json)),
  );
  const prefix = f.prefix + Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
  await archive.put(prefix + "/manifest.json", json);
  await archive.put(prefix + "/art", black);
  await db
    .prepare("INSERT INTO memory_releases VALUES (?, ?, ?, ?)")
    .bind("test", "legacy", "first", json)
    .run();
  await f.verify();
  await f.publish();
});
