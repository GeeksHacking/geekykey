import assert from "node:assert/strict";
import { env } from "cloudflare:test";
import { loginLinks, newLoginTransactionId } from "@geekykey/login-link";
import { test } from "vitest";
import { fakeLimiter } from "../test-support/fake-limiter.ts";
import { fakeServices } from "../test-support/fake-services.ts";
import { fakeStationSockets } from "../test-support/fake-station-sockets.ts";
import {
  fakePortal,
  PORTAL_TEST_CLIENT,
  PORTAL_TEST_SECRET,
  PORTAL_TEST_USER,
} from "../test-support/portal-provider.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const issuer = "https://portal.test/";
const screens = "https://key.test";
const redirectUri = `${screens}/auth/callback`;
const alpha = "https://alpha.test";
const bravo = "https://bravo.test";
const alphaKey = "a".repeat(64);
const bravoKey = "b".repeat(64);

const alphaId = "11111111-1111-4111-8111-111111111111";
const bravoId = "22222222-2222-4222-8222-222222222222";
async function setup(roles = false) {
  const grants = new Map<string, string>();
  const provider = await fakePortal(issuer, redirectUri);
  const config = loadConfig({
    ...env,
    PORTAL_OIDC_ISSUER: issuer,
    PORTAL_OIDC_REDIRECT_URI: redirectUri,
    PORTAL_OIDC_CLIENT_ID: PORTAL_TEST_CLIENT,
    PORTAL_OIDC_CLIENT_SECRET: PORTAL_TEST_SECRET,
    PORTAL_ROLE_GRANTS: {
      async get(key: string) {
        return JSON.parse(grants.get(key) ?? "null");
      },
      async put(key: string, value: string) {
        grants.set(key, value);
      },
    },
    EVENT_SERVICES: [
      {
        hackathon_id: roles ? alphaId : undefined,
        id: "alpha",
        name: "Alpha",
        url: alpha,
        public_url: alpha,
        portal_sign_in: true,
      },
      {
        hackathon_id: roles ? bravoId : undefined,
        id: "bravo",
        name: "Bravo",
        url: bravo,
        public_url: bravo,
        portal_sign_in: true,
      },
    ],
    EVENT_SERVICE_KEY_ALPHA: alphaKey,
    EVENT_SERVICE_KEY_BRAVO: bravoKey,
  });
  const services = fakeServices(config);
  let discoveryUnavailable = false;
  const app = createApp(config, {
    send: (address, init) => {
      if (discoveryUnavailable && address.includes("openid-configuration"))
        return Promise.resolve(new Response(null, { status: 503 }));
      const url = new URL(address);
      return url.hostname === "portal.test"
        ? provider.respond(
            url,
            init.body instanceof URLSearchParams ? init.body : undefined,
            new Headers(init.headers).get("authorization"),
          )
        : services.send(address, init);
    },
    stationSockets: fakeStationSockets(),
    stationLimit: fakeLimiter(60),
    userLimit: fakeLimiter(60),
    writerLimit: fakeLimiter(60),
    tokenLimit: fakeLimiter(20),
  });
  const request = (path: string, cookie = "", accept = "application/json") =>
    app.request(new URL(path, screens), { headers: { Cookie: cookie, Accept: accept } });
  const launch = (session: string, fields: Record<string, string>, origin = screens) =>
    app.request(`${screens}/auth/event`, {
      method: "POST",
      headers: { Cookie: session, Origin: origin },
      body: new URLSearchParams(fields),
    });

  return {
    provider,
    app,
    grants,
    request,
    services,
    launch,
    failDiscovery: () => {
      discoveryUnavailable = true;
    },
  };
}

function location(response: Response) {
  const next = response.headers.get("Location");
  assert.ok(next, `No redirect, got ${response.status}`);
  return new URL(next, screens);
}

function cookie(response: Response, name: string) {
  const value = response.headers.getSetCookie().find((header) => header.startsWith(`${name}=`));
  assert.ok(value, `Missing ${name} cookie`);
  return value.split(";")[0]!;
}

function eventStart(id: string, transaction: string) {
  return `/auth/login?${new URLSearchParams({ event_id: id, transaction })}`;
}

test("the Portal callback resumes the requested event and GeekyKey reuses its session for a second event", async () => {
  const { request, provider } = await setup();
  const first = newLoginTransactionId();
  const start = await request(eventStart("alpha", first));
  const pending = cookie(start, "__Host-gk_portal_login");
  const callback = location(await provider.respond(location(start)));
  const signedIn = await request(callback.href, pending);
  const session = cookie(signedIn, "__Host-gk_session");

  const handoff = location(signedIn);
  assert.equal(handoff.origin, alpha);
  const link = await loginLinks(alphaKey, "alpha").read(handoff.hash.slice("#login=".length));
  assert.equal(link?.userId, PORTAL_TEST_USER);
  assert.equal(link?.jti, first);
  assert.equal(link?.name, "Ada Lim");

  const me = await request("/api/v1/me", session);
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), {
    user: { id: PORTAL_TEST_USER, is_geekykey_admin: false, can_view_token_kinds: false },
    tokens: [],
    events: [
      { id: "alpha", name: "Alpha", url: alpha },
      { id: "bravo", name: "Bravo", url: bravo },
    ],
  });

  const second = newLoginTransactionId();
  const reusing = location(await request(eventStart("bravo", second), session));
  assert.equal(reusing.origin, bravo);
  assert.equal((await loginLinks(bravoKey, "bravo").read(reusing.hash.slice(7)))?.jti, second);
  assert.equal(provider.authorizations, 1);
  assert.equal((await request(callback.href, pending)).status, 401);
});

test("rejects unknown events, external return paths and callbacks without the matching browser state", async () => {
  const { request, provider } = await setup();
  assert.equal((await request(eventStart("missing", newLoginTransactionId()))).status, 404);
  assert.equal((await request("/auth/login?return_to=%2F%2Foutside.test")).status, 400);

  const start = await request("/auth/login?return_to=%2Ft%2F123%3Fx%3D1%23here");
  const pending = cookie(start, "__Host-gk_portal_login");
  const callback = location(await provider.respond(location(start)));
  assert.equal((await request(callback.href)).status, 401);
  const wrongState = new URL(callback);
  wrongState.searchParams.set("state", "wrong");
  assert.equal((await request(wrongState.href, pending)).status, 401);
  assert.equal(location(await request(callback.href, pending)).href, `${screens}/t/123?x=1#here`);
});

test("rejects ID tokens with a wrong nonce, audience or non-Portal subject", async () => {
  const { request, provider } = await setup();
  for (const [claim, value] of [
    ["nonce", "wrong"],
    ["aud", "other-client"],
    ["sub", "someone@example.test"],
  ]) {
    provider.idTokenOverrides[claim!] = value;
    const start = await request("/auth/login");
    const pending = cookie(start, "__Host-gk_portal_login");
    const callback = location(await provider.respond(location(start)));
    const result = await request(callback.href, pending);
    assert.equal(result.status, 401, claim);
    assert.ok(
      !result.headers.getSetCookie().some((header) => header.startsWith("__Host-gk_session=")),
    );
    delete provider.idTokenOverrides[claim!];
  }
});

async function signedIn({ request, provider }: Awaited<ReturnType<typeof setup>>) {
  const start = await request("/auth/login");
  const callback = location(await provider.respond(location(start)));
  return cookie(
    await request(callback.href, cookie(start, "__Host-gk_portal_login")),
    "__Host-gk_session",
  );
}

test("an owned-token launch carries its authoritative kind and group intent without passing the UID", async () => {
  const env = await setup();
  const session = await signedIn(env);
  const uid = "04A1B2C3D4E5F6";
  env.services.owners.set(uid, PORTAL_TEST_USER);
  env.services.kinds.set(uid, "E");
  const result = await env.launch(session, { event_id: "alpha", uid });
  const toEvent = location(result);
  assert.equal(toEvent.origin, alpha);
  assert.equal(toEvent.pathname, "/auth/login");
  assert.equal(toEvent.href.includes(uid), false);
  const pending = cookie(result, "__Host-gk_event_launch");
  assert.equal(decodeURIComponent(pending).includes(uid), false);

  const launch = toEvent.searchParams.get("launch")!;
  const transaction = newLoginTransactionId();
  const callback = `${eventStart("alpha", transaction)}&launch=${launch}`;
  assert.equal((await env.request(callback, session)).status, 401);
  assert.equal(
    (
      await env.request(
        `${eventStart("bravo", transaction)}&launch=${launch}`,
        `${session}; ${pending}`,
      )
    ).status,
    401,
  );

  const handoff = location(await env.request(callback, `${session}; ${pending}`));
  const raw = handoff.hash.slice(7);
  const payload = JSON.parse(
    atob(raw.split(".")[0]!.replaceAll("-", "+").replaceAll("_", "/")),
  ) as Record<string, unknown>;
  assert.equal(JSON.stringify(payload).includes(uid), false);
  const link = await loginLinks(alphaKey, "alpha").read(raw);
  assert.equal(link?.jti, transaction);
  assert.equal(link?.kind, "E");
  assert.equal(link?.joinGroup, true);
  assert.equal(env.provider.authorizations, 1);
});

test("a token can only contribute its kind to its owner and a no-group launch needs no UID", async () => {
  const env = await setup();
  const session = await signedIn(env);
  const uid = "04A1B2C3D4E5F6";
  env.services.kinds.set(uid, "E");
  for (const [fields, owner, shouldJoin] of [
    [{ event_id: "bravo", uid }, "another-user", undefined],
    [{ event_id: "bravo", uid }, PORTAL_TEST_USER, true],
    [{ event_id: "bravo" }, PORTAL_TEST_USER, true],
  ] as const) {
    env.services.owners.set(uid, owner);
    if (owner === PORTAL_TEST_USER) env.services.kinds.delete(uid);
    const result = await env.launch(session, fields);
    const launch = location(result).searchParams.get("launch")!;
    const ride = `${eventStart("bravo", newLoginTransactionId())}&launch=${launch}`;
    const link = location(
      await env.request(ride, `${session}; ${cookie(result, "__Host-gk_event_launch")}`),
    );
    const opened = await loginLinks(bravoKey, "bravo").read(link.hash.slice(7));
    assert.equal(opened?.kind, undefined);
    assert.equal(opened?.joinGroup, shouldJoin);
  }
  assert.equal((await env.launch(session, { event_id: "alpha", uid, kind: "Z" })).status, 400);
  assert.equal(
    (await env.launch(session, { event_id: "alpha", uid }, "https://untrusted.test")).status,
    403,
  );
});

test("browser sign-in failures offer recovery on a trusted origin without echoing Portal details", async () => {
  const broken = await setup();
  broken.failDiscovery();
  const standalone = await broken.request("/auth/login?return_to=%2Ft%2F123", "", "text/html");
  assert.equal(standalone.status, 503);
  assert.match(standalone.headers.get("Content-Type") ?? "", /text\/html/);
  assert.match(await standalone.text(), /href="\/login\?return_to=%2Ft%2F123"/);
  assert.deepEqual(await (await broken.request("/auth/login")).json(), {
    error: "login_unavailable",
  });

  const env = await setup();
  const start = await env.request(eventStart("bravo", newLoginTransactionId()));
  const pending = cookie(start, "__Host-gk_portal_login");
  const cancelled = new URL(redirectUri);
  cancelled.searchParams.set("state", location(start).searchParams.get("state")!);
  cancelled.searchParams.set("iss", issuer);
  cancelled.searchParams.set("error", "access_denied");
  cancelled.searchParams.set("error_description", "private-provider-detail");
  cancelled.searchParams.set("code", "fixture-authorization-code");
  const failure = await env.request(cancelled.href, pending, "text/html");
  assert.equal(failure.status, 401);
  assert.equal(failure.headers.get("Referrer-Policy"), "no-referrer");
  const page = await failure.text();
  assert.match(page, /Couldn't log you in\. Try again\./);
  assert.match(page, /href="https:\/\/bravo\.test\/login"/);
  assert.match(page, /Try again<\/a>/);
  assert.equal(page.includes("private-provider-detail"), false);
  assert.equal(page.includes("fixture-authorization-code"), false);
  assert.equal(page.includes(cancelled.searchParams.get("state")!), false);
});

test("an existing session obtains independent roles for each event and rechecks only its own grant", async () => {
  const { app, request, provider, grants } = await setup(true);
  provider.roles.set(alphaId, "Admin");
  provider.roles.set(bravoId, "Volunteer");
  async function authorize(path: string, session = "") {
    const start = await request(path, session);
    assert.equal(
      location(start).searchParams.get("scope"),
      session ? "openid profile roles" : "openid profile",
    );
    const callback = location(await provider.respond(location(start)));
    return request(callback.href, cookie(start, "__Host-gk_portal_login"));
  }
  const session = cookie(await authorize("/auth/login"), "__Host-gk_session");
  const alphaResponse = await authorize(eventStart("alpha", newLoginTransactionId()), session);
  const link = await loginLinks(alphaKey, "alpha").read(location(alphaResponse).hash.slice(7));
  const permissions = link?.permissions;
  assert.ok(permissions);
  assert.equal(permissions.organizer_role, "Admin");
  assert.equal(permissions.hackathon_id, alphaId);
  assert.deepEqual(Object.keys(permissions).sort(), [
    "checked_at",
    "expires_at",
    "grant",
    "hackathon_id",
    "organizer_role",
  ]);
  const other = await authorize(eventStart("bravo", newLoginTransactionId()), session);
  assert.equal(
    (await loginLinks(bravoKey, "bravo").read(location(other).hash.slice(7)))?.permissions
      ?.organizer_role,
    "Volunteer",
  );
  const check = (key: string, hackathon_id = alphaId, sub = PORTAL_TEST_USER) =>
    app.request("/event-roles/v1/check", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ grant: permissions.grant, sub, hackathon_id }),
    });
  assert.equal((await check("bad")).status, 401);
  assert.equal((await check(bravoKey, bravoId)).status, 403);
  assert.equal((await check(alphaKey, alphaId, "other")).status, 400);
  assert.equal((await check(alphaKey, alphaId, bravoId)).status, 403);
  provider.roles.delete(alphaId);
  const revoked = await check(alphaKey);
  assert.equal(revoked.status, 200);
  assert.equal(revoked.headers.get("Cache-Control"), "no-store");
  assert.equal((await revoked.json<{ organizer_role: unknown }>()).organizer_role, null);
  for (const overrides of [
    { sub: "other" },
    { hackathon_id: bravoId },
    { organizer_role: "Owner" },
    { organizer_role: undefined },
  ]) {
    Object.assign(provider.userInfoOverrides, overrides);
    assert.equal((await check(alphaKey)).status, 503);
    assert.equal(
      (await authorize(eventStart("alpha", newLoginTransactionId()), session)).status,
      503,
    );
    for (const key of Object.keys(overrides)) delete provider.userInfoOverrides[key];
  }
  grants.clear();
  assert.equal((await check(alphaKey)).status, 503);
});

test("a role-scoped authorization preserves the token launch and rejects a reduced scope", async () => {
  const env = await setup(true);
  const session = await signedIn(env);
  const result = await env.launch(session, { event_id: "alpha" });
  const launch = location(result).searchParams.get("launch")!;
  const context = cookie(result, "__Host-gk_event_launch");
  const path = eventStart("alpha", newLoginTransactionId()) + "&launch=" + launch;
  async function authorize() {
    const start = await env.request(path, session + "; " + context);
    const callback = location(await env.provider.respond(location(start)));
    return env.request(callback.href, cookie(start, "__Host-gk_portal_login") + "; " + context);
  }
  env.provider.tokenOverrides.scope = "openid profile";
  assert.equal((await authorize()).status, 401);
  delete env.provider.tokenOverrides.scope;
  const signed = await authorize();
  const link = await loginLinks(alphaKey, "alpha").read(location(signed).hash.slice(7));
  assert.equal(link?.permissions?.organizer_role, null);
  assert.equal(link?.launch, launch);
  assert.equal(link?.joinGroup, true);
});
