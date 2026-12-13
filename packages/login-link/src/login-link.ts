import { z } from "zod";

/** How long a link works after it's made (the API agreement's 11.9). */
const LIFETIME_SECONDS = 60;

/** The longest name a link carries, in Unicode code points (the API agreement's 11.9). */
export const LOGIN_LINK_NAME_MAX = 100;

export const LOGIN_TRANSACTION_SECONDS = 10 * 60;
export const LOGIN_LAUNCH_SECONDS = 60;
export const loginKind = z.string().min(1).max(32);
export const loginTransactionId = z.string().regex(/^[0-9a-f]{32}$/);
export const eventIdSchema = z.string().regex(/^[a-z0-9_]+$/);

/** The payload's rules (the API agreement's 11.9). */
export const hackathonId = z
  .string()
  .regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  .refine((id) => id !== "00000000-0000-0000-0000-000000000000");
export const roleGrant = z
  .object({
    hackathon_id: hackathonId,
    organizer_role: z.enum(["Admin", "Volunteer"]).nullable(),
    grant: loginTransactionId,
    checked_at: z.int().positive(),
    expires_at: z.int().positive(),
  })
  .strict();
export type RoleGrant = z.infer<typeof roleGrant>;
export const ROLE_CHECK_MS = 120_000;

const payloadSchema = z.object({
  v: z.literal(2),
  aud: eventIdSchema,
  // 1 to 128 characters, as in the hand-off (11.2).
  sub: z.string().min(1).max(128),
  // Spread, not .length, which counts UTF-16 units and so would count an emoji twice.
  name: z
    .string()
    .refine((name) => [...name].length <= LOGIN_LINK_NAME_MAX)
    .nullable(),
  exp: z.int(),
  jti: loginTransactionId,
  launch: loginTransactionId.optional(),
  kind: loginKind.optional(),
  permissions: roleGrant.optional(),
  join_group: z.literal(true).optional(),
});

/** base64url without padding: what each part of a link is written in. */
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** What a link says, once its signature and expiry check out. */
export interface LoginLink {
  /** `sub`: the user ID, the same in both services. */
  userId: string;
  /** The Portal profile name, or null when the Portal supplied none. */
  name: string | null;
  /** The event's browser login transaction. The Event Service redeems it once. */
  jti: string;
  launch?: string;
  kind?: string;
  permissions?: RoleGrant;
  joinGroup?: true;
  /** `exp`: when it stops working. */
  expiresAt: Date;
}

export interface MadeLoginLink {
  /** `base64url(payload).base64url(HMAC-SHA256)`, for the fragment of the event's address. */
  link: string;
  expiresAt: Date;
}

export interface LoginLinks {
  /** A new link that works for this transaction for up to 60 seconds. */
  make(user: {
    userId: string;
    name: string | null;
    transactionId: string;
    launch?: string;
    kind?: string;
    permissions?: RoleGrant;
    joinGroup?: true;
    now?: Date;
  }): Promise<MadeLoginLink>;
  /**
   * What `link` says, or null when it can't be trusted: not signed with this
   * key, changed, expired, or not in the agreement's shape. Whether it has
   * been used already is the Event Service's to keep, by its `jti`.
   */
  read(link: string, now?: Date): Promise<LoginLink | null>;
}

/** GeekyKey issues these links, and the named Event Service redeems them (agreement 11.9). */
export function loginLinks(eventServiceKey: string, eventId: string): LoginLinks {
  const key = loginLinkKey(eventServiceKey, "geekykey login link v2");

  return {
    async make({
      userId,
      name,
      transactionId,
      launch,
      kind,
      joinGroup,
      permissions,
      now = new Date(),
    }) {
      const exp = Math.floor(now.getTime() / 1000) + LIFETIME_SECONDS;
      // Cut by code points, so a name is never cut through the middle of one.
      const cutName = name === null ? null : [...name].slice(0, LOGIN_LINK_NAME_MAX).join("");
      const payload = {
        v: 2,
        aud: eventId,
        sub: userId,
        name: cutName,
        exp,
        jti: transactionId,
        launch,
        kind,
        join_group: joinGroup,
        permissions,
      };
      const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
      const signature = await crypto.subtle.sign("HMAC", await key, new TextEncoder().encode(body));
      return {
        link: `${body}.${toBase64Url(new Uint8Array(signature))}`,
        expiresAt: new Date(exp * 1000),
      };
    },

    async read(link, now = new Date()) {
      const parts = link.split(".");
      if (link.length > 4096 || parts.length !== 2 || !parts.every((part) => BASE64URL.test(part)))
        return null;
      const [body, signature] = parts as [string, string];
      const signatureBytes = fromBase64Url(signature);
      if (signatureBytes === null) return null;
      // crypto.subtle.verify compares in constant time, as 11.9 asks.
      const signed = await crypto.subtle.verify(
        "HMAC",
        await key,
        signatureBytes,
        new TextEncoder().encode(body),
      );
      if (!signed) return null;

      const bodyBytes = fromBase64Url(body);
      if (bodyBytes === null) return null;
      let json: unknown;
      try {
        // fatal: bytes that aren't UTF-8 throw, rather than turning into U+FFFD. ignoreBOM is
        // its default, given because the Workers types want it.
        json = JSON.parse(
          new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bodyBytes),
        );
      } catch {
        return null;
      }
      const payload = payloadSchema.safeParse(json);
      if (!payload.success) return null;
      const { aud, sub, name, exp, jti, launch, kind, join_group, permissions } = payload.data;
      if (aud !== eventId || exp * 1000 <= now.getTime() || (!launch && (kind || join_group)))
        return null;
      return {
        userId: sub,
        name,
        jti,
        expiresAt: new Date(exp * 1000),
        ...(permissions && { permissions }),
        ...(launch && { launch }),
        ...(kind && { kind }),
        ...(join_group && { joinGroup: join_group }),
      };
    },
  };
}

/** HKDF-SHA256 of the Event Service key's 32 bytes, an empty salt, `info`, 32 bytes out. */
async function loginLinkKey(eventServiceKey: string, info: string) {
  const input = await crypto.subtle.importKey("raw", fromHex(eventServiceKey), "HKDF", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: new TextEncoder().encode(info),
    },
    input,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

/** 16 random bytes as 32 lower-case hex characters. */
export function newLoginTransactionId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

/** base64url without padding. btoa, since both Node and workerd have it and neither needs Buffer. */
function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** The bytes of base64url `text`, or null when it can't be decoded, as a length of 1 more than a multiple of 4 can't. */
function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  let binary: string;
  try {
    binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  } catch {
    return null;
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
