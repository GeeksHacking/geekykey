import { connections } from "./games/connections/schema.ts";
import { meetingsAnswer } from "@geekshacking/handoff";
import assert from "node:assert/strict";
import { test } from "vitest";
import { configureEvent } from "./event-modules.ts";
import { eventSettings, groupMembers, stations, users } from "./event/schema.ts";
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
    modules: [
      { id: "groups", enabled: false },
      { id: "team_duels", enabled: true },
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
  const csv = await app.request("/api/v1/admin/export.csv", { headers });
  assert.equal(csv.status, 200);
  assert.ok((await csv.text()).includes(",first," + station.id + ",Welcome,admin,Admin,accepted,"));
  const stats = await app.request("/api/v1/admin/stats", { headers });
  assert.equal(
    (screensSchemas.statsResponseSchema.parse(await stats.json()) as { accepted_taps: number })
      .accepted_taps,
    1,
  );
});

test("groups can run without phrase or networking, even for a direct organiser request", async () => {
  const app = eventApp(
    configureEvent({ available: ["groups", "networking", "phrase"] }, ["groups"]),
  );
  const headers = await login(app);
  const board = await app.request("/api/v1/admin/groups", { headers });
  assert.equal(board.status, 200);
  const report = await board.json();
  screensSchemas.groupBoardResponseSchema.parse(report);
  assert.ok(!Object.hasOwn(report as object, "challenge"));
  const created = await app.request("/api/v1/admin/groups", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Green", tags: [], location: "Hall", capacity: 5 }),
  });
  assert.equal(created.status, 201);
  const group = (await created.json()) as { id: string };
  screensSchemas.eventGroupSchema.parse(group);
  assert.ok(!Object.hasOwn(group, "reached_group_ids"));
  await testDb().insert(users).values({ id: "member", displayName: "Member" });
  await testDb()
    .insert(groupMembers)
    .values({ userId: "member", groupId: group.id, joinedAt: new Date().toISOString() });
  const csv = () => app.request("/api/v1/admin/groups/export.csv", { headers });
  const original = await (await csv()).text();
  assert.ok(original.includes("member,Member,Green,"));
  for (const enabled of [false, true]) {
    const result = await app.request("/api/v1/admin/modules", {
      method: "PUT",
      headers,
      body: JSON.stringify({ module: "groups", enabled }),
    });
    assert.equal(result.status, 204);
    const download = await csv();
    assert.equal(download.status, enabled ? 200 : 404);
    if (enabled) assert.equal(await download.text(), original);
  }
  for (const path of ["groups/phrase", "connections/rule", "connections/challenge"]) {
    const result = await app.request("/api/v1/admin/" + path, {
      method: "PUT",
      headers,
      body: "{}",
    });
    assert.equal(result.status, 404, path);
  }
});

test("networking without groups only accepts the default rule", async () => {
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

test("module changes persist across app instances and protect prerequisites and assignments", async () => {
  const start = () =>
    eventApp(
      configureEvent({ available: ["groups", "relay", "networking", "answers", "hint_hunt"] }),
    );
  const app = start();
  const headers = await login(app);
  const put = (path: string, body: unknown) =>
    app.request("/api/v1/admin/" + path, { method: "PUT", headers, body: JSON.stringify(body) });
  const change = (module: string, enabled: boolean) => put("modules", { module, enabled });
  const groups = () => start().request("/api/v1/admin/groups", { headers });
  assert.equal((await groups()).status, 404);
  for (const id of ["map", "passport", "answers", "hint_hunt", "relay"])
    assert.equal((await change(id, true)).status, 400);
  assert.equal((await change("groups", true)).status, 204);
  assert.equal((await groups()).status, 200);
  assert.equal((await change("relay", true)).status, 204);
  const blocked = await change("groups", false);
  assert.equal(blocked.status, 400);
  assert.match(await blocked.text(), /Turn off relay/);
  await testDb().insert(stations).values({ id: "one", label: "Entrance", apiKeyHash: "abc" });
  assert.equal((await put("stations/one/game", { game: "relay" })).status, 200);
  const assigned = await change("relay", false);
  assert.equal(assigned.status, 400);
  assert.match(await assigned.text(), /Entrance/);
  assert.equal((await put("stations/one/game", { game: null })).status, 200);
  assert.equal((await change("relay", false)).status, 204);
  assert.equal((await put("stations/one/game", { game: "relay" })).status, 400);
  assert.equal((await change("networking", true)).status, 204);
  assert.equal((await put("connections/rule", { connect_across: "groups" })).status, 200);
  assert.equal((await change("groups", false)).status, 400);
  assert.equal((await put("connections/rule", { connect_across: "token_kinds" })).status, 200);
  assert.equal((await change("groups", false)).status, 204);
  assert.equal((await groups()).status, 404);
  assert.deepEqual(
    (
      screensSchemas.meResponseSchema.parse(
        await (await app.request("/api/v1/me", { headers })).json(),
      ) as { modules: string[] }
    ).modules,
    ["networking"],
  );
});

test("only organisers change modules, and switching off keeps the saved phrase and avatar", async () => {
  const settings = configureEvent({ available: ["avatars", "groups", "networking", "phrase"] }, [
    "avatars",
  ]);
  const app = eventApp(settings);
  const headers = await login(app);
  const path = "/api/v1/admin/modules";
  const request = {
    method: "PUT",
    headers,
    body: JSON.stringify({ module: "avatars", enabled: false }),
  };
  assert.equal((await app.request(path, { ...request, headers: {} })).status, 401);
  assert.equal((await testApp({}, settings).request(path, request)).status, 403);
  await testDb()
    .insert(eventSettings)
    .values({ id: 1, connectAcross: "token_kinds", phrase: "hello world" });
  const avatar = { character: "dress", skin: "light", hair: "blonde", suit: "ivory" };
  await testDb().update(users).set({ avatar });
  const look = async () =>
    (
      screensSchemas.meResponseSchema.parse(
        await (await eventApp(settings).request("/api/v1/me", { headers })).json(),
      ) as {
        user: { avatar: unknown };
      }
    ).user.avatar;
  assert.deepEqual(await look(), avatar);
  assert.equal((await app.request(path, request)).status, 204);
  assert.equal(await look(), null);
  assert.equal(
    (
      await app.request(path, {
        ...request,
        body: JSON.stringify({ module: "avatars", enabled: true }),
      })
    ).status,
    204,
  );
  assert.deepEqual(await look(), avatar);
  assert.equal((await testDb().select().from(eventSettings))[0]?.phrase, "hello world");
});

const colourQuestions = [
  {
    id: "colour",
    text: "Colour?",
    choices: [
      { id: "red", text: "Red" },
      { id: "blue", text: "Blue" },
    ],
  },
];

test("saved answers return after re-enabling questions, including on another instance", async () => {
  const settings = configureEvent({
    available: ["answers"],
    questions: colourQuestions,
  });
  const app = eventApp(settings);
  const other = eventApp(settings);
  const headers = await login(app);
  const change = async (enabled: boolean) =>
    assert.equal(
      (
        await app.request("/api/v1/admin/modules", {
          method: "PUT",
          headers,
          body: JSON.stringify({ module: "answers", enabled }),
        })
      ).status,
      204,
    );
  const answers = async () =>
    (
      screensSchemas.meResponseSchema.parse(
        await (await other.request("/api/v1/me", { headers })).json(),
      ) as {
        user: { answers: unknown };
      }
    ).user.answers;
  const save = () =>
    other.request("/api/v1/me", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ answers: { colour: "red" } }),
    });
  await change(true);
  assert.equal((await save()).status, 200);
  await change(false);
  assert.equal((await save()).status, 400);
  assert.deepEqual(await answers(), {});
  await change(true);
  assert.deepEqual(await answers(), { colour: "red" });
});

test("an assignment racing a disable cannot leave a disabled game on a station", async () => {
  const app = eventApp(configureEvent({ available: ["team_duels"] }, ["team_duels"]));
  const headers = await login(app);
  await testDb()
    .insert(stations)
    .values({ id: "one", label: "Entrance", apiKeyHash: "abc", game: null });
  const put = (path: string, body: unknown) =>
    app.request("/api/v1/admin/" + path, { method: "PUT", headers, body: JSON.stringify(body) });
  const [assign, disable] = await Promise.all([
    put("stations/one/game", { game: "team_duels" }),
    put("modules", { module: "team_duels", enabled: false }),
  ]);
  assert.deepEqual(
    [assign.status, disable.status],
    assign.status === 200 ? [200, 400] : [400, 204],
  );
});

test("networking hides previous results while off and restores the same rolls when enabled", async () => {
  const app = eventApp(
    configureEvent({ available: ["networking", "answers"], questions: colourQuestions }, [
      "networking",
    ]),
  );
  const headers = await login(app);
  await testDb().insert(users).values({ id: "bob", displayName: "Bob" });
  await testDb()
    .insert(connections)
    .values({
      userA: "admin",
      userB: "bob",
      kindA: "A",
      kindB: "B",
      connectedAt: "2026-01-01T00:00:00.000Z",
      matchPercent: 100,
      shared: ["colour"],
      game: "dice",
      rollA: 4,
      rollB: 6,
    });
  const results = async () => {
    const me = await app.request("/api/v1/me", { headers });
    const body = (await me.json()) as { connections: unknown[] };
    screensSchemas.meResponseSchema.parse(body);
    return body.connections;
  };
  const before = await results();
  assert.equal(before.length, 1);
  const { match, shared, kind } = before[0] as Record<string, unknown>;
  assert.deepEqual({ match, shared, kind }, { match: null, shared: null, kind: null });
  for (const enabled of [false, true]) {
    const result = await app.request("/api/v1/admin/modules", {
      method: "PUT",
      headers,
      body: JSON.stringify({ module: "networking", enabled }),
    });
    assert.equal(result.status, 204);
    assert.deepEqual(await results(), enabled ? before : []);
  }
  const restored = await app.request("/api/v1/admin/modules", {
    method: "PUT",
    headers,
    body: JSON.stringify({ module: "answers", enabled: true }),
  });
  assert.equal(restored.status, 204);
  assert.deepEqual((await results())[0], {
    ...(before[0] as object),
    match: 100,
    shared: ["colour"],
  });
});

test("a narrower catalogue cannot reactivate a saved game or bypass the group rule", async () => {
  const app = eventApp(
    configureEvent({ available: ["networking", "open_seat", "relay", "avatars"] }),
  );
  const headers = await login(app);
  await testDb()
    .insert(eventSettings)
    .values({
      id: 1,
      connectAcross: "groups",
      enabledModules: ["groups", "networking", "relay", "open_seat", "avatars"],
    });
  const me = await app.request("/api/v1/me", { headers });
  assert.deepEqual(
    (screensSchemas.meResponseSchema.parse(await me.json()) as { modules: string[] }).modules,
    ["avatars"],
  );
  const board = await app.request("/api/v1/admin/stations", { headers });
  const result = screensSchemas.eventStationBoardResponseSchema.parse(await board.json()) as {
    games: unknown[];
    modules: unknown[];
  };
  assert.deepEqual(result.modules, [{ id: "avatars", enabled: true }]);
  assert.deepEqual(result.games, [{ id: "passport", name: "Passport" }]);
});

test("plain networking ignores legacy kinds and only an event catalogue can restrict it", async () => {
  const ref = "A".repeat(43);
  const event = {
    available: ["networking", "token_kinds"] as const,
    tokenKinds: new Map([[ref, "E"]]),
  };
  const app = eventApp(configureEvent(event, ["networking"]));
  const headers = await login(app);
  await testDb()
    .insert(users)
    .values([
      { id: "bob", displayName: "Bob" },
      { id: "alice", displayName: "Alice" },
    ]);
  const meet = async (owner: string, ownerRef?: string) => {
    const response = await app.request("/geekykey/v1/meetings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + TEST_EVENT_SERVICE_KEY,
      },
      body: JSON.stringify({
        user_id: "admin",
        owner_id: owner,
        user_kind: "X",
        owner_kind: "X",
        user_token_ref: ref,
        owner_token_ref: ownerRef,
      }),
    });
    return meetingsAnswer.parse(await response.json()).status;
  };
  assert.equal(await meet("bob"), "waiting");
  const toggle = async (enabled: boolean) =>
    assert.equal(
      (
        await app.request("/api/v1/admin/modules", {
          method: "PUT",
          headers,
          body: JSON.stringify({ module: "token_kinds", enabled }),
        })
      ).status,
      204,
    );
  await toggle(true);
  assert.equal(await meet("alice"), "no_kind");
  assert.equal(await meet("alice", ref), "same_kind");
  const kind = async () => {
    const body = (await (await app.request("/api/v1/me", { headers })).json()) as {
      user: { kind: string | null };
    };
    screensSchemas.meResponseSchema.parse(body);
    return body.user.kind;
  };
  assert.equal(await kind(), "E");
  await toggle(false);
  assert.equal(await kind(), null);
  assert.equal(await meet("alice", ref), "waiting");
});

test("a map with a narrower catalogue keeps the station without advertising a disabled relay", async () => {
  const app = eventApp(configureEvent({ available: ["map"] }, ["map"]));
  const headers = await login(app);
  await testDb()
    .insert(stations)
    .values({ id: "old", label: "Entrance", game: "relay", apiKeyHash: "hash" });
  const response = await app.request("/api/v1/map", { headers });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { stations: { game: string | null }[] };
  screensSchemas.mapResponseSchema.parse(body);
  assert.equal(body.stations[0]?.game, null);
  assert.ok(!("connections" in body));
  assert.equal((await testDb().select().from(stations))[0]?.game, "relay");
});
