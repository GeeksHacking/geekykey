import { devAuthSettings } from "../test-support/dev-auth.ts";
import { fakeStationSockets } from "../test-support/fake-station-sockets.ts";
import assert from "node:assert/strict";
import { env } from "cloudflare:test";
import { Hono } from "hono";
import { setSignedCookie } from "hono/cookie";
import { onTestFinished, test, vi } from "vitest";
import { fakeLimiter } from "../test-support/fake-limiter.ts";
import { fakeServices } from "../test-support/fake-services.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";

// GET /api/v1/me on the GeekyKey Service (the API agreement's 8.4): who's
// logged in, their tokens and the events to link to. The GeekyKey screens'
// "Am I logged in?".

/**
 * The Worker as production starts it, with wrangler.jsonc's settings and
 * `changes` on top, its services faked, and a way to log in as a user and
 * then ask for /me with the cookie, as a browser would.
 */
function harness(changes: Record<string, unknown> = {}, { claimsDeadlineMs = 4000 } = {}) {
  const config = loadConfig({
    ...env,
    ...devAuthSettings,
    GEEKYKEY_ADMINS: ["admin-1"],
    TOKEN_KIND_VIEWERS: ["organizer-1"],
    ...changes,
  });
  const fake = fakeServices(config);
  const app = createApp(config, {
    send: fake.send,
    claimsDeadlineMs,
    stationSockets: fakeStationSockets(),
    stationLimit: env.STATION_LIMIT,
    userLimit: fakeLimiter(60),
    writerLimit: env.TOKEN_WRITER_LIMIT,
    tokenLimit: fakeLimiter(20),
  });

  /**
   * The gk_session cookie a dev-login as `userId` sets, as the browser
   * sends it back.
   */
  async function logIn(userId: string): Promise<string> {
    const res = await app.request("/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: userId }),
    });
    assert.equal(res.status, 204);
    // Only the name=value pair travels back.
    return (res.headers.get("Set-Cookie") ?? "").split(";")[0]!;
  }

  const me = (cookie?: string) =>
    app.request("/api/v1/me", { headers: cookie === undefined ? {} : { Cookie: cookie } });

  return { fake, logIn, me };
}

test("a user gets their ID, their tokens oldest claim first, and no events when Portal sign-in is disabled", async () => {
  const { fake, logIn, me } = harness();
  fake.tokens.set("user-1", [
    { uid: "04A1B2C3D4E5F6", claimed_at: "2026-11-18T05:00:00.000Z" },
    { uid: "DEADBEEF", claimed_at: "2026-11-18T05:30:00.000Z" },
  ]);
  const res = await me(await logIn("user-1"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await res.json(), {
    user: { id: "user-1", is_geekykey_admin: false, can_view_token_kinds: false },
    tokens: [
      { uid: "04A1B2C3D4E5F6", claimed_at: "2026-11-18T05:00:00.000Z" },
      { uid: "DEADBEEF", claimed_at: "2026-11-18T05:30:00.000Z" },
    ],
    events: [],
  });

  // It asked the stand-in for this user's tokens, with the stand-in's key.
  const asked = fake.sent.filter(({ url }) => url.includes("/users/"));
  assert.deepEqual(
    asked.map(({ method, url, authorization }) => [method, url, authorization]),
    [
      [
        "GET",
        `${env.CLAIMS_STAND_IN_URL}/users/user-1/tokens`,
        `Bearer ${env.CLAIMS_STAND_IN_KEY}`,
      ],
    ],
  );
});

test("a user on GEEKYKEY_ADMINS is a GeekyKey admin", async () => {
  const { logIn, me } = harness();
  const res = await me(await logIn("admin-1"));
  assert.equal(res.status, 200);
  const { user } = (await res.json()) as { user: unknown };
  assert.deepEqual(user, { id: "admin-1", is_geekykey_admin: true, can_view_token_kinds: true });
});

test("/me says an organizer can see the token kinds, and isn't a GeekyKey admin", async () => {
  const { logIn, me } = harness();

  const res = await me(await logIn("organizer-1"));

  assert.equal(res.status, 200);
  const { user } = (await res.json()) as { user: unknown };
  assert.deepEqual(user, {
    id: "organizer-1",
    is_geekykey_admin: false,
    can_view_token_kinds: true,
  });
});

/** A gk_session cookie holding `value`, signed with `secret`, as the browser would send it back. */
async function signedCookie(value: string, secret: string): Promise<string> {
  const signer = new Hono().get("/", async (c) => {
    await setSignedCookie(c, "gk_session", value, secret);
    return c.body(null, 204);
  });
  const res = await signer.request("/");
  return (res.headers.get("Set-Cookie") ?? "").split(";")[0]!;
}

test("without a usable session, /me answers unauthenticated and asks the stand-in nothing", async () => {
  const { fake, logIn, me } = harness();
  const good = await logIn("user-1");
  const value = decodeURIComponent(good.slice(good.indexOf("=") + 1));
  const session = (exp: number) => JSON.stringify({ exp, sub: "user-1", name: null });
  const later = Date.now() + 60_000;
  const unusable = {
    "no cookie": undefined,
    "a cookie with no signature": `gk_session=${encodeURIComponent(session(later))}`,
    "a cookie signed with another secret": await signedCookie(
      session(later),
      "someone-elses-session-secret",
    ),
    "a cookie whose user was changed": `gk_session=${encodeURIComponent(value.replace("user-1", "user-2"))}`,
    "an expired session": await signedCookie(session(Date.now() - 1000), env.SESSION_SECRET),
    // gk_session before it held the name. The screens log the user in again (7.2).
    "a session from before the name, expiry:userId": await signedCookie(
      `${later}:user-1`,
      env.SESSION_SECRET,
    ),
    // The Event Service's cookie, which shares localhost with this one.
    event_session: `event_session=${good.slice(good.indexOf("=") + 1)}`,
  };
  for (const [what, cookie] of Object.entries(unusable)) {
    const res = await me(cookie);
    assert.equal(res.status, 401, what);
    assert.deepEqual(await res.json(), { error: "unauthenticated" }, what);
  }
  assert.deepEqual(fake.sent, []);
  // The same session, rightly signed and unexpired, works, so each case above failed for its own reason.
  assert.equal((await me(await signedCookie(session(later), env.SESSION_SECRET))).status, 200);
});

test("only events that opt in are listed", async () => {
  const { me } = harness({
    EVENT_SERVICES: [
      { id: "showcase", name: "Capstone Showcase", url: "https://event-api.geekshacking.com" },
      {
        portal_sign_in: true,
        id: "bingo_night",
        name: "Bingo Night",
        url: "https://bingo-api.example.com",
        public_url: "https://bingo.example.com",
      },
    ],
    PORTAL_OIDC_ISSUER: "https://portal.test/",
    PORTAL_OIDC_REDIRECT_URI: "https://key.test/auth/callback",
    PORTAL_OIDC_CLIENT_ID: "test-client",
    PORTAL_OIDC_CLIENT_SECRET: "local-test-secret",
    EVENT_SERVICE_KEY_BINGO_NIGHT: "b".repeat(64),
  });
  const value = encodeURIComponent(
    JSON.stringify({ sub: "user-1", name: null, exp: Date.now() + 60_000 }),
  );
  const signer = new Hono().get("/", async (c) => {
    await setSignedCookie(c, "__Host-gk_session", decodeURIComponent(value), env.SESSION_SECRET, {
      path: "/",
      secure: true,
    });
    return c.body(null, 204);
  });
  const cookie = (await signer.request("/")).headers.get("Set-Cookie")!.split(";")[0]!;
  const res = await me(cookie);
  const { events } = (await res.json()) as { events: unknown };
  assert.deepEqual(events, [
    { id: "bingo_night", name: "Bingo Night", url: "https://bingo.example.com" },
  ]);
});

/** Every line logged as an error during this test, each read as one JSON object. */
function loggedErrors() {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => errors.mockRestore());
  return () =>
    errors.mock.calls.map(([line]) => JSON.parse(line as string) as Record<string, unknown>);
}

test("a stand-in that doesn't answer within the deadline gets claims_unavailable, and is logged", async () => {
  const { fake, logIn, me } = harness({}, { claimsDeadlineMs: 200 });
  const cookie = await logIn("user-1");
  const logged = loggedErrors();
  // Answers, but long after the deadline.
  fake.answers.tokens = async () => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return Response.json({ tokens: [] });
  };
  const startedAt = Date.now();
  const res = await me(cookie);
  const took = Date.now() - startedAt;
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: "claims_unavailable" });
  assert.ok(took < 600, `took ${took} ms, not cut short at the deadline`);
  assert.deepEqual(
    logged().map(({ message, user_id, reason }) => [message, user_id, reason]),
    [["claims_unavailable", "user-1", "timeout"]],
  );
});

test("a stand-in that answers wrongly gets claims_unavailable too", async () => {
  const { fake, logIn, me } = harness();
  const cookie = await logIn("user-1");
  const logged = loggedErrors();
  const wrong: Record<string, () => Response> = {
    "a 500": () => Response.json({ error: "internal_error" }, { status: 500 }),
    "a redirect": () =>
      new Response(null, { status: 302, headers: { Location: "https://elsewhere.example" } }),
    "a body that isn't the stand-in's": () => Response.json({ tokens: [{ uid: "DEADBEEF" }] }),
  };
  for (const [what, answer] of Object.entries(wrong)) {
    fake.answers.tokens = async () => answer();
    const res = await me(cookie);
    assert.equal(res.status, 503, what);
    assert.deepEqual(await res.json(), { error: "claims_unavailable" }, what);
  }
  assert.deepEqual(
    logged().map(({ reason }) => reason),
    ["status", "status", "unparseable"],
  );
});
