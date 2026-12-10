import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/api/errors";
import type { ErrorCode } from "@/api/types";
import { createHttpClient } from "@/api/http/client";

/**
 * fetch is stubbed rather than a real server: this is about the transport's contract, which
 * is a path, a body, and the ApiError it turns a non-2xx into.
 */
interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

function stubFetch(respond: (call: number) => Response) {
  const calls: FetchCall[] = [];
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return respond(calls.length - 1);
  });
  vi.stubGlobal("fetch", mock);
  return { calls, mock };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("geekykey-web http client", () => {
  it("sends credentialed requests, so the HttpOnly cookie travels", async () => {
    const { calls } = stubFetch(() =>
      json({ user: { id: "dev-user-1", is_geekykey_admin: false }, tokens: [], events: [] }),
    );
    const api = createHttpClient();

    await api.me();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.init?.credentials).toBe("include");
  });

  it("builds the token paths the agreement names", async () => {
    const { calls } = stubFetch(() =>
      json({
        token: { uid: "04A1B2C3D4E5F6", owner: "nobody", claimed_at: null, owner_id: null },
      }),
    );
    const api = createHttpClient();

    await api.getToken("04A1B2C3D4E5F6");
    expect(calls[0]?.url).toBe("/api/v1/tokens/04A1B2C3D4E5F6");
  });

  it("posts the claim and deletes the release with owner_id", async () => {
    const { calls } = stubFetch((call) =>
      call === 0
        ? json({ token: { uid: "04A1B2C3D4E5F6", claimed_at: null } })
        : new Response(null, { status: 204 }),
    );
    const api = createHttpClient();

    await api.claimToken("04A1B2C3D4E5F6");
    expect(calls[0]?.url).toBe("/api/v1/tokens/04A1B2C3D4E5F6/claim");
    expect(calls[0]?.init?.method).toBe("POST");

    await api.releaseToken("04A1B2C3D4E5F6", "p_1041");
    expect(calls[1]?.init?.method).toBe("DELETE");
    expect(calls[1]?.url).toBe("/api/v1/tokens/04A1B2C3D4E5F6?owner_id=p_1041");
  });

  it("sends no owner_id when the owner releases their own token", async () => {
    const { calls } = stubFetch(() => new Response(null, { status: 204 }));
    const api = createHttpClient();

    await api.releaseToken("04A1B2C3D4E5F6");

    expect(calls[0]?.url).toBe("/api/v1/tokens/04A1B2C3D4E5F6");
  });

  it("turns a login_unavailable body into that code", async () => {
    stubFetch(() => json({ error: "login_unavailable" }, 503));
    const api = createHttpClient();

    await expect(api.me()).rejects.toMatchObject({
      name: "ApiError",
      status: 503,
      code: "login_unavailable",
    });
  });

  it("turns an invalid_token body into that code", async () => {
    stubFetch(() => json({ error: "invalid_token" }, 401));
    const api = createHttpClient();

    await expect(api.me()).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
      code: "invalid_token",
    });
  });

  it("turns a claims_unavailable body into that code", async () => {
    stubFetch(() => json({ error: "claims_unavailable" }, 503));
    const api = createHttpClient();

    await expect(api.getToken("04A1B2C3D4E5F6")).rejects.toMatchObject({
      name: "ApiError",
      status: 503,
      code: "claims_unavailable",
    });
  });

  it("turns a service_unavailable body into that code, not claims_unavailable", async () => {
    // The Worker in front of the screens answers 503 service_unavailable when the GeekyKey
    // Service gave no answer at all (agreement section 2). The body the client can read
    // wins, so the screens are told this app's own service is down rather than that
    // GeeksHacking's claims are.
    stubFetch(() => json({ error: "service_unavailable" }, 503));
    const api = createHttpClient();

    await expect(api.getToken("04A1B2C3D4E5F6")).rejects.toMatchObject({
      name: "ApiError",
      status: 503,
      code: "service_unavailable",
    });
  });

  it("falls back to claims_unavailable for a bare 503", async () => {
    // A 503 with no readable body still means the claims stand-in or the Portal.
    stubFetch(() => new Response("upstream down", { status: 503 }));
    const api = createHttpClient();

    await expect(api.me()).rejects.toMatchObject({ status: 503, code: "claims_unavailable" });
  });

  it("falls back to token_taken for a bare 409, not internal_error", async () => {
    // A 409 with no readable body is still one of the claim's two codes (agreement 8.2).
    stubFetch(() => new Response("conflict", { status: 409 }));
    const api = createHttpClient();

    await expect(api.claimToken("04E5F7091B3D")).rejects.toMatchObject({
      status: 409,
      code: "token_taken",
    });
  });

  it("posts the meeting to the token's path with no body", async () => {
    // Agreement 8.8: the request has no body. The token is in the path and the session
    // says who tapped, so there is nothing else to send.
    const { calls } = stubFetch(() =>
      json({ meetings: [{ event_id: "showcase", status: "waiting" }] }),
    );
    const api = createHttpClient();

    const meetings = await api.meetToken("04C3D5F70912");

    expect(calls[0]?.url).toBe("/api/v1/tokens/04C3D5F70912/meet");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.body).toBeUndefined();
    expect(meetings).toEqual([
      { event_id: "showcase", status: "waiting", owner_name: null, owner_bio: null },
    ]);
  });

  it("turns a status the agreement does not name into a NetworkError", async () => {
    stubFetch(() => json({ meetings: [{ event_id: "showcase", status: "maybe" }] }));
    const api = createHttpClient();

    await expect(api.meetToken("04C3D5F70912")).rejects.toMatchObject({ name: "NetworkError" });
  });

  it("turns a transport failure into a NetworkError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("failed to fetch");
      }),
    );
    const api = createHttpClient();

    await expect(api.me()).rejects.toMatchObject({ name: "NetworkError" });
  });

  it("turns a 200 that is not the expected shape into a NetworkError", async () => {
    stubFetch(() =>
      json({ token: { uid: "04A1B2C3D4E5F6", owner: "maybe", claimed_at: null, owner_id: null } }),
    );
    const api = createHttpClient();

    await expect(api.getToken("04A1B2C3D4E5F6")).rejects.toMatchObject({ name: "NetworkError" });
  });

  it("has no station methods, since section 10 is empty in 0.3", () => {
    const api = createHttpClient() as unknown as Record<string, unknown>;
    for (const gone of [
      "listStations",
      "createStation",
      "replaceStationKey",
      "setStationLink",
      "disableStation",
      "enableStation",
    ]) {
      expect(api[gone], `${gone} still exists`).toBeUndefined();
    }
  });

  it("reads every code from the error body, so a missing set entry cannot hide", async () => {
    // One case per code, all sharing a status the fallback cannot answer. If a code is
    // missing from ERROR_CODES the body is ignored and the status map supplies the answer
    // instead, so the code read back is wrong and this fails.
    const status = 418;
    for (const code of Object.keys(statusFor) as ErrorCode[]) {
      stubFetch(() => json({ error: code }, status));
      const api = createHttpClient();
      try {
        await api.me();
        throw new Error(`${code} did not reject`);
      } catch (error) {
        expect((error as ApiError).code, `${code} was not read from the body`).toBe(code);
      }
      vi.unstubAllGlobals();
    }
  });
});

describe("the error statuses and bodies", () => {
  it("gives each status the code the agreement names when the body says nothing", async () => {
    const cases: [number, ErrorCode][] = [
      [400, "validation_failed"],
      [422, "validation_failed"],
      [401, "unauthenticated"],
      [403, "forbidden"],
      [404, "not_found"],
      [409, "token_taken"],
      [429, "rate_limited"],
      [503, "claims_unavailable"],
      [500, "internal_error"],
    ];

    for (const [status, code] of cases) {
      stubFetch(() => new Response("not json", { status }));
      await expect(createHttpClient().me()).rejects.toMatchObject({ status, code });
    }
  });

  it("keeps the code and issues a readable body gives", async () => {
    stubFetch(() =>
      json({ error: "validation_failed", issues: [{ path: ["uid"], message: "bad" }] }, 403),
    );

    const error = (await createHttpClient()
      .me()
      .catch((reason: unknown) => reason)) as ApiError;

    expect(error.code).toBe("validation_failed");
    expect(error.issues).toEqual([{ path: ["uid"], message: "bad" }]);
  });

  it("ignores an error code the agreement does not list", async () => {
    stubFetch(() => json({ error: "not_a_code" }, 403));

    await expect(createHttpClient().me()).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
      issues: [],
    });
  });

  it("treats a JSON string body as no error body", async () => {
    stubFetch(() => json("not an object", 400));

    await expect(createHttpClient().me()).rejects.toMatchObject({
      status: 400,
      code: "validation_failed",
      issues: [],
    });
  });

  it("drops issues the agreement's shape does not allow", async () => {
    stubFetch(() =>
      json(
        {
          error: "validation_failed",
          issues: [
            null,
            7,
            { path: "uid", message: "bad" },
            { path: ["uid"], message: 7 },
            { path: ["uid", 3, true], message: "bad" },
          ],
        },
        400,
      ),
    );

    const error = (await createHttpClient()
      .me()
      .catch((reason: unknown) => reason)) as ApiError;

    expect(error.issues).toEqual([{ path: ["uid", 3], message: "bad" }]);
  });
});

/** The codes the agreement's status table defines for the endpoints this app calls. */
const statusFor: Record<ErrorCode, number> = {
  validation_failed: 400,
  unauthenticated: 401,
  invalid_token: 401,
  // Agreement 7.5, POST /auth/login-link (BAC-157).
  invalid_login_link: 401,
  forbidden: 403,
  not_found: 404,
  token_taken: 409,
  token_claimed: 409,
  token_limit_reached: 409,
  rate_limited: 429,
  claims_unavailable: 503,
  login_unavailable: 503,
  service_unavailable: 503,
  event_service_unavailable: 503,
  internal_error: 500,
};

describe("the token kinds calls", () => {
  it("reads the list's totals from the admin route", async () => {
    const { calls } = stubFetch(() => json({ kinds: [{ kind: "E", tokens: 12 }] }));
    const api = createHttpClient();

    await expect(api.getTokenKinds()).resolves.toEqual([{ kind: "E", tokens: 12 }]);
    expect(calls[0]?.url).toBe("/api/v1/admin/token-kinds");
  });

  it("posts a load and answers what it did", async () => {
    const { calls } = stubFetch(() => json({ new: 1, changed: 0, unchanged: 2 }));
    const api = createHttpClient();

    await expect(api.loadTokenKinds([{ uid: "04E45150324189", kind: "E" }])).resolves.toEqual({
      new: 1,
      changed: 0,
      unchanged: 2,
    });
    expect(calls[0]?.url).toBe("/api/v1/admin/token-kinds");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      tokens: [{ uid: "04E45150324189", kind: "E" }],
    });
  });

  it("treats an answer of the wrong shape as a failure", async () => {
    stubFetch(() => json({ new: 1 }));
    const api = createHttpClient();

    await expect(api.loadTokenKinds([{ uid: "04E45150324189", kind: "E" }])).rejects.toThrow(
      "unexpected load",
    );
  });
});

it("reads the admin token list and deletes a percent-encoded UID without a body", async () => {
  const tokens = [
    {
      uid: "04A1B2C3D4E5F6",
      kind: null,
      owner_id: "user-1",
      claimed_at: "2026-11-06T05:00:00.000Z",
    },
  ];
  const { calls } = stubFetch((call) =>
    call === 0 ? json({ tokens }) : new Response(null, { status: 204 }),
  );
  const api = createHttpClient();
  await expect(api.listKindTokens()).resolves.toEqual(tokens);
  await expect(api.removeTokenKind("04/a1/b2/c3/d4/e5/f6")).resolves.toBeUndefined();
  expect(calls[0]?.url).toBe("/api/v1/admin/token-kinds/tokens");
  expect(calls[1]?.url).toBe("/api/v1/admin/token-kinds/04%2Fa1%2Fb2%2Fc3%2Fd4%2Fe5%2Ff6");
  expect(calls[1]?.init?.method).toBe("DELETE");
  expect(calls[1]?.init?.body).toBeUndefined();
});
