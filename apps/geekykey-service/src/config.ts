import { eventIdSchema, loginOrigin, loginUrl } from "@geekshacking/login-link";
import { z } from "zod";

/** An Event Service this Worker takes stations' taps for: one entry in EVENT_SERVICES. */
export interface EventServiceEntry {
  /** Short and stable, such as `showcase`. Log lines name the Event Service by it, and its key's setting is named after it. */
  id: string;
  /** For people, such as "Capstone Showcase". */
  name: string;
  /** Where its routes start, such as `https://event-api.geekshacking.com`, with no `/` at the end. */
  url: string;
  /**
   * Where its screens are, such as `https://event.geekshacking.com`, for the
   * buttons on the token page and My tokens, or null for none. GET
   * /api/v1/me lists only the Event Services that have one (the API
   * agreement's 8.4).
   */
  publicUrl: string | null;
  /** Omit only for a legacy deployment that still needs the shared kind list. */
  tokenKinds?: "event" | "off";
  /**
   * Whether it takes meetings, the halves of connections by phone (the API
   * agreement's 8.8 and 11.10), from the entry's `meetings`. False when the
   * entry leaves it out.
   */
  meetings: boolean;
  /** Whether its public screens use GeekyKey Portal sign-in. */
  portalSignIn: boolean;
  /**
   * The Event Service key its requests carry, from the secret
   * EVENT_SERVICE_KEY_<ID>. 64 lower-case hex characters, as `openssl rand
   * -hex 32` writes them.
   */
  key: string;
}

export interface Config {
  /** Optional writer key SHA-256. An absent or malformed value disables uploads only. */
  tokenWriterKeyHash: string | null;
  /** The Event Services whose stations this Worker takes taps from, and hands them to. */
  eventServices: EventServiceEntry[];
  portalClaims?: { origin: string; secret: string };
  /** Token kinds, plus ownership while Portal claims are disabled. */
  claimsStandIn: {
    /** Where its routes start, such as `https://event-api.geekshacking.com/claims-stand-in/v1`. */
    url: string;
    /** The key its requests carry. 64 lower-case hex characters. */
    key: string;
  };
  /**
   * The GeekyKey admins, by user ID, who may release someone else's token and
   * load token kinds. GET /api/v1/me says whether the user is one, the lookup
   * gives them the owner's ID, and the release lets them name it.
   */
  geekykeyAdmins: string[];
  /**
   * Who else, by user ID, may read how many tokens each kind has: the Event
   * Services' organizers. The GeekyKey Service can't read an Event Service's
   * organizer list, so it keeps its own. A GeekyKey admin may read them anyway.
   */
  tokenKindViewers: string[];
  /**
   * The most tokens one user may hold, 3 for the showcase. A claim past it
   * answers `409 token_limit_reached` (the API agreement's 8.2), and nobody
   * is exempt, GeekyKey admins included.
   */
  maxTokensPerUser: number;
  maxTapsPerRequest: number;
  /**
   * Milliseconds a station's request has for its calls out: filling an empty
   * copy of the registered stations, finding its tokens' owners and the
   * hand-off, together (the API agreement's 11.5). The station waits 5
   * seconds, so this leaves it room for the network.
   */
  tapDeadlineMs: number;
  /**
   * Mounts POST /auth/dev-login, which signs in any user ID locally.
   * Local development only, never true in production.
   */
  devAuthEnabled: boolean;
  /** HMAC key the gk_session cookie is signed with. Changing it signs everyone out. */
  sessionSecret: string;
  /** `Secure` on the session cookie. A Secure cookie is never sent back over plain http. */
  sessionCookieSecure: boolean;
  portal?: PortalConfig;
}

export interface PortalConfig {
  issuer: URL;
  clientId: string;
  clientSecret: string;
  redirectUri: URL;
}

/**
 * A setting that's missing or wrong. Thrown as the Worker starts, which stops
 * it starting, so its message names the setting and never says what it was
 * given, secret or not.
 */
export class ConfigError extends Error {
  override name = "ConfigError";
}

/**
 * The Worker's `env`: the settings under `vars` in wrangler.jsonc, which keep
 * their JSON types, and the secrets, which are strings. Locally, dev.env
 * can replace either, always as a string.
 */
type Env = Record<string, unknown>;

/** The setting called `name`, which must be there and not empty. */
function required(env: Env, name: string): unknown {
  const value = env[name];
  if (value === undefined || value === "") throw new ConfigError(`${name} is required`);
  return value;
}

/** A setting that holds JSON: as wrangler.jsonc gives it, or a string of it from dev.env. */
function jsonSetting(env: Env, name: string): unknown {
  const value = required(env, name);
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    // Never JSON.parse's own message, which quotes the start of the value.
    throw new ConfigError(`${name} isn't valid JSON`);
  }
}

/** `value` checked against `schema`, or an error naming `name` and the first rule it broke. */
function checkedSetting<T>(name: string, schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  // Such as "EVENT_SERVICES 0.url: must start with https://". Zod's messages
  // say what was expected, never what was given.
  const [issue] = result.error.issues;
  const where = issue!.path.length === 0 ? "" : ` ${issue!.path.join(".")}:`;
  throw new ConfigError(`${name}${where} ${issue!.message}`);
}

/** The hosts `http://` may go to: this machine, in local development. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * An address a key is sent to, which must start with `https://`, since the
 * key goes with every request (the API agreement's section 3). The one
 * exception is this machine, for local development. A deployed Worker can't
 * reach it, so it's never one there. The `/` at the end, if any, goes.
 */
const address = z
  .url({ protocol: /^https?$/, error: "must be a URL" })
  .refine(
    (url) => {
      // Zod runs this even when the check above fails, and says so itself.
      if (!URL.canParse(url)) return true;
      const { protocol, hostname } = new URL(url);
      return protocol === "https:" || LOOPBACK.has(hostname);
    },
    { message: "must start with https://, or be http:// to this machine" },
  )
  .transform((url) => url.replace(/\/+$/, ""));

const eventServicesSetting = z
  .array(
    z.object({
      id: eventIdSchema,
      name: z.string().min(1),
      url: address,
      // No key goes there, but it's where a browser is sent, so the same rule holds.
      public_url: address.optional(),
      token_kinds: z.enum(["event", "off"]).optional(),
      meetings: z.boolean().optional(),
      portal_sign_in: z.boolean().optional(),
    }),
  )
  .min(1)
  .refine((entries) => new Set(entries.map(({ id }) => id)).size === entries.length, {
    message: "must not list an ID twice",
  });

const userIdsSetting = z.array(z.string().min(1));

/** A whole number above 0, as a number from wrangler.jsonc or a string from dev.env. */
function positiveIntFromEnv(env: Env, name: string): number {
  const value = required(env, name);
  const number = typeof value === "string" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) {
    throw new ConfigError(`${name} must be a whole number above 0`);
  }
  return number;
}

/**
 * True or false, as a string from `wrangler dev --var` or dev.env. Unset is
 * false: a local-only setting such as DEV_AUTH_ENABLED never appears in
 * wrangler.jsonc, which is deployed.
 */
function boolFromEnv(env: Env, name: string): boolean {
  const value = env[name];
  if (value === undefined || value === "" || value === false || value === "false") return false;
  if (value === true || value === "true") return true;
  throw new ConfigError(`${name} must be true or false`);
}

/** A key a request carries: 64 lower-case hex characters, as `openssl rand -hex 32` writes them. */
function keyFromEnv(env: Env, name: string): string {
  const key = required(env, name);
  if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key)) {
    throw new ConfigError(`${name} must be 64 lower-case hex characters`);
  }
  return key;
}

/** Fails at start-up rather than signing sessions with a guessable secret. */
function sessionSecretFromEnv(env: Env): string {
  const secret = required(env, "SESSION_SECRET");
  if (typeof secret !== "string" || secret.length < 16) {
    throw new ConfigError("SESSION_SECRET must be at least 16 characters");
  }
  return secret;
}

function portalFromEnv(env: Env): PortalConfig | undefined {
  const names = [
    "PORTAL_OIDC_ISSUER",
    "PORTAL_OIDC_CLIENT_ID",
    "PORTAL_OIDC_CLIENT_SECRET",
    "PORTAL_OIDC_REDIRECT_URI",
  ];
  if (!names.some((name) => env[name] !== undefined && env[name] !== "")) return undefined;
  const issuer = checkedSetting(names[0]!, loginUrl, required(env, names[0]!))!;
  const redirectUri = checkedSetting(names[3]!, loginUrl, required(env, names[3]!))!;
  if (redirectUri.pathname !== "/auth/callback") {
    throw new ConfigError("PORTAL_OIDC_REDIRECT_URI must end at /auth/callback");
  }
  if (issuer.protocol !== "https:" && redirectUri.protocol === "https:") {
    throw new ConfigError("PORTAL_OIDC_ISSUER must use HTTPS for a hosted client");
  }
  return {
    issuer,
    redirectUri,
    clientId: checkedSetting(names[1]!, z.string().min(1), required(env, names[1]!)),
    clientSecret: checkedSetting(names[2]!, z.string().min(1), required(env, names[2]!)),
  };
}

/**
 * Every setting, read once as the Worker starts. A missing or malformed required
 * setting throws ConfigError, which stops it starting. The optional writer hash
 * disables uploads only. `settings` is the Worker's `env`.
 */
export function loadConfig(settings: object): Config {
  const env = settings as Env;
  const devAuthEnabled = boolFromEnv(env, "DEV_AUTH_ENABLED");
  const eventServices = checkedSetting(
    "EVENT_SERVICES",
    eventServicesSetting,
    jsonSetting(env, "EVENT_SERVICES"),
  ).map(({ id, name, url, public_url, meetings, portal_sign_in, token_kinds }) => ({
    id,
    name,
    url,
    publicUrl: public_url ?? null,
    ...(token_kinds && { tokenKinds: token_kinds }),
    meetings: meetings ?? false,
    portalSignIn: portal_sign_in ?? false,
    key: keyFromEnv(env, `EVENT_SERVICE_KEY_${id.toUpperCase()}`),
  }));
  const portal = portalFromEnv(env);
  let portalClaims: Config["portalClaims"];
  if (boolFromEnv(env, "PORTAL_CLAIMS_ENABLED")) {
    if (
      !portal ||
      portal.issuer.protocol !== "https:" ||
      portal.issuer.href !== portal.issuer.origin + "/"
    ) {
      throw new ConfigError(
        "PORTAL_CLAIMS_ENABLED requires an HTTPS origin for PORTAL_OIDC_ISSUER",
      );
    }
    const secret = keyFromEnv(env, "PORTAL_NFC_CLIENT_SECRET");
    if (
      secret === portal.clientSecret ||
      secret === env.CLAIMS_STAND_IN_KEY ||
      eventServices.some((entry) => entry.key === secret)
    ) {
      throw new ConfigError("PORTAL_NFC_CLIENT_SECRET must be a separate secret");
    }
    portalClaims = { origin: portal.issuer.origin, secret };
  }
  const portalEvents = eventServices.filter(({ portalSignIn }) => portalSignIn);
  if (portalEvents.length > 0 && !portal) {
    throw new ConfigError("Portal events require PORTAL_OIDC settings");
  }
  const eventHosts = new Set<string>();
  for (const entry of portalEvents) {
    const origin = checkedSetting("EVENT_SERVICES public_url", loginOrigin, entry.publicUrl);
    if (portal?.redirectUri.protocol === "https:" && !origin.startsWith("https://")) {
      throw new ConfigError("Portal events must use HTTPS with a hosted client");
    }
    if (eventServices.some((other) => other !== entry && other.key === entry.key)) {
      throw new ConfigError("Each Portal event needs its own Event Service key");
    }
    const { hostname } = new URL(origin);
    if (portal?.redirectUri.protocol === "https:" && hostname === portal.redirectUri.hostname) {
      throw new ConfigError("A hosted Event and GeekyKey need separate screen hostnames");
    }
    if (eventHosts.has(hostname)) {
      throw new ConfigError("Each Portal event needs its own screen hostname");
    }
    eventHosts.add(hostname);
    entry.publicUrl = origin;
  }
  return {
    eventServices,
    tokenWriterKeyHash:
      typeof env.TOKEN_WRITER_KEY_HASH === "string" &&
      /^[0-9a-f]{64}$/.test(env.TOKEN_WRITER_KEY_HASH)
        ? env.TOKEN_WRITER_KEY_HASH
        : null,
    ...(portalClaims && { portalClaims }),
    claimsStandIn: {
      url: checkedSetting("CLAIMS_STAND_IN_URL", address, required(env, "CLAIMS_STAND_IN_URL")),
      key: keyFromEnv(env, "CLAIMS_STAND_IN_KEY"),
    },
    geekykeyAdmins: checkedSetting(
      "GEEKYKEY_ADMINS",
      userIdsSetting,
      jsonSetting(env, "GEEKYKEY_ADMINS"),
    ),
    tokenKindViewers: checkedSetting(
      "TOKEN_KIND_VIEWERS",
      userIdsSetting,
      jsonSetting(env, "TOKEN_KIND_VIEWERS"),
    ),
    maxTokensPerUser: positiveIntFromEnv(env, "MAX_TOKENS_PER_USER"),
    maxTapsPerRequest: positiveIntFromEnv(env, "MAX_TAPS_PER_REQUEST"),
    tapDeadlineMs: positiveIntFromEnv(env, "TAP_DEADLINE_MS"),
    devAuthEnabled,
    sessionSecret: sessionSecretFromEnv(env),
    // Dev auth means a developer on http://localhost, where a Secure cookie never comes back.
    sessionCookieSecure: portal ? portal.redirectUri.protocol === "https:" : !devAuthEnabled,
    portal,
  };
}
