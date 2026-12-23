import assert from "node:assert/strict";
import { test } from "vitest";
import { tokens } from "./claims-stand-in/schema.ts";
import type { Question } from "./event/answers.ts";
import { userKinds, users } from "./event/schema.ts";
import { screensSchemas, TEST_EVENT_SERVICE_KEY, testApp, testDb } from "./test-helpers.ts";
import { answersGame } from "./games/connections/answers.ts";
import { connectionsGame } from "./games/connections/connections.ts";

const ORGANIZER = "dev-organizer-1";
const MAP_SCREEN = "map-screen-1";

const { groupBoardResponseSchema } = screensSchemas;
const { resetParticipantsResponseSchema } = screensSchemas;

const QUESTIONS: readonly Question[] = [
  {
    id: "drink",
    text: "Tea or coffee?",
    choices: [
      { id: "tea", text: "Tea" },
      { id: "coffee", text: "Coffee" },
    ],
  },
];

async function harness() {
  const answers = answersGame(QUESTIONS);
  const app = testApp(
    { MAP_SCREENS: MAP_SCREEN },
    {
      answers,
      connections: connectionsGame(answers),
    },
  );
  const people = ["alex", "bea", "chen"];
  await testDb()
    .insert(users)
    .values(
      [ORGANIZER, MAP_SCREEN, ...people].map((id) => ({
        id,
        displayName: id,
        nameSetAt: "2026-11-17T08:00:00.000Z",
      })),
    );

  /** Signs in through dev-login and returns the cookie a browser would send back. */
  const signIn = async (userId: string) => {
    const login = await app.request("/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: userId }),
    });
    assert.equal(login.status, 204);
    return login.headers.get("set-cookie")!.split(";")[0]!;
  };

  /** Sends a request as `userId`, or with a cookie already given. */
  const send = async (
    userId: string,
    method: string,
    path: string,
    body?: unknown,
    cookie?: string,
  ) => {
    cookie ??= await signIn(userId);
    return app.request(path, {
      method,
      headers: {
        Cookie: cookie,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };

  /** Answers the one question, as PATCH /api/v1/me takes it, and gives the status. */
  const answer = async (userId: string, choice: "tea" | "coffee") =>
    (await send(userId, "PATCH", "/api/v1/me", { answers: { drink: choice } })).status;

  /** One half: `userId` tapped the token of `ownerId`, with different token kinds. */
  const meet = async (userId: string, ownerId: string) => {
    const response = await app.request("/geekykey/v1/meetings", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TEST_EVENT_SERVICE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        user_id: userId,
        user_kind: userId === "alex" ? "E" : "S",
        owner_id: ownerId,
        owner_kind: ownerId === "alex" ? "E" : "S",
      }),
    });
    assert.equal(response.status, 200);
    return ((await response.json()) as { status: string }).status;
  };

  /** The organizers' board, read as the Groups screen reads it. */
  const board = async () => {
    const response = await send(ORGANIZER, "GET", "/api/v1/admin/groups");
    assert.equal(response.status, 200);
    const body: unknown = await response.json();
    groupBoardResponseSchema.parse(body);
    return body as { challenge: string };
  };

  for (const person of people) assert.equal(await answer(person, "tea"), 200);
  return { signIn, send, meet, board };
}

test("the reset keeps all claims, organizer and map accounts, and settings", async () => {
  const { signIn, send, meet, board } = await harness();
  const setting = await send(ORGANIZER, "PUT", "/api/v1/admin/connections/challenge", {
    challenge: "dice",
  });
  assert.equal(setting.status, 200);
  assert.equal(await meet("alex", "bea"), "waiting");
  assert.equal(await meet("bea", "alex"), "connected");
  const alexCookie = await signIn("alex");
  const db = testDb();
  await db.insert(tokens).values([
    { uid: "04AAAAAAAAAAA1", userId: "alex" },
    { uid: "04AAAAAAAAAAA2", userId: ORGANIZER },
  ]);
  const claims = await db.select().from(tokens).orderBy(tokens.uid);
  await db.insert(userKinds).values({ userId: ORGANIZER, kind: "E" });

  const response = await send(ORGANIZER, "POST", "/api/v1/admin/participants/reset", {
    confirm: "reset",
  });
  assert.equal(response.status, 200);
  const body: unknown = await response.json();
  resetParticipantsResponseSchema.parse(body);
  assert.deepEqual(body, { participants: 3 });

  const left = await db.select({ id: users.id }).from(users).orderBy(users.id);
  assert.deepEqual(
    left.map(({ id }) => id),
    [ORGANIZER, MAP_SCREEN],
  );
  assert.deepEqual(await db.select().from(tokens).orderBy(tokens.uid), claims);
  // The connection kept alex's and bea's kinds, which go with them.
  assert.deepEqual(await db.select({ userId: userKinds.userId }).from(userKinds), [
    { userId: ORGANIZER },
  ]);
  // Someone reset is signed out at their next request, and the settings stay.
  assert.equal((await send("alex", "GET", "/api/v1/me", undefined, alexCookie)).status, 401);
  const retained = await send(ORGANIZER, "GET", "/api/v1/me");
  screensSchemas.meResponseSchema.parse(await retained.json());
  assert.equal((await board()).challenge, "dice");
});

test("the reset needs its confirmation, and only organizers may send it", async () => {
  const { send } = await harness();
  const unconfirmed = await send(ORGANIZER, "POST", "/api/v1/admin/participants/reset", {});
  assert.equal(unconfirmed.status, 400);
  const byParticipant = await send("alex", "POST", "/api/v1/admin/participants/reset", {
    confirm: "reset",
  });
  assert.equal(byParticipant.status, 403);
  assert.equal((await testDb().select().from(users)).length, 5);
});
