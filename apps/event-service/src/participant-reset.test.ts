import assert from "node:assert/strict";
import { newLoginTransactionId } from "@geekykey/login-link";
import { eq } from "drizzle-orm";
import { test } from "vitest";
import { tokens } from "./claims-stand-in/schema.ts";
import { lockAllocation } from "./event/groups.ts";
import { users } from "./event/schema.ts";
import { resetParticipants } from "./participant-reset.ts";
import { anotherTestDb, setupFixture } from "./test-helpers.ts";

const other = anotherTestDb();

test("reset preserves a volunteer promoted after the reset snapshot, including their token", async () => {
  const { db, userId, uid } = await setupFixture();
  const hackathon = "11111111-1111-4111-8111-111111111111";
  await db.transaction(async (tx) => {
    // Start the reset's snapshot before the other instance commits its promotion.
    const [before] = await tx.select().from(users).where(eq(users.id, userId));
    assert.equal(before?.permissions, null);
    await other.transaction(async (promotion) => {
      await lockAllocation(promotion);
      await promotion
        .update(users)
        .set({
          permissions: {
            hackathon_id: hackathon,
            grant: newLoginTransactionId(),
            organizer_role: "Volunteer",
            checked_at: 1000,
            expires_at: 61000,
          },
        })
        .where(eq(users.id, userId));
    });
    const result = await resetParticipants(tx, {
      roles: { hackathon, resolve: async () => null },
      organizers: new Set(),
      mapScreens: new Set(),
    });
    assert.equal(result.participants, 0);
  });
  const [staff] = await db.select().from(users).where(eq(users.id, userId));
  assert.equal(staff?.permissions?.organizer_role, "Volunteer");
  const [token] = await db.select().from(tokens).where(eq(tokens.uid, uid));
  assert.equal(token?.userId, userId);
});
