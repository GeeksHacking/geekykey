import { z, type ZodType } from "zod";
import { ClaimsUnavailable, type Claims, type StandInClaims, type TokenOwner } from "./claims.ts";
import { UID_PATTERN } from "./lib/token-uid.ts";
import { askService, type Send } from "./service-request.ts";

type KindStore = Pick<StandInClaims, "kindsOf" | "kindTotals" | "loadKinds" | "uploadKinds">;

const MAX_UIDS = 500;
const uidSchema = z.string().regex(UID_PATTERN);
const subject = z.guid().refine((id) => id !== "00000000-0000-0000-0000-000000000000");
const time = z.iso.datetime();
const grant = z.object({
  access_token: z.string().regex(/^[A-Za-z0-9._~+/-]+=*$/),
  token_type: z.string().regex(/^Bearer$/i),
  expires_in: z.int().positive(),
  scope: z.literal("nfc.ownership").optional(),
});
const ownersAnswer = z.object({
  owners: z.array(z.object({ uid: uidSchema, user_id: subject })).max(MAX_UIDS),
});
const claimAnswer = z.union([
  z.object({ result: z.enum(["claimed", "already_yours"]), claimed_at: time }),
  z.object({ result: z.literal("taken"), claimed_at: z.null() }),
]);
const releaseAnswer = z.object({ result: z.enum(["released", "not_owner"]) });
const tokensAnswer = z.object({ tokens: z.array(z.object({ uid: uidSchema, claimed_at: time })) });

function check(valid: boolean) {
  if (!valid) throw new ClaimsUnavailable("unparseable");
}

/** Per Worker instance. Only the machine credential is cached. */
export class PortalClaims implements Claims {
  #token?: { value: string; refreshAt: number };
  #origin: string;
  #secret: string;
  #send: Send;
  #kinds: KindStore;

  constructor(config: { origin: string; secret: string }, send: Send, kinds: KindStore) {
    this.#origin = config.origin;
    this.#secret = config.secret;
    this.#send = send;
    this.#kinds = kinds;
  }

  async #credential(signal: AbortSignal) {
    const now = Date.now();
    if (this.#token && now < this.#token.refreshAt) return this.#token;
    const result = await askService(this.#send, {
      method: "POST",
      url: this.#origin + "/connect/token",
      form: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: "geekykey-service",
        client_secret: this.#secret,
        scope: "nfc.ownership",
      }),
      answer: grant,
      signal,
      fail: ClaimsUnavailable,
    });
    const ttl = result.expires_in * 1000;
    this.#token = {
      value: result.access_token,
      refreshAt: now + ttl - Math.min(30000, ttl / 10),
    };
    return this.#token;
  }

  async #call<T>(path: string, body: unknown, answer: ZodType<T>, signal: AbortSignal) {
    const token = await this.#credential(signal);
    try {
      return await askService(this.#send, {
        method: body === undefined ? "GET" : "POST",
        url: this.#origin + "/nfc/v1" + path,
        key: token.value,
        body,
        answer,
        signal,
        fail: ClaimsUnavailable,
      });
    } catch (error) {
      if (error instanceof ClaimsUnavailable && error.status === 401 && this.#token === token)
        this.#token = undefined;
      throw error;
    }
  }

  async ownersOf(uids: string[], signal: AbortSignal, includeKinds = true) {
    const result = new Map<string, TokenOwner>();
    if (!uids.length) return result;
    check(uids.length <= MAX_UIDS && uids.every((uid) => UID_PATTERN.test(uid)));
    const requested = new Set(uids);
    const { owners } = await this.#call("/owners", { uids }, ownersAnswer, signal);
    for (const { uid, user_id } of owners) {
      check(requested.delete(uid));
      result.set(uid, { userId: user_id, kind: null });
    }
    if (includeKinds && result.size) {
      const kinds = await this.#kinds.kindsOf([...result.keys()], signal);
      for (const [uid, owner] of result) owner.kind = kinds.get(uid) ?? null;
    }
    return result;
  }

  async claim(uid: string, userId: string, signal: AbortSignal) {
    check(UID_PATTERN.test(uid) && subject.safeParse(userId).success);
    const claimed = await this.#call(
      `/tokens/${uid}/claim`,
      { user_id: userId },
      claimAnswer,
      signal,
    );
    if (claimed.result === "taken") return { result: claimed.result };
    return { result: claimed.result, claimedAt: claimed.claimed_at };
  }

  async release(uid: string, ownerId: string, signal: AbortSignal) {
    check(UID_PATTERN.test(uid) && subject.safeParse(ownerId).success);
    return (
      await this.#call(`/tokens/${uid}/release`, { owner_id: ownerId }, releaseAnswer, signal)
    ).result;
  }

  async tokensOf(userId: string, signal: AbortSignal) {
    check(subject.safeParse(userId).success);
    const { tokens } = await this.#call(`/users/${userId}/tokens`, undefined, tokensAnswer, signal);
    check(new Set(tokens.map((token) => token.uid)).size === tokens.length);
    // The first claim determines the user's kind. Compare UTC fractions without
    // rounding Portal's microseconds to JavaScript milliseconds.
    let previous = "";
    for (const { uid, claimed_at } of tokens) {
      const order = claimed_at.slice(0, 19) + claimed_at.slice(20, -1).padEnd(9, "0") + uid;
      check(order > previous);
      previous = order;
    }
    return tokens.map(({ uid, claimed_at }) => ({ uid, claimedAt: claimed_at }));
  }

  kindTotals: Claims["kindTotals"] = (signal) => this.#kinds.kindTotals(signal);
  loadKinds: Claims["loadKinds"] = (tokens, signal) => this.#kinds.loadKinds(tokens, signal);
  uploadKinds: Claims["uploadKinds"] = (tokens, signal) => this.#kinds.uploadKinds(tokens, signal);

  // Portal cannot enumerate every claim or lock a claim against kind deletion.
  // The stand-in's owner column is stale after cutover.
  async listKindTokens(): Promise<never> {
    throw new ClaimsUnavailable("unreachable");
  }
  async removeKind(): Promise<never> {
    throw new ClaimsUnavailable("unreachable");
  }
}
