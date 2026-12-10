import type { ApiClient } from "@/api/client";
import { ApiError, NetworkError, publishAuthError } from "@/api/errors";
import {
  parseClaimResponse,
  parseMeetingResponse,
  parseMeResponse,
  parseTokenKindsLoaded,
  parseKindTokensResponse,
  parseTokenKindsResponse,
  parseTokenLookupResponse,
} from "@/api/schemas";
import type { ApiIssue, ErrorCode } from "@/api/types";

export interface HttpClientOptions {
  /** Prefix for every path. Empty in dev: Vite proxies /api and /auth to the backend on :8000. */
  baseUrl?: string;
  /** Maximum time to wait for one HTTP exchange. */
  requestTimeoutMs?: number;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

/*
  The real client, copied from apps/event-web so both apps throw the same ApiError
  and NetworkError types and a screen cannot tell them apart. A live build calls every
  method through here (src/api/create-client.ts).
*/
export function createHttpClient(options: HttpClientOptions = {}): ApiClient {
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
  const requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);

  async function send(path: string, init?: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const callerSignal = init?.signal;
    const abortFromCaller = () => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else callerSignal.addEventListener("abort", abortFromCaller, { once: true });
    }
    const timeoutId = setTimeout(() => controller.abort(), requestTimeoutMs);

    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        ...init,
        credentials: "include",
        signal: controller.signal,
      });
    } catch {
      throw new NetworkError();
    } finally {
      clearTimeout(timeoutId);
      callerSignal?.removeEventListener("abort", abortFromCaller);
    }

    if (response.ok || (response.status >= 200 && response.status < 300)) {
      return response;
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    const parsed = parseErrorBody(body);
    const error = new ApiError(
      response.status,
      parsed.code ?? errorCodeForStatus(response.status),
      parsed.issues,
    );
    if (path !== "/api/v1/me") publishAuthError(error);
    throw error;
  }

  async function sendJson<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await send(path, init);
    try {
      return (await response.json()) as T;
    } catch {
      throw new NetworkError("The server returned an invalid response");
    }
  }

  /** 204 has no body to parse, so release and logout stop at send(). */
  async function sendNoContent(path: string, init?: RequestInit): Promise<void> {
    await send(path, init);
  }

  function jsonBody(body: unknown, method: "POST" | "PUT"): RequestInit {
    return {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    };
  }

  function postJson(body: unknown): RequestInit {
    return jsonBody(body, "POST");
  }

  /** A UID in the path must already be normalised; the services normalise on input, but not in a URL. */
  const tokenPath = (uid: string) => `/api/v1/tokens/${encodeURIComponent(uid)}`;

  return {
    me: () => sendJson<unknown>("/api/v1/me").then(parseMeResponse),

    devLogin: async (userId) => {
      await send("/auth/dev-login", postJson({ user_id: userId }));
    },

    logout: () => sendNoContent("/auth/logout", { method: "POST" }),

    getToken: (uid) => sendJson<unknown>(tokenPath(uid)).then(parseTokenLookupResponse),

    // 201 when newly claimed, 200 when already yours. The body is the same either way.
    claimToken: (uid) =>
      sendJson<unknown>(`${tokenPath(uid)}/claim`, { method: "POST" }).then(parseClaimResponse),

    releaseToken: async (uid, ownerId) => {
      const query = ownerId === undefined ? "" : `?owner_id=${encodeURIComponent(ownerId)}`;
      await sendNoContent(`${tokenPath(uid)}${query}`, { method: "DELETE" });
    },

    // Agreement 8.8. No body: the token is in the path and the session says who tapped.
    // One item for each Event Service that takes meetings, in /me's order.
    meetToken: (uid) =>
      sendJson<unknown>(`${tokenPath(uid)}/meet`, { method: "POST" }).then(parseMeetingResponse),

    // BAC-139. /me says who may call them, and the screen checks before it does.
    listKindTokens: () =>
      sendJson<unknown>(`${TOKEN_KINDS_PATH}/tokens`).then(parseKindTokensResponse),
    removeTokenKind: async (uid) => {
      await send(`${TOKEN_KINDS_PATH}/${encodeURIComponent(uid)}`, { method: "DELETE" });
    },
    getTokenKinds: () => sendJson<unknown>(TOKEN_KINDS_PATH).then(parseTokenKindsResponse),

    loadTokenKinds: (tokens) =>
      sendJson<unknown>(TOKEN_KINDS_PATH, postJson({ tokens })).then(parseTokenKindsLoaded),
  };
}

const TOKEN_KINDS_PATH = "/api/v1/admin/token-kinds";

const ERROR_CODES: ReadonlySet<ErrorCode> = new Set([
  "validation_failed",
  "unauthenticated",
  "invalid_token",
  "forbidden",
  "not_found",
  "token_taken",
  "token_claimed",
  "token_limit_reached",
  "rate_limited",
  "claims_unavailable",
  "login_unavailable",
  "service_unavailable",
  "invalid_login_link",
  "event_service_unavailable",
  "internal_error",
]);

function errorCodeForStatus(status: number): ErrorCode {
  if (status === 400 || status === 422) return "validation_failed";
  if (status === 401) return "unauthenticated";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  // A bare 409 is still one of agreement 8.2's two codes, never a server error.
  if (status === 409) return "token_taken";
  if (status === 429) return "rate_limited";
  // A bare 503 on these endpoints is claims_unavailable: event_service_unavailable only
  // ever answers a station, and the Worker in front of the screens answers
  // service_unavailable with a body the client can read, so neither is the answer here.
  if (status === 503) return "claims_unavailable";
  return "internal_error";
}

function parseErrorBody(body: unknown): { code?: ErrorCode; issues: ApiIssue[] } {
  if (!body || typeof body !== "object") return { issues: [] };
  const record = body as Record<string, unknown>;
  const code =
    typeof record.error === "string" && ERROR_CODES.has(record.error as ErrorCode)
      ? (record.error as ErrorCode)
      : undefined;
  const issues = Array.isArray(record.issues)
    ? record.issues.flatMap((issue): ApiIssue[] => {
        if (!issue || typeof issue !== "object") return [];
        const value = issue as Record<string, unknown>;
        if (!Array.isArray(value.path) || typeof value.message !== "string") return [];
        const path = value.path.filter(
          (part): part is string | number => typeof part === "string" || typeof part === "number",
        );
        return [{ path, message: value.message }];
      })
    : [];
  return { code, issues };
}
