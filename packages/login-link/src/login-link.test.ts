import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { eventTokenReferences, loginLinks, newLoginTransactionId } from "./index.ts";
import { loginReturnPath } from "./login-settings.ts";

const key = "e".repeat(64);
const links = loginLinks(key, "alpha");
const now = new Date("2026-12-10T00:00:00Z");
const userId = "cb0d66f9-e88a-4726-92cd-d3f037e3627d";
const transactionId = newLoginTransactionId();

test("the link carries the Portal user, audience and transaction for 60 seconds", async () => {
  const { link, expiresAt } = await links.make({ userId, name: "Ada", transactionId, now });
  const [payload] = link.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(payload!, "base64url").toString()), {
    v: 2,
    aud: "alpha",
    sub: userId,
    name: "Ada",
    jti: transactionId,
    exp: now.getTime() / 1000 + 60,
  });
  assert.deepEqual(await links.read(link, now), {
    userId,
    name: "Ada",
    jti: transactionId,
    expiresAt,
  });
  assert.equal(await links.read(link, expiresAt), null);
});

test("rejects links with the wrong audience, key or signature", async () => {
  const { link } = await links.make({ userId, name: null, transactionId, now });
  assert.equal(await loginLinks(key, "bravo").read(link, now), null);
  assert.equal(await loginLinks("f".repeat(64), "alpha").read(link, now), null);
  assert.equal(
    await links.read(
      link.replace(/^./, (first) => (first === "Y" ? "X" : "Y")),
      now,
    ),
    null,
  );
});

test("cuts names by Unicode code points", async () => {
  const { link } = await links.make({ userId, name: "📚".repeat(101), transactionId, now });
  assert.equal((await links.read(link, now))?.name, "📚".repeat(100));
});

describe("return path", () => {
  test("keeps the search and fragment of a screen path", () => {
    assert.equal(loginReturnPath.parse("/passport?stamp=1#latest"), "/passport?stamp=1#latest");
  });

  test("rejects external destinations and loops into authentication", () => {
    for (const path of [
      "https://example.test",
      "//example.test",
      "/%2fexample.test",
      "/\\example.test",
      "/%0a",
      "/login",
      "/../auth/login",
      "/api/v1/me",
    ]) {
      assert.equal(loginReturnPath.safeParse(path).success, false, path);
    }
  });
});

test("kind and join intent require a signed token launch", async () => {
  const launch = newLoginTransactionId();
  const user = { userId, name: null, transactionId, now, kind: "E", joinGroup: true as const };
  const plain = await links.make(user);
  assert.equal(await links.read(plain.link, now), null);

  const signed = await links.make({ ...user, launch });
  const opened = await links.read(signed.link, now);
  assert.equal(opened?.launch, launch);
  assert.equal(opened?.kind, "E");
  assert.equal(opened?.joinGroup, true);
});

test("owned token references belong to one event and survive login", async () => {
  const uid = "04AABBCC112233";
  const ref = await eventTokenReferences(key, "alpha")(uid);
  assert.notEqual(ref, await eventTokenReferences(key, "beta")(uid));
  assert.match(ref, /^[A-Za-z0-9_-]{43}$/);
  const { link } = await links.make({
    userId,
    name: null,
    transactionId,
    now,
    launch: newLoginTransactionId(),
    tokenRef: ref,
  });
  assert.equal((await links.read(link, now))?.tokenRef, ref);
});
