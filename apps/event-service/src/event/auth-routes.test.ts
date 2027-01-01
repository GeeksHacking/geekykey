import assert from "node:assert/strict";
import { loginLinks, newLoginTransactionId } from "@geekshacking/login-link";
import { test } from "vitest";
import { screensSchemas, setupFixture, testApp } from "../test-helpers.ts";

const devApp = testApp();
const productionApp = testApp({
  DEV_AUTH_ENABLED: "false",
  SESSION_SECRET: "test-secret-at-least-16",
});

function sessionCookie(response: Response) {
  return response.headers.get("Set-Cookie")!.split(";")[0]!;
}

/** The fixture, and a way to post to the backend as a browser would. */
async function harness({ production = false } = {}) {
  const fx = await setupFixture();
  const post = (path: string, body?: unknown) =>
    (production ? productionApp : devApp).request(path, {
      method: "POST",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { ...fx, post };
}

test("dev-login signs in a seeded user and sets event_session", async () => {
  const { post, userId } = await harness();
  const res = await post("/auth/dev-login", { user_id: userId });
  assert.equal(res.status, 204);

  const cookie = res.headers.get("Set-Cookie") ?? "";
  assert.match(cookie, /^event_session=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);
  assert.doesNotMatch(cookie, /Domain=/);
});

test("the cookie dev-login sets is what /me reads, and gk_session is not", async () => {
  const { post, userId } = await harness();
  const res = await post("/auth/dev-login", { user_id: userId });
  const cookie = sessionCookie(res);
  const value = cookie.slice(cookie.indexOf("=") + 1);

  const me = await devApp.request("/api/v1/me", { headers: { Cookie: cookie } });
  assert.equal(me.status, 200);
  assert.equal(((await me.json()) as { user: { id: string } }).user.id, userId);

  // The GeekyKey Service's cookie, which shares localhost with this one, signs nobody in here.
  const other = await devApp.request("/api/v1/me", {
    headers: { Cookie: `gk_session=${value}` },
  });
  assert.equal(other.status, 401);
});

test("dev-login answers not_found for a user who was never seeded", async () => {
  const { post } = await harness();
  const res = await post("/auth/dev-login", { user_id: "nobody" });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "not_found" });
  assert.equal(res.headers.get("Set-Cookie"), null);
});

test("dev-login validates the body", async () => {
  const { post } = await harness();
  for (const body of [{}, { user_id: "" }, { user_id: 7 }]) {
    const res = await post("/auth/dev-login", body);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    const json = (await res.json()) as { error: string; issues: unknown[] };
    assert.equal(json.error, "validation_failed");
    assert.ok(json.issues.length > 0);
  }
});

test("dev-login does not exist unless dev auth is enabled", async () => {
  const { post, userId } = await harness({ production: true });
  const res = await post("/auth/dev-login", { user_id: userId });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "not_found" });
  assert.equal(res.headers.get("Set-Cookie"), null);
});

test("logout clears event_session, whether or not anyone was signed in", async () => {
  const { post } = await harness();
  const res = await post("/auth/logout");
  assert.equal(res.status, 204);

  const cookie = res.headers.get("Set-Cookie") ?? "";
  assert.match(cookie, /^event_session=;/);
  assert.match(cookie, /Max-Age=0/);
});

test("logout stays mounted in production, where dev-login is gone", async () => {
  const { post } = await harness({ production: true });
  const res = await post("/auth/logout");
  assert.equal(res.status, 204);
});

const portalUser = "cb0d66f9-e88a-4726-92cd-d3f037e3627d";
const eventKey = "7".repeat(64);

function portalEvent(eventId: string, organizers = "", mapScreens = "") {
  const app = testApp({
    DEV_AUTH_ENABLED: "false",
    SESSION_SECRET: `test-session-secret-${eventId}`,
    EVENT_SERVICE_KEY: eventKey,
    EVENT_ID: eventId,
    GEEKYKEY_PUBLIC_URL: "https://key.test",
    ORGANIZERS: organizers,
    MAP_SCREENS: mapScreens,
  });
  return {
    app,
    async start(path = "/", launch?: string) {
      const query = new URLSearchParams(launch ? { launch } : { return_to: path });
      const response = await app.request(`/auth/login?${query}`);
      assert.equal(response.status, 303);
      assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
      const next = new URL(response.headers.get("Location")!);
      assert.equal(next.origin, "https://key.test");
      assert.equal(next.searchParams.get("event_id"), eventId);
      assert.equal(next.searchParams.get("launch"), launch ?? null);
      return {
        cookie: sessionCookie(response),
        transactionId: next.searchParams.get("transaction")!,
      };
    },
    redeem(link: string, cookie?: string) {
      return app.request("/auth/login-link", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) },
        body: JSON.stringify({ login_link: link }),
      });
    },
  };
}

test("only the initiating browser can redeem the link, and the transaction is spent once", async () => {
  const { start, redeem } = portalEvent("alpha");
  const returnTo = "/passport?stamp=1#latest";
  const { cookie, transactionId } = await start(returnTo);
  const otherBrowser = await start();
  const links = loginLinks(eventKey, "alpha");
  const user = { userId: portalUser, name: "Ada Lim", transactionId };
  const { link } = await links.make(user);
  assert.equal((await redeem(link)).status, 401);
  assert.equal((await redeem(link, otherBrowser.cookie)).status, 401);
  assert.equal((await redeem("bad", cookie)).status, 401);

  const expired = await links.make({ ...user, now: new Date(Date.now() - 61_000) });
  assert.equal((await redeem(expired.link, cookie)).status, 401);
  const wrongEvent = await loginLinks(eventKey, "bravo").make(user);
  assert.equal((await redeem(wrongEvent.link, cookie)).status, 401);

  const attempts = await Promise.all([redeem(link, cookie), redeem(link, cookie)]);
  assert.deepEqual(attempts.map((attempt) => attempt.status).sort(), [200, 401]);
  const accepted = attempts.find(({ status }) => status === 200)!;
  assert.deepEqual(screensSchemas.loginLinkResponseSchema.parse(await accepted.json()), {
    return_to: returnTo,
    join_group_for: null,
  });
  assert.ok(
    accepted.headers.getSetCookie().some((header) => header.startsWith("__Host-event_session=")),
  );
  const reissued = await links.make({ ...user, now: new Date(Date.now() + 1000) });
  assert.equal((await redeem(reissued.link, cookie)).status, 401);
});

test("Portal sessions, organizer access and map access are scoped to each event", async () => {
  const alpha = portalEvent("alpha", portalUser);
  const bravo = portalEvent("bravo");
  let alphaCookie: string | undefined;
  for (const [id, event, role, mapStatus] of [
    ["alpha", alpha, "organizer", 200],
    ["bravo", bravo, "participant", 403],
    ["charlie", portalEvent("charlie", "", portalUser), "participant", 200],
  ] as const) {
    const pending = await event.start();
    const { link } = await loginLinks(eventKey, id).make({
      ...pending,
      userId: portalUser,
      name: "Ada Lim",
    });
    const accepted = await event.redeem(link, pending.cookie);
    assert.equal(accepted.status, 200);
    const Cookie = accepted.headers
      .getSetCookie()
      .find((header) => header.startsWith("__Host-event_session="))!
      .split(";")[0]!;
    if (id === "alpha") alphaCookie = Cookie;
    const me = await event.app.request("/api/v1/me", { headers: { Cookie } });
    const body = (await me.json()) as { user: { id: string; role: string; kind: string | null } };
    screensSchemas.meResponseSchema.parse(body);
    assert.equal(body.user.id, portalUser);
    assert.equal(body.user.role, role);
    const admin = await event.app.request("/api/v1/admin/stats", { headers: { Cookie } });
    assert.equal(admin.status, role === "organizer" ? 200 : 403);
    const map = await event.app.request("/api/v1/map", { headers: { Cookie } });
    assert.equal(map.status, mapStatus, id);
  }
  assert.ok(alphaCookie);
  assert.equal(
    (await bravo.app.request("/api/v1/me", { headers: { Cookie: alphaCookie } })).status,
    401,
  );
  assert.equal((await alpha.app.request("/auth/login?return_to=%2F%2Foutside.test")).status, 400);
});

test("only a matching token launch saves the kind and returns a participant group join", async () => {
  const event = portalEvent("alpha");
  const links = loginLinks(eventKey, "alpha");
  const launch = newLoginTransactionId();
  const first = await event.start("/", launch);
  const make = (transactionId: string, kind: string, launchId: string) =>
    links.make({
      userId: portalUser,
      name: "Ada Lim",
      transactionId,
      kind,
      launch: launchId,
      joinGroup: true,
    });
  const wrong = await make(first.transactionId, "Z", newLoginTransactionId());
  assert.equal((await event.redeem(wrong.link, first.cookie)).status, 401);

  for (const [kind, pending] of [
    ["E", first],
    ["A", await event.start("/", launch)],
  ] as const) {
    const signed = await make(pending.transactionId, kind, launch);
    const redeemed = await event.redeem(signed.link, pending.cookie);
    assert.equal(redeemed.status, 200);
    const reply = screensSchemas.loginLinkResponseSchema.parse(await redeemed.json());
    assert.deepEqual(reply, { return_to: "/", join_group_for: portalUser });
    const Cookie = redeemed.headers
      .getSetCookie()
      .find((header) => header.startsWith("__Host-event_session="))!
      .split(";")[0]!;
    const me = await event.app.request("/api/v1/me", { headers: { Cookie } });
    const body = (await me.json()) as { user: { id: string; role: string; kind: string | null } };
    screensSchemas.meResponseSchema.parse(body);
    assert.equal(body.user.kind, "E");
  }

  const organizer = portalEvent("bravo", portalUser);
  const pending = await organizer.start("/", launch);
  const signed = await loginLinks(eventKey, "bravo").make({
    userId: portalUser,
    name: "Ada Lim",
    transactionId: pending.transactionId,
    launch,
    joinGroup: true,
  });
  const redeemed = await organizer.redeem(signed.link, pending.cookie);
  const reply = screensSchemas.loginLinkResponseSchema.parse(await redeemed.json());
  assert.deepEqual(reply, { return_to: "/admin/stations", join_group_for: null });
});
