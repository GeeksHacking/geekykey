import type { LoginLink } from "@geekshacking/login-link";
import { lt } from "drizzle-orm";
import type { Db } from "../db/pool.ts";
import { errorCode } from "../lib/log.ts";
import type { Tx } from "./games.ts";
import { usedLoginLinks } from "./schema.ts";

/**
 * Keep the spent row a little past expiry so a redemption that started
 * before expiry cannot race the cleanup and insert the same ID again.
 */
const KEEP_AFTER_EXPIRY_MS = 60_000;

/** Claims a transaction once. The primary key also serializes concurrent redemptions. */
export async function useLoginLink(
  db: Db | Tx,
  link: Pick<LoginLink, "jti" | "expiresAt">,
  now = new Date(),
): Promise<boolean> {
  const longExpired = new Date(now.getTime() - KEEP_AFTER_EXPIRY_MS).toISOString();
  await db.delete(usedLoginLinks).where(lt(usedLoginLinks.expiresAt, longExpired));
  try {
    await db
      .insert(usedLoginLinks)
      .values({ jti: link.jti, expiresAt: link.expiresAt.toISOString() });
    return true;
  } catch (err) {
    if (errorCode(err) !== "ER_DUP_ENTRY") throw err;
    return false;
  }
}
