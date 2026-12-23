import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { ClaimsUnavailable, StandInClaims, type Claims } from "./claims.ts";
import { PortalClaims } from "./portal-claims.ts";
import type { Send } from "./service-request.ts";

const origin = "https://portal.test";
const secret = "a".repeat(64);
const key = "b".repeat(64);
const kindsUrl = "https://stand-in.test/claims-stand-in/v1";
const uid = "DEADBEEF";
const alice = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
const at = "2026-12-01T10:00:00.123456Z";
const signal = new AbortController().signal;
const token = { access_token: "machine", token_type: "Bearer", expires_in: 600 };

function adapter(send: Send): Claims {
  return new PortalClaims(
    { origin, secret },
    send,
    new StandInClaims({ url: kindsUrl, key, send }),
  );
}

test("Portal supplies owners, only the separate kind lookup supplies kinds", async () => {
  const uids = Array.from({ length: 500 }, (_, i) => i.toString(16).toUpperCase().padStart(8, "0"));
  const calls: {
    url: string;
    method: unknown;
    auth: string | null;
    body: unknown;
    type: string | null;
  }[] = [];
  const claims = adapter(async (url, init) => {
    const headers = new Headers(init.headers);
    assert.equal(init.signal, signal);
    assert.equal(init.redirect, "manual");
    const type = headers.get("Content-Type");
    calls.push({
      url,
      method: init.method,
      auth: headers.get("Authorization"),
      type,
      body:
        type === "application/json"
          ? JSON.parse(String(init.body))
          : Object.fromEntries(new URLSearchParams(String(init.body))),
    });
    if (url === origin + "/connect/token") return Response.json(token);
    if (url === origin + "/nfc/v1/owners")
      return Response.json({
        owners: [
          { uid: uids[0], user_id: alice, kind: "X" },
          { uid: uids[1], user_id: bob },
        ],
      });
    return Response.json({ kinds: [{ uid: uids[0], kind: "V" }] });
  });
  assert.equal((await claims.ownersOf([], signal)).size, 0);
  await assert.rejects(claims.ownersOf([...uids, uid], signal), ClaimsUnavailable);
  assert.deepEqual(
    await claims.ownersOf(uids, signal),
    new Map([
      [uids[0], { userId: alice, kind: "V" }],
      [uids[1], { userId: bob, kind: null }],
    ]),
  );
  assert.deepEqual(calls, [
    {
      url: origin + "/connect/token",
      method: "POST",
      auth: null,
      type: "application/x-www-form-urlencoded",
      body: {
        grant_type: "client_credentials",
        client_id: "geekykey-service",
        client_secret: secret,
        scope: "nfc.ownership",
      },
    },
    {
      url: origin + "/nfc/v1/owners",
      method: "POST",
      auth: "Bearer machine",
      type: "application/json",
      body: { uids },
    },
    {
      url: kindsUrl + "/token-kinds/lookup",
      method: "POST",
      auth: "Bearer " + key,
      type: "application/json",
      body: { uids: uids.slice(0, 2) },
    },
  ]);
});

test("competing claims, repeated claims, oldest-first lists and stale release", async () => {
  let owner: string | undefined;
  let grants = 0;
  const claims = adapter(async (url, init) => {
    if (url === origin + "/connect/token") {
      grants++;
      return Response.json(token);
    }
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer machine");
    if (init.method === "GET") {
      assert.equal(init.body, undefined);
      assert.equal(url, origin + "/nfc/v1/users/" + alice + "/tokens");
      return Response.json({
        tokens:
          owner === alice
            ? [
                { uid, claimed_at: at },
                { uid: "FFFFFFFF", claimed_at: "2026-12-02T00:00:00Z" },
              ]
            : [],
      });
    }
    const body = JSON.parse(String(init.body));
    if (url === origin + "/nfc/v1/tokens/" + uid + "/claim") {
      const result = !owner ? "claimed" : owner === body.user_id ? "already_yours" : "taken";
      owner ??= body.user_id;
      return Response.json({ result, claimed_at: result === "taken" ? null : at });
    }
    assert.equal(url, origin + "/nfc/v1/tokens/" + uid + "/release");
    if (owner !== body.owner_id) return Response.json({ result: "not_owner" });
    owner = undefined;
    return Response.json({ result: "released" });
  });
  assert.deepEqual(await claims.tokensOf(alice, signal), []);
  assert.deepEqual(
    await Promise.all([claims.claim(uid, alice, signal), claims.claim(uid, bob, signal)]),
    [{ result: "claimed", claimedAt: at }, { result: "taken" }],
  );
  assert.deepEqual(await claims.claim(uid, alice, signal), {
    result: "already_yours",
    claimedAt: at,
  });
  assert.deepEqual(await claims.tokensOf(alice, signal), [
    { uid, claimedAt: at },
    { uid: "FFFFFFFF", claimedAt: "2026-12-02T00:00:00Z" },
  ]);
  assert.equal(await claims.release(uid, alice, signal), "released");
  await claims.claim(uid, bob, signal);
  assert.equal(await claims.release(uid, alice, signal), "not_owner");
  assert.equal(owner, bob);
  assert.deepEqual(await claims.tokensOf(alice, signal), []);
  assert.equal(grants, 1);
});

test("expired and rejected credentials are replaced on the next call only, per adapter", async () => {
  let grants = 0;
  let reads = 0;
  const send: Send = async (url) => {
    if (url === origin + "/connect/token") {
      grants++;
      return Response.json(token);
    }
    if (++reads === 2) return new Response(null, { status: 401 });
    return Response.json({ tokens: [] });
  };
  const claims = adapter(send);
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  try {
    await claims.tokensOf(alice, signal);
    await assert.rejects(claims.tokensOf(alice, signal), ClaimsUnavailable);
    assert.equal(reads, 2);
    await claims.tokensOf(alice, signal);
    now.mockReturnValue(599000);
    await claims.tokensOf(alice, signal);
    await adapter(send).tokensOf(alice, signal);
    assert.equal(grants, 4);
  } finally {
    now.mockRestore();
  }
});

test("failed grants and ownership responses never retry or fall back", async () => {
  for (const bad of [
    new Response("bad"),
    Response.json({ ...token, scope: "openid" }),
    Response.json({ ...token, expires_in: 0 }),
    new Response(null, { status: 302 }),
  ]) {
    const send = vi.fn(async () => bad);
    await assert.rejects(adapter(send).tokensOf(alice, signal), ClaimsUnavailable);
    assert.equal(send.mock.calls.length, 1);
  }
  for (const answer of [
    400,
    401,
    403,
    404,
    429,
    500,
    302,
    { owners: [{ uid, user_id: "firebase" }] },
    { owners: [{ uid: "FFFFFFFF", user_id: alice }] },
    { owners: Array(2).fill({ uid, user_id: alice }) },
    null,
  ]) {
    const calls: string[] = [];
    const claims = adapter(async (url) => {
      calls.push(url);
      if (url === origin + "/connect/token") return Response.json(token);
      if (answer === null) throw new Error("offline");
      return typeof answer === "number"
        ? new Response(null, { status: answer })
        : Response.json(answer);
    });
    await assert.rejects(claims.ownersOf([uid], signal), ClaimsUnavailable);
    assert.deepEqual(calls, [origin + "/connect/token", origin + "/nfc/v1/owners"]);
  }
});

test("uncertain mutations, missing kinds service and invalid lists fail closed", async () => {
  const calls: string[] = [];
  const claims = adapter(async (url) => {
    calls.push(url);
    if (url === origin + "/connect/token") return Response.json(token);
    if (url.endsWith("/owners")) return Response.json({ owners: [{ uid, user_id: alice }] });
    if (url.endsWith("/lookup")) return new Response(null, { status: 503 });
    if (url.endsWith("/claim")) return Response.json({ result: "taken", claimed_at: at });
    if (url.endsWith("/release")) return new Response(null, { status: 500 });
    return Response.json({ tokens: [{ uid, claimed_at: "yesterday" }] });
  });
  await assert.rejects(claims.claim(uid, alice, signal), ClaimsUnavailable);
  await assert.rejects(claims.release(uid, alice, signal), ClaimsUnavailable);
  await assert.rejects(claims.tokensOf(alice, signal), ClaimsUnavailable);
  await assert.rejects(claims.ownersOf([uid], signal), ClaimsUnavailable);
  await assert.rejects(claims.tokensOf("firebase", signal), ClaimsUnavailable);
  await assert.rejects(claims.listKindTokens(signal), ClaimsUnavailable);
  await assert.rejects(claims.removeKind(uid, signal), ClaimsUnavailable);
  assert.equal(calls.length, 6);
});

test("one deadline bounds authentication and mutation even if fetch ignores abort", async () => {
  for (const stallAt of [1, 2]) {
    const controller = new AbortController();
    let count = 0;
    const claims = adapter(async () => {
      if (++count !== stallAt) return Response.json(token);
      controller.abort();
      return new Promise<Response>(() => {});
    });
    await assert.rejects(claims.claim(uid, alice, controller.signal), {
      name: "ClaimsUnavailable",
      reason: "timeout",
    });
    assert.equal(count, stallAt);
  }
});

test("user lists reject duplicate UIDs and out-of-order claims within a millisecond", async () => {
  const first = { uid, claimed_at: at };
  const later = { uid: "FFFFFFFF", claimed_at: "2026-12-01T10:00:00.123457Z" };
  for (const tokens of [
    [first, first],
    [later, first],
    [{ ...later, claimed_at: at }, first],
  ]) {
    const claims = adapter(async (url) =>
      Response.json(url.endsWith("/connect/token") ? token : { tokens }),
    );
    await assert.rejects(claims.tokensOf(alice, signal), ClaimsUnavailable);
  }
});

test("event kinds and plain tokens need only Portal ownership", async () => {
  const claims = adapter(async (url) => {
    if (url === origin + "/connect/token") return Response.json(token);
    assert.equal(url, origin + "/nfc/v1/owners");
    return Response.json({ owners: [{ uid, user_id: alice }] });
  });
  assert.deepEqual((await claims.ownersOf([uid], signal, false)).get(uid), {
    userId: alice,
    kind: null,
  });
});
