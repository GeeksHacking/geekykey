import { inspectPng } from "./png.ts";
import { stagingWriter, publishRelease, verifyPublishedRelease } from "./releases.ts";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import {
  memoryGrantReceiptMatching,
  type MemoryGrantRequest,
  type ReleaseManifest,
} from "@geekshacking/handoff";
import { beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { memoryRoutes, type MemoryPolicy } from "./routes.ts";

const { TEST_MEMORIES_DB: db, TEST_MEMORY_MIGRATIONS: migrations } = env as typeof env & {
  TEST_MEMORIES_DB: D1Database;
  TEST_MEMORY_MIGRATIONS: D1Migration[];
};
beforeAll(async () => {
  expect(migrations.map((m) => m.name)).toEqual([
    "0001_release_catalogue.sql",
    "0002_accounts.sql",
    "0003_spaces.sql",
    "0004_room_settings.sql",
  ]);
  await applyD1Migrations(db, migrations);
});

const alice = { issuer: "https://portal.test", subject: "alice" };
const bob = { ...alice, subject: "bob" };
const catalogue = ["arm", "wheel", "hat", "fault"];
function example(event_id: string, release_id: string): ReleaseManifest {
  return {
    version: 1,
    viewer_version: 1,
    event_id,
    release_id,
    assets: [{ asset_id: "model", sha256: "a".repeat(64), bytes: 10 }],
    items: catalogue.map((item_id) => ({ item_id, asset_id: "model" })),
  };
}
function grant(
  type: "activate" | "award" = "activate",
  item_ids: string[] = [],
  event_id = "one",
): MemoryGrantRequest {
  return {
    version: 1,
    event_id,
    release_id: "v1",
    operation_id: crypto.randomUUID(),
    evidence_ref: crypto.randomUUID(),
    grant: { type, item_ids },
  };
}

async function fixture(environment: string = crypto.randomUUID(), seed = true) {
  if (seed) {
    for (const event of ["one", "two"]) {
      for (const release of ["v1", "v2"]) {
        await db
          .prepare("INSERT INTO memory_releases VALUES (?, ?, ?, ?)")
          .bind(environment, event, release, JSON.stringify(example(event, release)))
          .run();
      }
    }
  }
  const state = {
    owner: alice,
    session: alice,
    enabled: true,
    approved: true,
    verified: true,
  };
  const policy: MemoryPolicy = {
    async authenticate(key) {
      return ["one", "two"].includes(key)
        ? { environment, eventId: key, title: "Event " + key, enabled: state.enabled }
        : null;
    },
    async session(request) {
      return request.headers.get("cookie") === "session" ? { environment, ...state.session } : null;
    },
    async evidence(environment, eventId, evidenceRef) {
      return state.verified
        ? {
            environment,
            eventId,
            evidenceRef,
            ...state.owner,
            stationId: "s",
            clientTapId: evidenceRef,
          }
        : null;
    },
    async approve() {
      return state.approved;
    },
    referencedItems(input) {
      // Synthetic viewer format, used only by these tests.
      const parsed = z
        .object({ avatar: z.string().nullable(), layout: z.array(z.string()) })
        .safeParse(input);
      if (!parsed.success) return null;
      const { avatar, layout } = parsed.data;
      return avatar === null ? layout : [avatar, ...layout];
    },
  };
  const app = memoryRoutes(db, environment, policy);
  async function removeCatalogue() {
    await db.prepare("DELETE FROM memory_releases WHERE environment=?").bind(environment).run();
  }
  const send = (request: MemoryGrantRequest, key = request.event_id) =>
    app.request("/memory-grants", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
  const read = (event = "") =>
    app.request("/me/memories" + (event ? "/" + event : ""), { headers: { cookie: "session" } });
  const save = (layout: string[], avatar: string | null = null, revision = 0, event = "one") =>
    app.request("/me/memories/" + event + "/layout", {
      method: "PUT",
      headers: { cookie: "session", "Content-Type": "application/json" },
      body: JSON.stringify({ revision, layout, avatar }),
    });
  return { removeCatalogue, app, state, policy, send, read, save, environment };
}

async function rejected(response: Response | Promise<Response>, status: number, error: string) {
  const res = await response;
  expect(res.status).toBe(status);
  expect(await res.json()).toMatchObject({ error });
}

test("the live Worker has no memory routes and the module requires approved policy", async () => {
  await rejected(
    exports.default.fetch("https://example.test/api/v1/me/memories"),
    404,
    "not_found",
  );
  await rejected(memoryRoutes(db, "test").request("/me/memories"), 503, "memories_unavailable");
});

test("concurrent deliveries share a receipt and retry without publication or fresh eligibility", async () => {
  const { send, state, read, removeCatalogue } = await fixture();
  const request = grant("activate", ["arm", "wheel"]);
  const replies = await Promise.all(
    Array.from({ length: 8 }, async () => (await send(request)).json()),
  );
  const receipt = memoryGrantReceiptMatching(request).parse(replies[0]);
  expect(replies).toEqual(Array(8).fill(receipt));
  await removeCatalogue();
  state.approved = false;
  expect(
    await (
      await send({ ...request, grant: { item_ids: ["arm", "wheel"], type: "activate" } })
    ).json(),
  ).toEqual(receipt);
  for (const change of [
    { release_id: "v2" },
    { evidence_ref: crypto.randomUUID() },
    { grant: grant("activate", ["wheel", "arm"]).grant },
    { grant: grant("award", ["arm", "wheel"]).grant },
  ])
    await rejected(send({ ...request, ...change }), 409, "operation_conflict");
  state.owner = bob;
  await rejected(send(request), 409, "operation_conflict");
  expect(await (await read("one")).json()).toMatchObject({ items: ["arm", "wheel"] });
});

test("one operation and one evidence reference each bind to one winner", async () => {
  const { send, read } = await fixture();
  const a = grant("activate", ["arm"]);
  const b = { ...grant("activate", ["hat"]), operation_id: a.operation_id };
  const results = await Promise.all([send(a), send(b)]);
  const first = results[0].ok;
  await rejected(results[first ? 1 : 0], 409, "operation_conflict");
  const winner = first ? a : b;
  expect(await (await read("one")).json()).toMatchObject({ items: winner.grant.item_ids });
  await rejected(send({ ...winner, operation_id: crypto.randomUUID() }), 403, "forbidden");
  const c = grant("award", ["wheel"]);
  const race = await Promise.all([send(c), send({ ...c, operation_id: crypto.randomUUID() })]);
  expect(race.map((r) => r.status).sort()).toEqual([200, 403]);
});

test("a failed inventory insert leaves no collection, receipt or evidence reservation", async () => {
  const { send, read } = await fixture();
  const request = grant("activate", ["arm", "fault"]);
  await db
    .prepare(`CREATE TRIGGER fail_item BEFORE INSERT ON memory_items
    WHEN NEW.item_id = 'fault' BEGIN SELECT RAISE(ABORT, 'fixture'); END`)
    .run();
  try {
    await rejected(send(request), 503, "memories_unavailable");
    await rejected(read("one"), 404, "not_found");
    expect(
      await db
        .prepare("SELECT 1 FROM memory_receipts WHERE operation_id = ?")
        .bind(request.operation_id)
        .first(),
    ).toBeNull();
  } finally {
    await db.prepare("DROP TRIGGER fail_item").run();
  }
  expect((await send(request)).status).toBe(200);
});

test("saves compare revisions and ownership atomically while awards accumulate", async () => {
  const { send, read, save } = await fixture();
  const award = grant("award", ["wheel"]);
  await rejected(send(award), 409, "collection_inactive");
  expect((await send(grant("activate", ["arm"]))).status).toBe(200);
  await rejected(save(["wheel"]), 403, "forbidden");
  await rejected(save(["arm"], "hat"), 403, "forbidden");
  await rejected(save(["unknown"]), 400, "validation_failed");
  const [a, b, c, d] = await Promise.all([
    save(["arm"]),
    save([], "arm"),
    send(award),
    send(grant("award", ["hat"])),
  ]);
  expect([a.status, b.status].sort()).toEqual([200, 409]);
  expect(await (a.ok ? a : b).json()).toEqual({ revision: 1 });
  await rejected(a.ok ? b : a, 409, "stale_revision");
  expect([c.status, d.status]).toEqual([200, 200]);
  await rejected(save([]), 409, "stale_revision");
  expect((await send(grant("activate", ["arm"]))).status).toBe(200);
  expect(await (await read("one")).json()).toEqual({
    event_id: "one",
    title: "Event one",
    release_id: "v1",
    revision: 1,
    items: ["arm", "hat", "wheel"],
    avatar: a.ok ? null : "arm",
    layout: a.ok ? ["arm"] : [],
  });
  expect(await (await save(["wheel"], "hat", 1)).json()).toEqual({ revision: 2 });
});

test("scope, session, proof and eligibility are checked before granting access", async () => {
  const { send, read, app, state, policy } = await fixture();
  const request = grant();
  await rejected(send(request, "bad"), 401, "invalid_event_service_key");
  await rejected(send(request, "two"), 403, "forbidden");
  await rejected(
    send({ ...request, subject: "alice" } as MemoryGrantRequest),
    400,
    "validation_failed",
  );
  state.verified = false;
  await rejected(send(request), 403, "forbidden");
  state.verified = true;
  state.approved = false;
  await rejected(send(request), 403, "forbidden");
  state.approved = true;
  const approve = policy.approve;
  policy.approve = async () => {
    throw Error("offline");
  };
  await rejected(send(request), 503, "memories_unavailable");
  policy.approve = approve;
  await rejected(send({ ...request, release_id: "missing" }), 409, "release_unavailable");
  await rejected(
    send({ ...request, grant: grant("activate", ["unknown"]).grant }),
    400,
    "validation_failed",
  );
  await rejected(read("one"), 404, "not_found");
  expect((await send(request)).status).toBe(200);
  await rejected(
    send({ ...grant("activate", ["hat"]), release_id: "v2" }),
    409,
    "release_unavailable",
  );
  await rejected(
    send({ ...grant("award", ["hat"]), release_id: "v2" }),
    409,
    "release_unavailable",
  );
  state.enabled = false;
  await rejected(send(request), 403, "forbidden");
  await rejected(send(request, "two"), 403, "forbidden");
  await rejected(
    app.request("/me/memories", { headers: { Authorization: "Bearer one" } }),
    401,
    "unauthenticated",
  );
  state.session = { ...alice, issuer: "" };
  await rejected(read("one"), 401, "unauthenticated");
  policy.session = async () => ({ ...alice, environment: "elsewhere" });
  await rejected(read(), 401, "unauthenticated");
});

test("reassignment preserves the original owner's receipt and gives the new holder an empty account", async () => {
  const { send, read, save, state, policy, environment } = await fixture();
  const request = grant("activate", ["arm"]);
  const original = await (await send(request)).json();
  const evidence = policy.evidence;
  const atUse = await evidence(environment, "one", request.evidence_ref);
  policy.evidence = async (env, event, ref) =>
    ref === request.evidence_ref ? atUse : evidence(env, event, ref);
  state.owner = state.session = bob;
  expect(await (await send(request)).json()).toEqual(original);
  expect(await (await read()).json()).toEqual({ memories: [] });
  await rejected(read("one"), 404, "not_found");
  await rejected(save(["arm"]), 404, "not_found");
  expect((await send(grant("activate", ["hat"]))).status).toBe(200);
  await rejected(save(["arm"]), 403, "forbidden");
  expect(await (await read("one")).json()).toMatchObject({ items: ["hat"] });
  state.session = alice;
  state.enabled = false;
  expect(await (await read("one")).json()).toMatchObject({ items: ["arm"] });
  expect(await (await read()).json()).toEqual({
    memories: [{ title: "Event one", event_id: "one", release_id: "v1" }],
  });
});

test("event, issuer and environment isolate identical item IDs and operations", async () => {
  const { send, read, save, state } = await fixture();
  const request = grant("activate", ["arm", "wheel"]);
  expect((await send(request)).status).toBe(200);
  const two = { ...grant("activate", ["arm"], "two"), operation_id: request.operation_id };
  expect((await send(two)).status).toBe(200);
  expect(await (await read()).json()).toMatchObject({
    memories: [{ event_id: "one" }, { event_id: "two" }],
  });
  await rejected(save(["wheel"], null, 0, "two"), 403, "forbidden");
  expect((await save(["arm"], null, 0, "two")).status).toBe(200);
  expect(await (await read("one")).json()).toMatchObject({ revision: 0, items: ["arm", "wheel"] });
  state.session = state.owner = { ...alice, issuer: "https://other.test" };
  await rejected(read("one"), 404, "not_found");
  await rejected(save([]), 404, "not_found");
  await rejected(send(request), 409, "operation_conflict");
  expect((await send(grant())).status).toBe(200);
  await rejected(save(["arm"]), 403, "forbidden");
  const other = await fixture();
  await rejected(other.read("one"), 404, "not_found");
  expect((await other.send({ ...request, grant: grant().grant })).status).toBe(200);
  await rejected(other.save(["arm"]), 403, "forbidden");
});

test("check scope before retry equality and never trust a mismatched proof", async () => {
  const { send, state, policy } = await fixture();
  const request = grant();
  const evidence = policy.evidence;
  const proof = await evidence("foreign", "one", request.evidence_ref);
  policy.evidence = async () => proof;
  await rejected(send(request), 403, "forbidden");
  policy.evidence = evidence;
  const receipt = memoryGrantReceiptMatching(request).parse(await (await send(request)).json());
  state.verified = false;
  const changed = { ...request, evidence_ref: crypto.randomUUID() };
  await rejected(send(changed, "two"), 403, "forbidden");
  await rejected(send(changed), 409, "operation_conflict");
  expect(await (await send(request)).json()).toEqual(receipt);
  await rejected(send(grant()), 403, "forbidden");
});

test("concurrent activations cannot mix published releases", async () => {
  const { send, read } = await fixture();
  const a = grant("activate", ["arm"]);
  const b = { ...grant("activate", ["wheel"]), release_id: "v2" };
  const [first, second] = await Promise.all([send(a), send(b)]);
  expect([first.status, second.status].sort()).toEqual([200, 409]);
  await rejected(first.ok ? second : first, 409, "release_unavailable");
  const winner = first.ok ? a : b;
  expect(await (await read("one")).json()).toMatchObject({
    release_id: winner.release_id,
    items: winner.grant.item_ids,
  });
});

test("only a published release in this environment can supply a saved collection", async () => {
  const { environment, send, read, save } = await fixture(crypto.randomUUID(), false);
  const other = await fixture(crypto.randomUUID(), false);
  const { TEST_RELEASE_STAGING: staging, TEST_RELEASE_ARCHIVE: archive } = env as typeof env & {
    TEST_RELEASE_STAGING: R2Bucket;
    TEST_RELEASE_ARCHIVE: R2Bucket;
  };
  const config = { environment, db, staging, archive, maxAssetBytes: 1024, inspect: inspectPng };
  const scope = { eventId: "one", releaseId: "v1" };
  const bytes = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
    ),
    (c) => c.charCodeAt(0),
  );
  const manifest = example("one", "v1");
  manifest.assets[0]!.bytes = bytes.length;
  manifest.assets[0]!.sha256 = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const activation = grant();
  await stagingWriter(config, scope, manifest)("model", bytes);
  await rejected(send(activation), 409, "release_unavailable");
  await publishRelease(config, scope, manifest);
  await rejected(other.send(activation), 409, "release_unavailable");
  expect((await send(activation)).status).toBe(200);
  await rejected(save(["arm"]), 403, "forbidden");
  const award = grant("award", ["arm"]);
  const receipt = memoryGrantReceiptMatching(award).parse(await (await send(award)).json());
  expect(await (await send(award)).json()).toEqual(receipt);
  expect((await save(["arm"])).status).toBe(200);
  await staging.delete(
    (await staging.list({ prefix: "staging/" + environment + "/" })).objects.map((o) => o.key),
  );
  await verifyPublishedRelease(config, "one", "v1");
  expect(await (await read("one")).json()).toMatchObject({
    items: ["arm"],
    layout: ["arm"],
    revision: 1,
  });
});

test("one personal layout can mix owned items without changing either memory", async () => {
  const { app, send, read, state, policy, environment } = await fixture();
  await send(grant("activate", ["hat", "arm"]));
  await send(grant("activate", ["wheel"], "two"));
  const before = await Promise.all([read("one"), read("two")].map(async (r) => (await r).json()));
  const item = (event_id: string, item_id: string) => ({ event_id, release_id: "v1", item_id });
  const space = {
    theme_event_id: "two",
    avatar: item("one", "hat"),
    layout: { left: item("one", "arm"), right: item("two", "wheel") },
  };
  const get = async () =>
    (await app.request("/me/space", { headers: { cookie: "session" } })).json();
  const put = (revision = 0, value = space) =>
    app.request("/me/space", {
      method: "PUT",
      headers: { cookie: "session", "Content-Type": "application/json" },
      body: JSON.stringify({ revision, space: value }),
    });
  await rejected(app.request("/me/space"), 401, "unauthenticated");
  await rejected(put(), 403, "forbidden");
  policy.compatible = (_theme, _source, id, kind) => (id === "hat") === (kind === "avatar");
  await rejected(put(0, { ...space, avatar: item("one", "arm") }), 403, "forbidden");
  await rejected(put(0, { ...space, avatar: item("two", "hat") }), 403, "forbidden");
  await rejected(
    put(0, { ...space, avatar: { ...space.avatar, release_id: "v2" } }),
    403,
    "forbidden",
  );
  expect(await get()).toEqual({ revision: 0, space: null });
  expect((await Promise.all([put(), put()])).map((r) => r.status).sort()).toEqual([200, 409]);
  expect(await get()).toEqual({ revision: 1, space });
  expect(await Promise.all([read("one"), read("two")].map(async (r) => (await r).json()))).toEqual(
    before,
  );
  state.session = bob;
  expect(await get()).toEqual({ revision: 0, space: null });
  await rejected(put(), 404, "not_found");
  state.session = alice;
  await rejected(
    put(1, { ...space, layout: { left: space.layout.left, right: space.layout.left } }),
    400,
    "validation_failed",
  );
  expect((await put(1)).status).toBe(200);
  await db.batch(
    ["memory_items", "memory_collections"].map((table) =>
      db
        .prepare("DELETE FROM " + table + " WHERE environment=? AND event_id='one'")
        .bind(environment),
    ),
  );
  expect(await get()).toEqual({ revision: 3, space: null });
  await rejected(put(2), 409, "stale_revision");
});
