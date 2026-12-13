import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/api/errors";
import { queryKeys } from "@/api/keys";
import { createMockClient, type MockApiClient } from "@/api/mock/client";
import { SEEDED_ADMIN_ID, SEEDED_PARTICIPANT_ID } from "@/api/mock/fixtures";
import type { MeResponse } from "@/api/types";
import { useSession } from "@/lib/session";
import { createTestProviders } from "@/test/providers";
/** A token the seeded participant owns, used as an identity-scoped cache key. */
const SOME_UID = "04A1B2C3D4E5F6";

/** Any shape, as a cached value: these tests only care that the key gets cleared. */
const cachedToken = { uid: SOME_UID, owner: "you", claimed_at: null, owner_id: null };

/** One page load: a fresh query cache and a fresh provider over the same service. */
function mount(api: MockApiClient) {
  const { Providers, queryClient } = createTestProviders(api, { session: true });
  // Every status the screens saw, so a test can tell that the login never showed.
  const statuses: string[] = [];
  const rendered = renderHook(
    () => {
      const session = useSession();
      statuses.push(session.status);
      return session;
    },
    { wrapper: Providers },
  );
  return { queryClient, statuses, ...rendered };
}

function setup(prepare?: (api: MockApiClient) => void) {
  const api = createMockClient({ latencyMs: [0, 0], storage: null });
  prepare?.(api);
  return { api, ...mount(api) };
}

/**
 * Holds the /me the provider sends after `holdTheNextOne()`, so a test can land its answer
 * after a sign-in or a sign-out has finished. Every other /me reaches the mock as usual.
 */
function holdNextMe(api: MockApiClient) {
  let answer!: (me: MeResponse) => void;
  let refuse!: (reason: unknown) => void;
  const held = new Promise<MeResponse>((resolve, reject) => {
    answer = resolve;
    refuse = reject;
  });
  const realMe = api.me.bind(api);
  let holding = false;
  vi.spyOn(api, "me").mockImplementation(async () => {
    if (!holding) return realMe();
    holding = false;
    return held;
  });
  return { holdTheNextOne: () => (holding = true), answer, refuse, realMe };
}

describe("SessionProvider", () => {
  it("starts loading and becomes anonymous when /me answers 401", async () => {
    const { result } = setup();
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    expect(result.current.me).toBeNull();
  });

  it("signs in, exposes /me, and signs out back to anonymous", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn(SEEDED_PARTICIPANT_ID);
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));
    // Agreement 8.4: no display name, only the ID and the admin flag.
    expect(result.current.me?.user).toEqual({
      id: SEEDED_PARTICIPANT_ID,
      is_geekykey_admin: false,
      can_view_token_kinds: false,
    });
    await act(async () => {
      await result.current.signOut();
    });
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    expect(result.current.me).toBeNull();
  });

  it("marks a GeekyKey admin on the session", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn(SEEDED_ADMIN_ID);
    });
    await waitFor(() => expect(result.current.me?.user.is_geekykey_admin).toBe(true));
  });

  it("reports a real failure as an error, not as signed out, and recovers on refresh", async () => {
    const { result } = setup((api) => api.mock.failNext("internal_error"));
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.me).toBeNull();
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
  });

  it("retries a transient network failure before reporting an error", async () => {
    const { result } = setup((api) => api.mock.failNext("network"));
    await waitFor(() => expect(result.current.status).toBe("anonymous"), { timeout: 5_000 });
  });

  it("keeps authenticated data visible when a background refresh fails", async () => {
    const { api, result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn(SEEDED_PARTICIPANT_ID);
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));

    api.mock.failNext("internal_error");
    await act(async () => {
      await result.current.refresh();
    });

    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(result.current.status).toBe("authenticated");
    expect(result.current.me?.user.id).toBe(SEEDED_PARTICIPANT_ID);
  });

  it("stays authenticated when the /me poll is rate limited", async () => {
    const { api, result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn(SEEDED_PARTICIPANT_ID);
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));

    api.mock.failNext("rate_limited");
    await act(async () => {
      await result.current.refresh();
    });

    // Stale data, not a signed-out user.
    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(result.current.status).toBe("authenticated");
    expect(result.current.me?.tokens.length).toBeGreaterThan(0);
  });

  it("reports an error when a first /me load is rate limited with no data", async () => {
    const { result } = setup((api) => api.mock.failNext("rate_limited"));

    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.me).toBeNull();
  });

  it("drops the previous account's cached data the moment sign-in starts", async () => {
    const { queryClient, result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn(SEEDED_PARTICIPANT_ID);
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));
    // The admin station list belongs to the first account.
    queryClient.setQueryData(queryKeys.token(SOME_UID), { token: cachedToken });

    let pending: Promise<unknown> | undefined;
    act(() => {
      pending = result.current.signIn(SEEDED_ADMIN_ID);
    });
    // Nothing from the old account may survive into the new one, even mid-request.
    expect(queryClient.getQueryData(queryKeys.token(SOME_UID))).toBeUndefined();

    await act(async () => {
      await pending;
    });
    await waitFor(() => expect(result.current.me?.user.id).toBe(SEEDED_ADMIN_ID));
    expect(result.current.me?.user.is_geekykey_admin).toBe(true);
  });

  it("leaves no stale identity data when sign-in itself fails", async () => {
    const { api, queryClient, result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn(SEEDED_PARTICIPANT_ID);
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));
    queryClient.setQueryData(queryKeys.token(SOME_UID), { token: cachedToken });
    api.mock.failNext("internal_error");

    await act(async () => {
      await expect(result.current.signIn(SEEDED_ADMIN_ID)).rejects.toBeDefined();
    });

    // A failed sign-in must not leave the old account's data visible.
    expect(result.current.me).toBeNull();
    expect(queryClient.getQueryData(queryKeys.token(SOME_UID))).toBeUndefined();
  });

  it("clears identity queries even when logout fails", async () => {
    const { api, queryClient, result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn(SEEDED_PARTICIPANT_ID);
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));
    // Identity-scoped cache: the admin station list, which must not survive to the next person.
    queryClient.setQueryData(queryKeys.token(SOME_UID), { token: cachedToken });
    api.mock.failNext("internal_error");

    await expect(result.current.signOut()).rejects.toBeDefined();

    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    expect(result.current.me).toBeNull();
    // The failure must not leave the previous account's data on screen.
    expect(queryClient.getQueryData(queryKeys.token(SOME_UID))).toBeUndefined();
  });

  it("clears identity queries the moment logout starts, before the request settles", async () => {
    const { api, queryClient, result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn(SEEDED_PARTICIPANT_ID);
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));
    queryClient.setQueryData(queryKeys.token(SOME_UID), { token: cachedToken });

    // Not awaited: the point is what is already gone while the request is still in flight.
    let pending: Promise<void> | undefined;
    act(() => {
      pending = result.current.signOut();
    });
    expect(queryClient.getQueryData(queryKeys.token(SOME_UID))).toBeUndefined();

    await act(async () => {
      await pending;
    });
    expect(result.current.me).toBeNull();
    void api;
  });

  it("clears the session when an identity-scoped request returns 401", async () => {
    const { api, queryClient, result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn(SEEDED_PARTICIPANT_ID);
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));
    queryClient.setQueryData(queryKeys.token(SOME_UID), { token: cachedToken });

    // The cookie has gone, so /me answers 401 too.
    api.mock.setSession(null);
    api.mock.failNext("unauthenticated");
    await expect(api.getToken("04A1B2C3D4E5F6")).rejects.toBeDefined();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    expect(result.current.me).toBeNull();
    expect(queryClient.getQueryData(queryKeys.token(SOME_UID))).toBeUndefined();
  });

  it("keeps a 403 available to a role gate", async () => {
    const { api, result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn(SEEDED_ADMIN_ID);
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));

    api.mock.failNext("forbidden");
    // Any identity-scoped request can answer 403; the claim is one of them.
    await expect(api.claimToken("04E5F7091B3D")).rejects.toBeDefined();
    await waitFor(() => expect(result.current.authorizationError).toBeDefined());
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.authorizationError).toBeUndefined();
  });

  it("keeps the session when a /me answer from before the sign-in lands after it", async () => {
    const { api, queryClient, result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));

    // The sign-in waits here, so a /me can go out while the sign-in is in flight.
    let signInCanFinish!: () => void;
    const signInGate = new Promise<void>((resolve) => {
      signInCanFinish = resolve;
    });
    const realDevLogin = api.devLogin.bind(api);
    vi.spyOn(api, "devLogin").mockImplementation(async (userId: string) => {
      await signInGate;
      return realDevLogin(userId);
    });

    // A /me that goes out now answers 401, because the cookie is not set yet. It lands
    // when the test says so.
    const poll = holdNextMe(api);

    let signIn: Promise<MeResponse> | undefined;
    act(() => {
      signIn = result.current.signIn(SEEDED_PARTICIPANT_ID);
    });
    // A poll goes out now, while the sign-in is still in flight.
    poll.holdTheNextOne();
    act(() => {
      void result.current.refresh();
    });
    signInCanFinish();
    await act(async () => {
      await signIn;
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));

    // The poll's 401 lands now, after the sign-in has finished.
    await act(async () => {
      poll.refuse(new ApiError(401, "unauthenticated"));
    });
    // The answer has been dealt with, one way or the other.
    await waitFor(() => expect(queryClient.getQueryState(queryKeys.me)?.fetchStatus).toBe("idle"));

    // The person stays signed in: the answer was asked for before the sign-in, so it
    // says nothing about the session that is now in place.
    expect(result.current.status).toBe("authenticated");
    expect(result.current.me?.user.id).toBe(SEEDED_PARTICIPANT_ID);
  });

  it("keeps the person signed out when a /me answer from before the sign-out lands after it", async () => {
    const { api, queryClient, result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn(SEEDED_PARTICIPANT_ID);
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));

    // The sign-out waits here, so a /me can go out while the sign-out is in flight.
    let signOutCanFinish!: () => void;
    const signOutGate = new Promise<void>((resolve) => {
      signOutCanFinish = resolve;
    });
    const realLogout = api.logout.bind(api);
    vi.spyOn(api, "logout").mockImplementation(async () => {
      await signOutGate;
      return realLogout();
    });

    // A /me that goes out now still carries the cookie, so it answers with the person
    // who was signed in. It lands when the test says so.
    const poll = holdNextMe(api);
    const meBeforeTheSignOut = await poll.realMe();

    let signOut: Promise<void> | undefined;
    act(() => {
      signOut = result.current.signOut();
    });
    // A poll goes out now, while the sign-out is still in flight.
    poll.holdTheNextOne();
    act(() => {
      void result.current.refresh();
    });
    signOutCanFinish();
    await act(async () => {
      await signOut;
    });
    await waitFor(() => expect(result.current.status).toBe("anonymous"));

    // The poll's answer lands now, after the sign-out has finished.
    await act(async () => {
      poll.answer(meBeforeTheSignOut);
    });
    // The answer has been dealt with, one way or the other.
    await waitFor(() => expect(queryClient.getQueryState(queryKeys.me)?.fetchStatus).toBe("idle"));

    // The person stays signed out: the answer was asked for before the sign-out, so it
    // says nothing about the session that is now in place.
    expect(result.current.status).toBe("anonymous");
    expect(result.current.me).toBeNull();
  });

  it("keeps the person signed out when the sign-in fails and a late /me lands after it", async () => {
    const { api, queryClient, result } = setup();
    await waitFor(() => expect(result.current.status).toBe("anonymous"));

    // A shared browser: the admin is signed in already.
    await act(async () => {
      await result.current.signIn(SEEDED_ADMIN_ID);
    });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));

    // The service refuses the next development sign-in.
    const realDevLogin = api.devLogin.bind(api);
    vi.spyOn(api, "devLogin").mockImplementation(async (userId: string) => {
      await realDevLogin(userId);
      throw new ApiError(401, "invalid_token");
    });

    // A /me goes out while the sign-in is in flight, and answers with the old account.
    const poll = holdNextMe(api);
    const meBeforeTheSignIn = await poll.realMe();

    let signIn: Promise<MeResponse> | undefined;
    act(() => {
      signIn = result.current.signIn(SEEDED_PARTICIPANT_ID);
    });
    // A poll goes out now, while the sign-in is still in flight.
    poll.holdTheNextOne();
    act(() => {
      void result.current.refresh();
    });
    await act(async () => {
      await signIn?.catch(() => undefined);
    });

    // The poll's answer lands now, after the sign-in has failed.
    await act(async () => {
      poll.answer(meBeforeTheSignIn);
    });
    // The answer has been dealt with, one way or the other.
    await waitFor(() => expect(queryClient.getQueryState(queryKeys.me)?.fetchStatus).toBe("idle"));

    // The person stays signed out: a failed sign-in leaves the screens signed out, and
    // the answer was asked for before it failed.
    expect(result.current.status).toBe("anonymous");
    expect(result.current.me).toBeNull();
  });
});
