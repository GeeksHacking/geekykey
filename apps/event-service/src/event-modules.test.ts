import { meetingsAnswer } from "@geekykey/handoff";
import assert from "node:assert/strict";
import { test } from "vitest";
import { configureEvent } from "./event-modules.ts";
import { users } from "./event/schema.ts";
import { TEST_EVENT_SERVICE_KEY, screensSchemas, testDb, testApp } from "./test-helpers.ts";

test("organisers can only enable available modules with their dependencies", () => {
  assert.throws(() => configureEvent({ available: [] }, ["map"]), /Unavailable/);
  assert.throws(() => configureEvent({ available: ["open_seat"] }, ["open_seat"]), /networking/);
  assert.throws(() => configureEvent({ available: ["answers"] }, ["answers"]), /questions/);
});

function eventApp(settings = configureEvent()) {
  return testApp({ ORGANIZERS: "admin" }, settings);
}

async function login(app: ReturnType<typeof eventApp>) {
  await testDb().insert(users).values({ id: "admin", displayName: "Admin" });
  const response = await app.request("/auth/dev-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: "admin" }),
  });
  assert.equal(response.status, 204);
  return {
    Cookie: response.headers.get("Set-Cookie")!.split(";")[0]!,
    "Content-Type": "application/json",
  };
}

test("a blank event offers Passport without stations, questions or optional routes", async () => {
  const app = eventApp();
  const headers = await login(app);
  const me = await app.request("/api/v1/me", { headers });
  const body = (await me.json()) as Record<string, unknown>;
  screensSchemas.meResponseSchema.parse(body);
  assert.deepEqual(body.modules, []);
  assert.deepEqual(body.stamps, []);
  assert.equal(body.questions, null);
  const board = await app.request("/api/v1/admin/stations", { headers });
  assert.deepEqual(screensSchemas.eventStationBoardResponseSchema.parse(await board.json()), {
    games: [{ id: "passport", name: "Passport" }],
    stations: [],
  });
  for (const path of ["me/group", "admin/groups", "admin/groups/export.csv", "map", "map/relay"]) {
    assert.equal((await app.request("/api/v1/" + path, { headers })).status, 404, path);
  }
  const patch = await app.request("/api/v1/me", {
    method: "PATCH",
    headers,
    body: JSON.stringify({ avatar: null }),
  });
  assert.equal(patch.status, 400);
  const assign = await app.request("/api/v1/admin/stations/station-1/game", {
    method: "PUT",
    headers,
    body: JSON.stringify({ game: "relay" }),
  });
  assert.equal(assign.status, 400);
});

test("a selected game appears on the board and available but unselected groups stay off", async () => {
  const app = eventApp(configureEvent({ available: ["groups", "team_duels"] }, ["team_duels"]));
  const headers = await login(app);
  const board = await app.request("/api/v1/admin/stations", { headers });
  assert.deepEqual(screensSchemas.eventStationBoardResponseSchema.parse(await board.json()), {
    games: [
      { id: "passport", name: "Passport" },
      { id: "team_duels", name: "Team duels" },
    ],
    stations: [],
  });
  assert.equal((await app.request("/api/v1/admin/groups", { headers })).status, 404);
});

test("an organiser can add the first station and a hand-off awards a Passport stamp", async () => {
  const app = eventApp();
  const headers = await login(app);
  const created = await app.request("/api/v1/admin/stations", {
    method: "POST",
    headers,
    body: JSON.stringify({ label: "Entrance" }),
  });
  assert.equal(created.status, 201);
  const { station } = screensSchemas.stationKeyResponseSchema.parse(await created.json()) as {
    station: { id: string };
  };
  const saved = await app.request(`/api/v1/admin/stations/${station.id}/passport`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ name: "Welcome" }),
  });
  assert.equal(saved.status, 201);
  screensSchemas.setStationPassportResponseSchema.parse(await saved.json());
  const tap = await app.request("/geekykey/v1/taps", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TEST_EVENT_SERVICE_KEY}`,
    },
    body: JSON.stringify({
      station_id: station.id,
      taps: [{ client_tap_id: "first", user_id: "admin", tapped_at: null }],
    }),
  });
  assert.equal(tap.status, 200);
  const me = await app.request("/api/v1/me", { headers });
  const { stamps } = screensSchemas.meResponseSchema.parse(await me.json()) as {
    stamps: { name: string; earned_at: string | null }[];
  };
  assert.equal(stamps.length, 1);
  assert.equal(stamps[0]?.name, "Welcome");
  assert.ok(stamps[0]?.earned_at);
});

test("groups can run without phrase or networking, even for a direct organiser request", async () => {
  const app = eventApp(
    configureEvent({ available: ["groups", "networking", "phrase"] }, ["groups"]),
  );
  const headers = await login(app);
  const board = await app.request("/api/v1/admin/groups", { headers });
  assert.equal(board.status, 200);
  screensSchemas.groupBoardResponseSchema.parse(await board.json());
  for (const path of ["groups/phrase", "connections/rule", "connections/challenge"]) {
    const result = await app.request("/api/v1/admin/" + path, {
      method: "PUT",
      headers,
      body: "{}",
    });
    assert.equal(result.status, 404, path);
  }
});

test("networking without groups only accepts the token kind rule", async () => {
  const app = eventApp(configureEvent({ available: ["networking"] }, ["networking"]));
  const headers = await login(app);
  for (const [connect_across, status] of [
    ["groups", 400],
    ["token_kinds", 200],
  ] as const) {
    const response = await app.request("/api/v1/admin/connections/rule", {
      method: "PUT",
      headers,
      body: JSON.stringify({ connect_across }),
    });
    assert.equal(response.status, status);
  }
});

test("networking without avatars hides a saved look from the meeting hand-off", async () => {
  const app = eventApp(configureEvent({ available: ["networking"] }, ["networking"]));
  const avatar = { character: "dress", skin: "light", hair: "blonde", suit: "ivory" };
  await testDb()
    .insert(users)
    .values([
      { id: "alice", displayName: "Alice", avatar },
      { id: "bob", displayName: "Bob" },
    ]);
  const response = await app.request("/geekykey/v1/meetings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TEST_EVENT_SERVICE_KEY}`,
    },
    body: JSON.stringify({ user_id: "bob", user_kind: "A", owner_id: "alice", owner_kind: "B" }),
  });
  assert.equal(response.status, 200);
  assert.equal(meetingsAnswer.parse(await response.json()).owner_avatar, null);
});
