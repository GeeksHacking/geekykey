import { eq } from "drizzle-orm";
import { answersGame } from "../connections/answers.ts";
import { answers } from "../connections/schema.ts";
import { hintHuntGame, type Schedule } from "./hint-hunt.ts";
import type { Question } from "../../event/answers.ts";

const questions: Question[] = Array.from({ length: 5 }, (_, i) => ({
  id: `q${i + 1}`,
  text: `Full question ${i + 1}?`,
  choices: [
    { id: "a", text: "Full choice A" },
    { id: "b", text: "Full choice B" },
  ],
}));
import assert from "node:assert/strict";
import {
  stationMessageRequest,
  stationWakeRequest,
  stationsAnswer,
  tapsAnswer,
} from "@geekshacking/handoff";
import { test } from "vitest";
import { stations, users, participantGroups, groupMembers } from "../../event/schema.ts";
import {
  fakeClock,
  screensSchemas,
  testApp,
  testDb,
  TEST_EVENT_SERVICE_KEY,
} from "../../test-helpers.ts";

test("an organizer assigns hint hunt and the station board lists it last", async () => {
  const db = testDb();
  await db.insert(users).values({ id: "organizer", displayName: "Organizer" });
  await db.insert(stations).values({ id: "A", label: "A", apiKeyHash: "a".repeat(64) });
  const app = testApp({ ORGANIZERS: "organizer" });
  const login = await app.request("/auth/dev-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: "organizer" }),
  });
  const Cookie = login.headers.get("Set-Cookie")!.split(";")[0]!;
  const assigned = await app.request("/api/v1/admin/stations/A/game", {
    method: "PUT",
    headers: { Cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ game: "hint_hunt" }),
  });
  assert.equal(assigned.status, 200);
  screensSchemas.stationResponseSchema.parse(await assigned.json());
  const board = await app.request("/api/v1/admin/stations", { headers: { Cookie } });
  const body = (await board.json()) as { games: { id: string; name: string }[] };
  screensSchemas.eventStationBoardResponseSchema.parse(body);
  assert.deepEqual(body.games.at(-1), { id: "hint_hunt", name: "Hint hunt" });
  const registered = await app.request("/geekykey/v1/stations", {
    headers: { Authorization: `Bearer ${TEST_EVENT_SERVICE_KEY}` },
  });
  assert.deepEqual(stationsAnswer.parse(await registered.json()).stations[0]!.idle_lines, [
    "Hint hunt",
    "Tap to join",
  ]);
});

async function harness(
  options: {
    pickTarget?: (ids: readonly string[]) => string;
    rules?: Parameters<typeof hintHuntGame>[0]["rules"];
    questions?: Question[];
    schedule?: Schedule;
    rollback?: boolean;
    wakeSend?: () => Promise<void>;
  } = {},
) {
  const clock = fakeClock("2026-11-16T08:00:00.000Z");
  const db = testDb();
  await db
    .insert(stations)
    .values({ id: "A", label: "A", game: "hint_hunt", apiKeyHash: "a".repeat(64) });
  await db.insert(participantGroups).values([
    { id: "g1", name: "One", tags: [], createdAt: clock.now().toISOString() },
    { id: "g2", name: "Two", tags: [], createdAt: clock.now().toISOString() },
  ]);
  for (const [i, id] of ["player-one", "player-two", "player-three", "outsider"].entries()) {
    await db.insert(users).values({ id, displayName: `Secret name ${i}` });
    await db
      .insert(groupMembers)
      .values({ userId: id, groupId: i === 0 ? "g1" : "g2", joinedAt: clock.now().toISOString() });
  }
  const messages: import("@geekshacking/handoff").StationMessageRequest[] = [];
  const wakes: import("@geekshacking/handoff").StationWakeRequest[] = [];
  const scheduled: { work: () => Promise<void>; at: number }[] = [];
  const gameAnswers = answersGame(options.questions ?? questions);
  const app = testApp(
    { ORGANIZERS: "organizer", MAP_SCREENS: "map", GEEKYKEY_SERVICE_URL: "https://key.example" },
    {
      now: clock.now,
      answers: gameAnswers,
      send: async (input, init) => {
        if (String(input).endsWith("/station-wakes")) {
          wakes.push(stationWakeRequest.parse(JSON.parse(String(init?.body))));
          await options.wakeSend?.();
          return Response.json({ scheduled: true }, { status: 202 });
        }
        messages.push(stationMessageRequest.parse(JSON.parse(String(init?.body))));
        return Response.json({ delivered: false });
      },
      games: (deps) => {
        const game = hintHuntGame({
          ...deps,
          ...options,
          pickTarget: options.pickTarget ?? ((ids) => ids[0]!),
          schedule:
            options.schedule ??
            ((work, delay) => scheduled.push({ work, at: clock.now().getTime() + delay })),
        });
        return [
          {
            game: options.rollback
              ? {
                  ...game,
                  lines: async () => {
                    throw new Error("Rollback probe");
                  },
                }
              : game,
            stations: "chosen",
            name: "Hint hunt",
          },
        ];
      },
    },
  );
  async function tap(user = "player-one", station = "A", clientId: string = crypto.randomUUID()) {
    const res = await app.request("/geekykey/v1/taps", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TEST_EVENT_SERVICE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        station_id: station,
        taps: [{ client_tap_id: clientId, user_id: user, tapped_at: null }],
      }),
    });
    assert.equal(res.status, 200);
    return tapsAnswer.parse(await res.json()).results[0]!;
  }
  async function cookie(id = "map") {
    await db.insert(users).values({ id, displayName: id }).onDuplicateKeyUpdate({ set: { id } });
    const res = await app.request("/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: id }),
    });
    return res.headers.get("Set-Cookie")!.split(";")[0]!;
  }
  async function map() {
    const res = await app.request("/api/v1/map/hint-hunt", { headers: { Cookie: await cookie() } });
    assert.equal(res.status, 200);
    return (await res.json()) as {
      hint_hunt: import("../../event/hint-hunt.ts").HintHuntMapState | null;
    };
  }
  async function answer(userId: string, choices: Record<string, string>, fixed = true) {
    await db
      .insert(answers)
      .values({ userId, choices, fixedAt: fixed ? clock.now().toISOString() : null })
      .onDuplicateKeyUpdate({
        set: { choices, fixedAt: fixed ? clock.now().toISOString() : null },
      });
  }
  async function joinThree() {
    for (const id of ["player-one", "player-two", "player-three"]) await tap(id);
  }
  return { clock, db, app, tap, cookie, map, messages, wakes, scheduled, answer, joinThree };
}

test("the first tap opens a join window and repeat taps and people without groups are held back", async () => {
  const h = await harness();
  const first = await h.tap();
  assert.equal(first.status, "accepted");
  assert.deepEqual(first.lines, ["Hint hunt", "1 in, 30s left"]);
  assert.deepEqual(first.countdown, {
    seconds: 30,
    lines: ["Hint hunt", "1 in, {s}s left"],
    ending: ["Hints coming", ""],
  });
  h.clock.advanceSeconds(2);
  const repeat = await h.tap();
  assert.equal(repeat.status, "cooldown");
  assert.deepEqual(repeat.lines, ["Already in", "1 in, 28s left"]);
  assert.equal(repeat.countdown!.seconds, 28);
  const noGroup = await h.tap("no-group");
  assert.equal(noGroup.status, "cooldown");
  assert.deepEqual(noGroup.lines, ["Join a group", "on your phone"]);
  assert.equal((await h.tap("player-two")).status, "accepted");
});

test("a round without three players from two groups ends when the map polls", async () => {
  const h = await harness();
  await h.tap();
  h.clock.advanceSeconds(30);
  const round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.equal(round.ended_how, "too_few");
  assert.equal(round.ended_at, "2026-11-16T08:00:30.000Z");
  assert.deepEqual(h.messages.at(-1)!.lines, ["Need 3 players", "from 2 groups"]);
  assert.equal(round.started_at, null);
  assert.deepEqual(round.hints, []);
});

test("hints narrow greedily with list order breaking ties and appear according to time", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a", q2: "b", q3: "a", q4: "b", q5: "a" });
  await h.answer("player-two", { q1: "b", q2: "b", q3: "a", q4: "a", q5: "a" });
  await h.answer("player-three", { q1: "b", q2: "b", q3: "b", q4: "b", q5: "a" });
  await h.joinThree();
  h.clock.advanceSeconds(29.999);
  assert.deepEqual((await h.map()).hint_hunt!.rounds[0]!.hints, []);
  h.clock.advanceSeconds(0.001);
  let round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.equal(round.started_at, "2026-11-16T08:00:30.000Z");
  assert.deepEqual(round.hints, [
    { question: "Full question 2?", choice: "Full choice B", short: "Q2B" },
  ]);
  assert.equal(round.next_hint_at, "2026-11-16T08:00:40.000Z");
  assert.equal(round.ends_at, null);
  h.clock.advanceSeconds(10);
  assert.deepEqual(
    (await h.map()).hint_hunt!.rounds[0]!.hints.map((hint) => hint.short),
    ["Q2B", "Q5A"],
  );
  h.clock.advanceSeconds(20);
  round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.deepEqual(
    round.hints.map((hint) => hint.short),
    ["Q2B", "Q5A", "Q3A", "Q1A"],
  );
  assert.equal(round.next_hint_at, null);
  assert.equal(round.ends_at, "2026-11-16T08:01:10.000Z");
});

for (const winner of ["player-one", "player-two"]) {
  test(`a matching ${winner} wins whether or not they were picked`, async () => {
    const h = await harness();
    await h.answer("player-one", { q1: "a", q2: "b" });
    await h.answer("player-two", { q1: "a", q2: "b" });
    await h.answer("player-three", { q1: "b", q2: "a" });
    await h.joinThree();
    h.clock.advanceSeconds(40);
    const won = await h.tap(winner);
    assert.equal(won.status, "accepted");
    assert.deepEqual(won.lines, ["Found a match!", "Round won"]);
    assert.equal(won.complete, true);
    assert.equal((await h.map()).hint_hunt!.rounds[0]!.ended_how, "won");
    h.clock.advanceSeconds(20);
    assert.deepEqual(
      (await h.map()).hint_hunt!.rounds[0]!.hints.map((hint) => hint.short),
      ["Q1A", "Q2B"],
    );
  });
}

test("three misses use the shared tries and a non-player costs none", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a", q2: "b", q3: "a" });
  await h.answer("player-two", { q1: "b", q2: "a" });
  await h.answer("player-three", { q1: "b", q2: "a" });
  await h.joinThree();
  h.clock.advanceSeconds(40);
  const outsider = await h.tap("outsider");
  assert.equal(outsider.status, "cooldown");
  assert.deepEqual(outsider.lines, ["Round running", "Join next one"]);
  assert.equal(outsider.countdown!.seconds, 10);
  assert.equal((await h.map()).hint_hunt!.rounds[0]!.tries_left, 3);
  for (const [secondLine, left] of [
    ["No! 2 tries left", 2],
    ["No! 1 try left", 1],
  ] as const) {
    const miss = await h.tap("player-two");
    assert.equal(miss.status, "cooldown");
    assert.deepEqual(miss.lines, ["Q1A Q2B", secondLine]);
    assert.deepEqual(miss.countdown, {
      seconds: 10,
      lines: ["Q1A Q2B", secondLine],
      ending: ["Q1A Q2B", "Next hint..."],
    });
    assert.equal((await h.map()).hint_hunt!.rounds[0]!.tries_left, left);
  }
  const lost = await h.tap("player-three");
  assert.deepEqual(lost.lines, ["No match", "Round lost"]);
  assert.equal(lost.complete, undefined);
  const round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.equal(round.tries_left, 0);
  assert.equal(round.ended_how, "lost_tries");
});

// The station drops a countdown from a station message when a tap is answered, never one from an
// earlier tap. A miss's countdown would come back after the result's 2 seconds, so the result
// brings its own, ending on its own lines (BAC-208).
for (const { ending, misses, resultTapper, lines } of [
  {
    ending: "a win",
    misses: 1,
    resultTapper: "player-one",
    lines: ["Found a match!", "Round won"],
  },
  {
    ending: "a third miss",
    misses: 2,
    resultTapper: "player-three",
    lines: ["No match", "Round lost"],
  },
]) {
  test(`${ending} straight after a miss replaces the miss's countdown with its own lines`, async () => {
    const h = await harness();
    await h.answer("player-one", { q1: "a" });
    await h.answer("player-two", { q1: "b" });
    await h.answer("player-three", { q1: "b" });
    await h.joinThree();
    h.clock.advanceSeconds(30);
    for (let i = 0; i < misses; i++) assert.ok((await h.tap("player-two")).countdown);
    const result = await h.tap(resultTapper);
    assert.deepEqual(result.lines, lines);
    assert.deepEqual(result.countdown, { seconds: 2, lines, ending: lines });
  });
}

// The first hint is the target's most widely shared answer, so HAR-55's rounds were won by the
// first tap after it. A guess waits for the second hint, or the only one (BAC-208).
test("a tap before the second hint shows the hint screen and neither wins nor costs a try", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a", q2: "b" });
  await h.answer("player-two", { q1: "a", q2: "b" });
  await h.answer("player-three", { q1: "b", q2: "a" });
  await h.joinThree();
  h.clock.advanceSeconds(30);
  for (const early of ["player-two", "player-three"]) {
    const tap = await h.tap(early);
    assert.equal(tap.status, "cooldown");
    assert.deepEqual(tap.lines, ["Q1A", "Next hint 10s"]);
    assert.deepEqual(tap.countdown, {
      seconds: 10,
      lines: ["Q1A", "Next hint {s}s"],
      ending: ["Q1A", "Next hint..."],
    });
  }
  let round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.equal(round.tries_left, 3);
  assert.equal(round.ended_how, null);
  h.clock.advanceSeconds(10);
  assert.deepEqual((await h.tap("player-three")).lines, ["Q1A Q2B", "No! 2 tries left"]);
  assert.equal((await h.tap("player-two")).status, "accepted");
  round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.equal(round.ended_how, "won");
});

test("the last hint counts down to a timed loss and the next tap opens another round", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a" });
  await h.joinThree();
  h.clock.advanceSeconds(30);
  let round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.equal(round.next_hint_at, null);
  assert.equal(round.ends_at, "2026-11-16T08:00:40.000Z");
  assert.deepEqual(h.messages.at(-1)!.countdown, {
    seconds: 10,
    lines: ["Q1A", "Last! {s}s left"],
    ending: ["Time's up", "Round lost"],
  });
  h.clock.advanceSeconds(9.999);
  assert.equal((await h.map()).hint_hunt!.rounds[0]!.ended_at, null);
  h.clock.advanceSeconds(0.001);
  round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.equal(round.ended_how, "lost_time");
  assert.equal(round.ended_at, "2026-11-16T08:00:40.000Z");
  const next = await h.tap();
  assert.deepEqual(next.lines, ["Hint hunt", "1 in, 30s left"]);
  assert.equal((await h.map()).hint_hunt!.rounds[0]!.opened_at, "2026-11-16T08:00:40.000Z");
});

test("the map's answer, station screens and station messages contain no player's identity", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a" });
  const screens = [];
  screens.push(await h.tap(), await h.tap("player-two"), await h.tap("player-three"));
  h.clock.advanceSeconds(30);
  const map = await h.map();
  screens.push(await h.tap("player-one"));
  const serialized = JSON.stringify({ map, screens, messages: h.messages });
  for (const id of ["player-one", "player-two", "player-three", "outsider"])
    assert.ok(!serialized.includes(id));
  assert.ok(!serialized.includes("Secret name"));
});

// A connection fixes answers, and HAR-55's first rounds ended with no target because nobody who
// tapped in had connected yet. Answers fixed or not now both count (BAC-208).
test("joined players with current answers can be picked, fixed or not, and outsiders can't", async () => {
  const choices: string[][] = [];
  const h = await harness({
    pickTarget: (ids) => {
      choices.push([...ids]);
      return ids[0]!;
    },
  });
  await h.answer("player-one", { q1: "a" }, false);
  await h.answer("player-two", { q1: "b" });
  await h.answer("player-three", { retired: "a" });
  await h.answer("outsider", { q1: "b" });
  await h.joinThree();
  h.clock.advanceSeconds(30);
  assert.deepEqual((await h.map()).hint_hunt!.rounds[0]!.hints, [
    { question: "Full question 1?", choice: "Full choice A", short: "Q1A" },
  ]);
  assert.deepEqual(choices, [["player-one", "player-two"]]);
});

test("a round whose players haven't connected picks a target and an unfixed guess that matches wins", async () => {
  const h = await harness({ pickTarget: () => "player-three" });
  await h.answer("player-one", { q1: "a" }, false);
  await h.answer("player-two", { q1: "b" }, false);
  await h.answer("player-three", { q1: "a" }, false);
  await h.joinThree();
  h.clock.advanceSeconds(30);
  assert.deepEqual(
    (await h.map()).hint_hunt!.rounds[0]!.hints.map((hint) => hint.short),
    ["Q1A"],
  );
  assert.deepEqual((await h.tap("player-two")).lines, ["Q1A", "No! 2 tries left"]);
  const won = await h.tap("player-one");
  assert.equal(won.status, "accepted");
  assert.deepEqual(won.lines, ["Found a match!", "Round won"]);
});

test("a round where no player who tapped in has answered ends with no target", async () => {
  const h = await harness();
  await h.answer("outsider", { q1: "b" });
  await h.answer("player-one", { retired: "a" }, false);
  await h.joinThree();
  h.clock.advanceSeconds(30);
  const round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.equal(round.ended_how, "no_target");
  assert.deepEqual(round.hints, []);
  assert.deepEqual(h.messages.at(-1)!.lines, ["No answers yet", "Round over"]);
});

test("three players from one group still end with the minimum-player message", async () => {
  const h = await harness();
  await h.db.update(groupMembers).set({ groupId: "g1" });
  await h.joinThree();
  h.clock.advanceSeconds(30);
  assert.equal((await h.map()).hint_hunt!.rounds[0]!.ended_how, "too_few");
  assert.deepEqual(h.messages.at(-1)!.lines, ["Need 3 players", "from 2 groups"]);
  await h.map();
  assert.equal(h.messages.length, 1);
});

test("timers and concurrent map polls announce each hint once even when delivery is dropped", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a", q2: "b", q3: "a", q4: "b", q5: "a" });
  await h.joinThree();
  assert.equal(h.scheduled.length, 1);
  assert.equal(h.scheduled[0]!.at, Date.parse("2026-11-16T08:00:30.000Z"));
  h.clock.advanceSeconds(30);
  await Promise.all([h.scheduled[0]!.work(), h.map(), h.map()]);
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0]!.beep, true);
  assert.deepEqual(h.messages[0]!.lines, ["Q1A", "Next hint 10s"]);
  assert.equal(h.scheduled.length, 5);
  for (let i = 1; i < 4; i++) {
    h.clock.advanceSeconds(10);
    const job = h.scheduled.find((job) => job.at === h.clock.now().getTime())!;
    await Promise.all([job.work(), h.map(), job.work()]);
    assert.equal(h.messages.length, i + 1);
    assert.equal(h.messages.at(-1)!.beep, true);
  }
  assert.deepEqual(h.messages.at(-1)!.lines, ["Q1A Q2B Q3A Q4B", "Last! 10s left"]);
  assert.equal(h.messages.at(-1)!.countdown!.seconds, 10);
});

test("the join timer sends the too-few line without a tap or map poll", async () => {
  const h = await harness();
  await h.tap();
  h.clock.advanceSeconds(30);
  await h.scheduled[0]!.work();
  assert.deepEqual(
    h.messages.map((message) => message.lines),
    [["Need 3 players", "from 2 groups"]],
  );
});

test("the hint hunt poll authenticates readers and has its own ninety requests", async () => {
  const h = await harness();
  const path = "/api/v1/map/hint-hunt";
  assert.equal((await h.app.request(path)).status, 401);
  assert.equal(
    (await h.app.request(path, { headers: { Cookie: await h.cookie("participant") } })).status,
    403,
  );
  const headers = { Cookie: await h.cookie() };
  for (let i = 0; i < 90; i++) assert.equal((await h.app.request(path, { headers })).status, 200);
  const over = await h.app.request(path, { headers });
  assert.equal(over.status, 429);
  assert.equal(over.headers.get("Retry-After"), "60");
  for (let i = 0; i < 60; i++)
    assert.equal((await h.app.request("/api/v1/map", { headers })).status, 200);
  assert.equal((await h.app.request("/api/v1/map", { headers })).status, 429);
  assert.equal(
    (await h.app.request(path, { headers: { Cookie: await h.cookie("organizer") } })).status,
    200,
  );
  h.clock.advanceSeconds(60);
  assert.equal((await h.app.request(path, { headers })).status, 200);
  const noGame = testApp({ MAP_SCREENS: "map" }, { games: () => [] });
  const absent = await noGame.request(path, { headers });
  assert.equal(absent.status, 200);
  assert.deepEqual(await absent.json(), { hint_hunt: null });
});

test("a hint hunt win earns no points stamps or connections and adds no identities to me", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a" });
  await h.joinThree();
  h.clock.advanceSeconds(30);
  await h.tap();
  const res = await h.app.request("/api/v1/me", {
    headers: { Cookie: await h.cookie("player-two") },
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { points: number; stamps: unknown[]; connections: unknown[] };
  screensSchemas.meResponseSchema.parse(body);
  assert.equal(body.points, 0);
  assert.deepEqual(body.stamps, []);
  assert.deepEqual(body.connections, []);
  assert.ok(!JSON.stringify(body).includes("player-one"));
  assert.ok(!JSON.stringify(body).includes("Secret name 0"));
});

test("the map shows only the latest round at each enabled station in station creation order", async () => {
  const h = await harness();
  await h.db.insert(stations).values(
    ["B", "C"].map((id) => ({
      id,
      label: id,
      game: "hint_hunt",
      apiKeyHash: id.toLowerCase().repeat(64),
      createdAt: "2026-11-15T08:00:00.000Z",
    })),
  );
  assert.deepEqual(await h.map(), { hint_hunt: { rounds: [] } });
  await h.tap();
  await h.tap("player-two", "B");
  assert.deepEqual(await h.map(), {
    hint_hunt: {
      rounds: [
        {
          station_id: "B",
          opened_at: "2026-11-16T08:00:00.000Z",
          joining_until: "2026-11-16T08:00:30.000Z",
          players: 1,
          started_at: null,
          hints: [],
          tries_left: 3,
          next_hint_at: null,
          ends_at: null,
          ended_at: null,
          ended_how: null,
        },
        {
          station_id: "A",
          opened_at: "2026-11-16T08:00:00.000Z",
          joining_until: "2026-11-16T08:00:30.000Z",
          players: 1,
          started_at: null,
          hints: [],
          tries_left: 3,
          next_hint_at: null,
          ends_at: null,
          ended_at: null,
          ended_how: null,
        },
      ],
    },
  });
  await h.db
    .update(stations)
    .set({ disabledAt: h.clock.now().toISOString() })
    .where(eq(stations.id, "B"));
  assert.deepEqual(
    (await h.map()).hint_hunt!.rounds.map((round) => round.station_id),
    ["A"],
  );
  await h.db.update(stations).set({ game: "relay" }).where(eq(stations.id, "A"));
  assert.deepEqual(await h.map(), { hint_hunt: { rounds: [] } });
});

test("stored hints survive changed answers and a guess uses the player's current answers", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a", q2: "b" });
  await h.answer("player-two", { q1: "a", q2: "b" });
  await h.joinThree();
  h.clock.advanceSeconds(30);
  await h.map();
  await h.answer("player-one", { q1: "b", q2: "a" });
  h.clock.advanceSeconds(10);
  assert.deepEqual((await h.tap()).lines, ["Q1A Q2B", "No! 2 tries left"]);
  assert.deepEqual(
    (await h.map()).hint_hunt!.rounds[0]!.hints.map((hint) => hint.short),
    ["Q1A", "Q2B"],
  );
  assert.equal((await h.tap("player-two")).complete, true);
});

test("an overdue round ends from its stored times when the next tap arrives, with no message over the new round", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a" });
  await h.joinThree();
  h.clock.advanceSeconds(100);
  const next = await h.tap();
  assert.deepEqual(next.lines, ["Hint hunt", "1 in, 30s left"]);
  assert.equal((await h.map()).hint_hunt!.rounds[0]!.opened_at, "2026-11-16T08:01:40.000Z");
  assert.deepEqual(h.messages, []);
});

test("a repeated hand-off tap neither joins twice nor takes another try", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a" });
  await h.tap("player-one", "A", "joined-once");
  assert.deepEqual(await h.tap("player-one", "A", "joined-once"), {
    client_tap_id: "joined-once",
    status: "duplicate",
  });
  await h.tap("player-two");
  await h.tap("player-three");
  h.clock.advanceSeconds(30);
  await h.tap("player-two", "A", "miss-once");
  assert.deepEqual(await h.tap("player-two", "A", "miss-once"), {
    client_tap_id: "miss-once",
    status: "duplicate",
  });
  const round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.equal(round.players, 3);
  assert.equal(round.tries_left, 2);
  // A tap leaves the first hint's message to the poll, which sends it once.
  assert.equal(h.messages.length, 1);
});

test("overridden rules change both deadlines and counts and countdowns round up", async () => {
  const h = await harness({
    rules: {
      joinMs: 1500,
      hintEveryMs: 1500,
      maxHints: 2,
      afterLastHintMs: 2500,
      tries: 2,
      minPlayers: 2,
      minGroups: 1,
    },
  });
  await h.answer("player-one", { q1: "a", q2: "a", q3: "a" });
  assert.equal((await h.tap()).countdown!.seconds, 2);
  await h.tap("player-two");
  h.clock.advanceSeconds(1.5);
  assert.equal((await h.map()).hint_hunt!.rounds[0]!.tries_left, 2);
  h.clock.advanceSeconds(1.5);
  const round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.equal(round.hints.length, 2);
  assert.equal(round.ends_at, "2026-11-16T08:00:05.500Z");
  const miss = await h.tap("player-two");
  assert.equal(miss.countdown!.seconds, 3);
  assert.deepEqual(miss.lines, ["Q1A Q2A", "No! 1 try left"]);
  assert.deepEqual((await h.tap("player-two")).lines, ["No match", "Round lost"]);
});

test("short hints drop their Qs when double-digit question numbers would overflow the screen", async () => {
  const longer = Array.from({ length: 12 }, (_, i) => ({ ...questions[0]!, id: `q${i + 1}` }));
  const h = await harness({ questions: longer });
  await h.answer("player-one", { q9: "a", q10: "a", q11: "a", q12: "a" });
  await h.joinThree();
  h.clock.advanceSeconds(60);
  const round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.deepEqual(
    round.hints.map((hint) => hint.short),
    ["Q9A", "Q10A", "Q11A", "Q12A"],
  );
  assert.deepEqual(h.messages.at(-1)!.lines, ["9A 10A 11A 12A", "Last! 10s left"]);
});

test("a rolled-back ingest leaves no round no message and no scheduled callback", async () => {
  const h = await harness({ rollback: true });
  const response = await h.app.request("/geekykey/v1/taps", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TEST_EVENT_SERVICE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      station_id: "A",
      taps: [{ client_tap_id: "rollback", user_id: "player-one", tapped_at: null }],
    }),
  });
  assert.equal(response.status, 500);
  assert.deepEqual(await h.map(), { hint_hunt: { rounds: [] } });
  assert.deepEqual(h.scheduled, []);
  assert.deepEqual(h.wakes, []);
  assert.deepEqual(h.messages, []);
});

test("a tap received before a poll started the round costs no try and wins nothing", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a" });
  await h.answer("player-two", { q1: "b" });
  await h.joinThree();
  h.clock.advanceSeconds(30);
  await h.map();
  // The ingest's time was taken before it waited behind the poll for the station's lock.
  h.clock.advanceSeconds(-0.001);
  const late = await h.tap("player-two");
  assert.equal(late.status, "cooldown");
  assert.deepEqual(late.lines, ["Q1A", "Last! 10s left"]);
  const round = (await h.map()).hint_hunt!.rounds[0]!;
  assert.equal(round.ended_how, null);
  assert.equal(round.tries_left, 3);
});

test("a winning tap that brings a hint due sends no message to show over its win", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a" });
  await h.answer("player-two", { q1: "a" });
  await h.joinThree();
  h.clock.advanceSeconds(30);
  const won = await h.tap("player-two");
  assert.deepEqual(won.lines, ["Found a match!", "Round won"]);
  assert.equal(won.complete, true);
  await h.map();
  assert.deepEqual(h.messages, []);
  assert.equal((await h.map()).hint_hunt!.rounds[0]!.ended_how, "won");
});

test("a tap at a hint's time leaves its message and beep to the next poll", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a", q2: "b" });
  await h.joinThree();
  h.clock.advanceSeconds(30);
  await h.map();
  h.clock.advanceSeconds(10);
  assert.deepEqual((await h.tap("outsider")).lines, ["Round running", "Join next one"]);
  await h.map();
  assert.equal(h.messages.length, 2);
  assert.deepEqual(h.messages[1]!.lines, ["Q1A Q2B", "Last! 10s left"]);
  assert.equal(h.messages[1]!.beep, true);
});

test("each scheduled hint hunt step requests a durable wake for its station", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a", q2: "a", q3: "a", q4: "a" });
  await h.joinThree();
  assert.deepEqual(h.wakes, [{ station_id: "A", at: "2026-11-16T08:00:30.250Z" }]);
  h.clock.advanceSeconds(30);
  await h.scheduled[0]!.work();
  assert.deepEqual(
    h.wakes,
    [30, 40, 50, 60, 70].map((seconds) => ({
      station_id: "A",
      at: new Date(Date.parse("2026-11-16T08:00:00.250Z") + seconds * 1000).toISOString(),
    })),
  );
});

test("a step already due when its round starts late still requests a wake", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a", q2: "a", q3: "a", q4: "a" });
  await h.joinThree();
  // Nothing advanced the round on time: the first poll comes 15 seconds after tapping in ended,
  // when the second hint is already due.
  h.clock.advanceSeconds(45);
  await h.map();
  assert.deepEqual(
    h.wakes.map(({ at }) => at),
    [30, 40, 50, 60, 70].map((seconds) =>
      new Date(Date.parse("2026-11-16T08:00:00.250Z") + seconds * 1000).toISOString(),
    ),
  );
});

test("a hand-off wake requires the service key and sends a due message once", async () => {
  const h = await harness();
  await h.joinThree();
  h.clock.advanceSeconds(30);
  const wake = (key?: string, body: unknown = { station_id: "A" }) =>
    h.app.request("/geekykey/v1/wake", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(body),
    });
  for (const key of [undefined, "wrong"]) {
    const res = await wake(key);
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "invalid_event_service_key" });
  }
  assert.deepEqual(h.messages, []);
  assert.equal((await wake(TEST_EVENT_SERVICE_KEY, {})).status, 400);
  assert.equal((await wake(TEST_EVENT_SERVICE_KEY, { station_id: "unknown" })).status, 400);
  assert.equal((await wake(TEST_EVENT_SERVICE_KEY)).status, 204);
  assert.deepEqual(h.messages, [{ station_id: "A", lines: ["No answers yet", "Round over"] }]);
  assert.equal((await wake(TEST_EVENT_SERVICE_KEY)).status, 204);
  assert.equal(h.messages.length, 1);
});

test("the opening tap keeps CPU until its durable wake is registered after commit", async () => {
  let started!: () => void;
  const sending = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release!: () => void;
  const registered = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await harness({
    wakeSend: async () => {
      started();
      await registered;
    },
  });
  let replied = false;
  const tap = h.tap().then((answer) => {
    replied = true;
    return answer;
  });
  await sending;
  await Promise.race([tap, new Promise<void>((resolve) => setTimeout(resolve, 100))]);
  try {
    assert.equal(replied, false);
  } finally {
    release();
    await tap;
  }
});

test("wake callbacks advance hints once without a poll or local timer", async () => {
  const h = await harness();
  await h.answer("player-one", { q1: "a", q2: "a" });
  await h.joinThree();
  const wake = () =>
    h.app.request("/geekykey/v1/wake", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TEST_EVENT_SERVICE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ station_id: "A" }),
    });
  for (const seconds of [30, 10, 10]) {
    h.clock.advanceSeconds(seconds);
    assert.equal((await wake()).status, 204);
    const count = h.messages.length;
    assert.equal((await wake()).status, 204);
    assert.equal(h.messages.length, count);
  }
  assert.deepEqual(
    h.messages.map((message) => message.lines),
    [
      ["Q1A", "Next hint 10s"],
      ["Q1A Q2A", "Last! 10s left"],
      ["Time's up", "Round lost"],
    ],
  );
});

test("a failed wake leaves the tap and the existing timer path working", async () => {
  const h = await harness({
    wakeSend: async () => {
      throw new Error("Network failure");
    },
  });
  assert.equal((await h.tap()).status, "accepted");
  assert.equal(h.scheduled.length, 1);
  h.clock.advanceSeconds(30);
  await h.scheduled[0]!.work();
  assert.deepEqual(h.messages, [{ station_id: "A", lines: ["Need 3 players", "from 2 groups"] }]);
});
