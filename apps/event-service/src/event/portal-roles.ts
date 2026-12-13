import { roleGrant, ROLE_CHECK_MS, type RoleGrant } from "@geekykey/login-link";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Db } from "../db/pool.ts";
import type { Tx } from "./games.ts";
import { lockAllocation } from "./groups.ts";
import { groupMembers, users } from "./schema.ts";
import type { Role, SessionOptions } from "./session-auth.ts";

export function eventRole(grant: RoleGrant): Role {
  switch (grant.organizer_role) {
    case "Admin":
      return "organizer";
    case "Volunteer":
      return "volunteer";
    case null:
      return "participant";
  }
}

export function fresh(grant: RoleGrant, now: number) {
  return (
    grant.checked_at <= now && now < Math.min(grant.expires_at, grant.checked_at + ROLE_CHECK_MS)
  );
}

const responseSchema = roleGrant.extend({ sub: z.string() });

export function portalRoles(
  config: Config,
  send: typeof fetch = fetch,
  now: () => Date = () => new Date(),
) {
  const hackathon = config.portal?.hackathonId;
  if (!hackathon) return undefined;
  return {
    hackathon,
    async resolve(db: Db, id: string, grant: RoleGrant | null): Promise<Role | null> {
      if (!grant || grant.hackathon_id !== hackathon || grant.expires_at <= now().getTime())
        return null;
      if (fresh(grant, now().getTime())) return eventRole(grant);
      try {
        const response = await send(`${config.geekykeyServiceUrl}/event-roles/v1/check`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(5000),
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${config.eventServiceKey}`,
          },
          body: JSON.stringify({ grant: grant.grant, sub: id, hackathon_id: hackathon }),
        });
        if (!response.ok) return null;
        const { sub, ...next } = responseSchema.parse(await response.json());
        if (
          sub !== id ||
          next.grant !== grant.grant ||
          next.hackathon_id !== hackathon ||
          next.expires_at !== grant.expires_at ||
          !fresh(next, now().getTime())
        )
          return null;
        // A simultaneous login or recheck may already have replaced this snapshot.
        const changed = await db.transaction(async (tx) => {
          const promoted = next.organizer_role && !grant.organizer_role;
          if (promoted) await lockAllocation(tx);
          const [result] = await tx
            .update(users)
            .set({ permissions: next })
            .where(
              and(
                eq(users.id, id),
                sql`JSON_UNQUOTE(JSON_EXTRACT(${users.permissions}, '$.grant')) = ${grant.grant}`,
                sql`JSON_EXTRACT(${users.permissions}, '$.checked_at') = ${grant.checked_at}`,
              ),
            );
          if (result.affectedRows === 1 && promoted)
            await tx.delete(groupMembers).where(eq(groupMembers.userId, id));
          return result.affectedRows === 1;
        });
        if (changed) return eventRole(next);
        const [current] = await db
          .select({ permissions: users.permissions })
          .from(users)
          .where(eq(users.id, id));
        return current?.permissions?.hackathon_id === hackathon &&
          fresh(current.permissions, now().getTime())
          ? eventRole(current.permissions)
          : null;
      } catch {
        return null;
      }
    },
  };
}

// Agreement 7.6. Group exclusions survive inactivity. Only a fresh check can grant a setup exemption.
export async function staff(
  db: Db | Tx,
  session: Pick<SessionOptions, "roles" | "organizers">,
  { ids, lock }: { ids?: string[]; lock?: boolean } = {},
) {
  if (!session.roles) return session.organizers;
  const query = db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        ids ? inArray(users.id, ids) : undefined,
        sql`JSON_UNQUOTE(JSON_EXTRACT(${users.permissions}, '$.hackathon_id')) = ${session.roles.hackathon}`,
        sql`JSON_UNQUOTE(JSON_EXTRACT(${users.permissions}, '$.organizer_role')) IN ('Admin','Volunteer')`,
      ),
    );
  const rows = await (lock ? query.for("update") : query);
  return new Set(rows.map((row) => row.id));
}

export async function setupExempt(db: Db | Tx, id: string, config: Config, now: () => Date) {
  const hackathon = config.portal?.hackathonId;
  if (!hackathon) return config.organizers.includes(id);
  const [row] = await db
    .select({ permissions: users.permissions })
    .from(users)
    .where(eq(users.id, id));
  const grant = row?.permissions;
  return (
    !!grant &&
    grant.hackathon_id === hackathon &&
    fresh(grant, now().getTime()) &&
    eventRole(grant) !== "participant"
  );
}
