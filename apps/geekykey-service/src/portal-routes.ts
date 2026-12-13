import {
  type RoleGrant,
  eventIdSchema,
  LOGIN_LAUNCH_SECONDS,
  LOGIN_LINK_NAME_MAX,
  loginKind,
  LOGIN_TRANSACTION_SECONDS,
  loginLinks,
  loginReturnPath,
  loginTransactionId,
  loginUrl,
  newLoginTransactionId,
} from "@geekykey/login-link";
import { type Context, Hono } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import * as oauth from "oauth4webapi";
import { z } from "zod";
import { type Claims, ClaimsUnavailable } from "./claims.ts";
import { issueGrant, portalUserId } from "./portal-roles.ts";
import { loginFailure } from "./login-failure.ts";
import { tokenUid } from "./lib/token-uid.ts";
import type { EventServiceEntry, PortalConfig } from "./config.ts";
import { log } from "./lib/log.ts";
import type { Send } from "./service-request.ts";
import { issueSession, readSession, type SessionOptions, type SessionUser } from "./session.ts";

const destination = z.union([
  z
    .object({
      event_id: eventIdSchema,
      transaction: loginTransactionId,
      launch: loginTransactionId.optional(),
    })
    .strict(),
  z.object({ return_to: loginReturnPath.optional() }).strict(),
]);
const launchRequest = z
  .object({
    event_id: eventIdSchema,
    uid: tokenUid.optional(),
  })
  .strict();
const eventLaunch = z.object({
  id: loginTransactionId,
  eventId: eventIdSchema,
  userId: z.string(),
  kind: loginKind.optional(),
  joinGroup: z.literal(true).optional(),
  expiresAt: z.number(),
});

const pendingLogin = z.object({
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  destination,
  expiresAt: z.number(),
});

export function portalRoutes(
  session: SessionOptions,
  portal: PortalConfig,
  events: readonly EventServiceEntry[],
  send: Send,
  claims: Claims,
  claimsDeadlineMs: number,
) {
  const app = new Hono();
  const cookieName = `${session.secure ? "__Host-" : ""}gk_portal_login`;
  const launchCookie = `${session.secure ? "__Host-" : ""}gk_event_launch`;
  const cookieOptions = { path: "/", secure: session.secure } as const;
  const configuredEvents = new Map(
    events.flatMap(({ id, key, portalSignIn, hackathonId, publicUrl }) =>
      portalSignIn && publicUrl
        ? [[id, { links: loginLinks(key, id), hackathonId, publicUrl }] as const]
        : [],
    ),
  );

  const client = { client_id: portal.clientId };
  const authenticate = oauth.ClientSecretPost(portal.clientSecret);
  const requestOptions = {
    [oauth.allowInsecureRequests]: portal.issuer.protocol === "http:",
    [oauth.customFetch]: send,
    signal: () => AbortSignal.timeout(8_000),
  };
  let metadata: oauth.AuthorizationServer | undefined;

  async function discover() {
    if (metadata) return metadata;
    const response = await oauth.discoveryRequest(portal.issuer, requestOptions);
    const server = await oauth.processDiscoveryResponse(portal.issuer, response);
    for (const endpoint of [
      server.authorization_endpoint,
      server.token_endpoint,
      server.jwks_uri,
    ]) {
      const url = loginUrl.parse(endpoint)!;
      if (portal.issuer.protocol === "https:" && url.protocol !== "https:") {
        throw new Error("Portal discovery requires HTTPS endpoints");
      }
    }
    metadata = server;
    return metadata;
  }

  function recovery(target: z.infer<typeof destination>) {
    if ("event_id" in target) {
      const event = configuredEvents.get(target.event_id);
      if (!event) return {};
      const retry = new URL("/auth/login", portal.redirectUri);
      retry.searchParams.set("event_id", target.event_id);
      retry.searchParams.set("transaction", target.transaction);
      if (target.launch) retry.searchParams.set("launch", target.launch);
      return {
        back: new URL("/login", event.publicUrl).href,
        retry: retry.pathname + retry.search,
      };
    }
    const search = target.return_to
      ? `?${new URLSearchParams({ return_to: target.return_to })}`
      : "";
    return { back: `/login${search}`, retry: `/auth/login${search}` };
  }

  async function resume(
    c: Context,
    target: z.infer<typeof destination>,
    user: SessionUser,
    permissions?: RoleGrant,
  ) {
    if (!("event_id" in target)) return c.redirect(target.return_to ?? "/", 303);

    const event = configuredEvents.get(target.event_id);
    if (!event) return loginFailure(c, { error: "not_found" }, 404);

    let context: z.infer<typeof eventLaunch> | undefined;
    if (target.launch) {
      const cookie = await getSignedCookie(c, session.secret, launchCookie);
      if (cookie) context = eventLaunch.parse(JSON.parse(cookie));
      if (
        !context ||
        context.id !== target.launch ||
        context.eventId !== target.event_id ||
        context.userId !== user.userId ||
        context.expiresAt <= Date.now()
      ) {
        return loginFailure(c, { error: "invalid_login_link" }, 401, { back: "/" });
      }
      deleteCookie(c, launchCookie, cookieOptions);
    }

    const { link } = await event.links.make({
      ...user,
      permissions,
      transactionId: target.transaction,
      launch: context?.id,
      kind: context?.kind,
      joinGroup: context?.joinGroup,
    });
    return c.redirect(`${event.publicUrl}/#login=${link}`, 303);
  }

  app.use("*", async (c, next) => {
    c.header("Referrer-Policy", "no-referrer");
    await next();
  });

  // Token buttons POST to their own origin. The Event Service only receives the launch ID.
  app.post("/event", async (c) => {
    if (c.req.header("Origin") !== portal.redirectUri.origin) {
      return loginFailure(c, { error: "forbidden" }, 403);
    }
    const input = launchRequest.safeParse(await c.req.parseBody());
    if (!input.success) {
      return loginFailure(
        c,
        {
          error: "validation_failed",
          issues: [{ path: [], message: "expected an event and optional token UID" }],
        },
        400,
      );
    }

    const event = configuredEvents.get(input.data.event_id);
    if (!event) return loginFailure(c, { error: "not_found" }, 404);
    const user = await readSession(c, session);
    if (!user || !portalUserId.test(user.userId)) {
      return loginFailure(c, { error: "unauthenticated" }, 401);
    }

    const { uid } = input.data;
    let kind: string | undefined;
    let joinGroup: true | undefined = true;
    if (uid !== undefined) {
      try {
        const owner = (await claims.ownersOf([uid], AbortSignal.timeout(claimsDeadlineMs))).get(
          uid,
        );
        kind = owner?.userId === user.userId ? (owner.kind ?? undefined) : undefined;
        joinGroup = owner?.userId === user.userId ? true : undefined;
      } catch (error) {
        if (!(error instanceof ClaimsUnavailable)) throw error;
        log("claims_unavailable", {
          user_id: user.userId,
          reason: error.reason,
          status: error.status,
        });
        return loginFailure(c, { error: "claims_unavailable" }, 503, { back: `/t/${uid}` });
      }
    }

    const id = newLoginTransactionId();
    const context = {
      id,
      eventId: input.data.event_id,
      userId: user.userId,
      kind,
      joinGroup,
      expiresAt: Date.now() + LOGIN_LAUNCH_SECONDS * 1000,
    };
    await setSignedCookie(c, launchCookie, JSON.stringify(context), session.secret, {
      ...cookieOptions,
      httpOnly: true,
      sameSite: "Lax",
      maxAge: LOGIN_LAUNCH_SECONDS,
    });
    const next = new URL("/auth/login", event.publicUrl);
    next.searchParams.set("launch", id);
    return c.redirect(next.href, 303);
  });

  app.get("/login", async (c) => {
    const target = destination.safeParse(c.req.query());
    if (!target.success)
      return loginFailure(
        c,
        {
          error: "validation_failed",
          issues: [{ path: [], message: "expected an event transaction or a local return path" }],
        },
        400,
      );
    if ("event_id" in target.data && !configuredEvents.has(target.data.event_id)) {
      return loginFailure(c, { error: "not_found" }, 404);
    }

    const user = await readSession(c, session);
    const needsRoles =
      "event_id" in target.data && configuredEvents.get(target.data.event_id)?.hackathonId;
    if (!needsRoles && user && portalUserId.test(user.userId)) {
      return resume(c, target.data, user);
    }
    if (
      "event_id" in target.data &&
      target.data.launch &&
      (!user || !portalUserId.test(user.userId))
    ) {
      return loginFailure(c, { error: "invalid_login_link" }, 401, { back: "/" });
    }

    try {
      const server = await discover();
      const transaction = {
        state: oauth.generateRandomState(),
        nonce: oauth.generateRandomNonce(),
        verifier: oauth.generateRandomCodeVerifier(),
        destination: target.data,
        expiresAt: Date.now() + LOGIN_TRANSACTION_SECONDS * 1000,
      };
      const next = new URL(server.authorization_endpoint!);
      next.search = new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: portal.redirectUri.href,
        response_type: "code",
        response_mode: "query",
        scope: needsRoles ? "openid profile roles" : "openid profile",
        state: transaction.state,
        nonce: transaction.nonce,
        code_challenge: await oauth.calculatePKCECodeChallenge(transaction.verifier),
        code_challenge_method: "S256",
      }).toString();
      await setSignedCookie(c, cookieName, JSON.stringify(transaction), session.secret, {
        ...cookieOptions,
        httpOnly: true,
        sameSite: "Lax",
        maxAge: LOGIN_TRANSACTION_SECONDS,
      });
      return c.redirect(next.href, 303);
    } catch {
      log("login_unavailable", { step: "portal_discovery" });
      return loginFailure(c, { error: "login_unavailable" }, 503, recovery(target.data));
    }
  });

  app.get("/callback", async (c) => {
    const cookie = await getSignedCookie(c, session.secret, cookieName);
    if (!cookie) return loginFailure(c, { error: "invalid_login_link" }, 401);
    const transaction = pendingLogin.parse(JSON.parse(cookie));
    const query = new URL(c.req.url).searchParams;
    if (transaction.expiresAt <= Date.now() || query.get("state") !== transaction.state) {
      return loginFailure(c, { error: "invalid_login_link" }, 401);
    }
    deleteCookie(c, cookieName, cookieOptions);

    let server: oauth.AuthorizationServer;
    try {
      server = await discover();
    } catch {
      log("login_unavailable", { step: "portal_discovery" });
      return loginFailure(
        c,
        { error: "login_unavailable" },
        503,
        recovery(transaction.destination),
      );
    }

    let user: SessionUser;
    let permissions: RoleGrant | undefined;
    try {
      const params = oauth.validateAuthResponse(server, client, query, transaction.state);
      const response = await oauth.authorizationCodeGrantRequest(
        server,
        client,
        authenticate,
        params,
        portal.redirectUri.href,
        transaction.verifier,
        requestOptions,
      );
      const tokens = await oauth.processAuthorizationCodeResponse(server, client, response, {
        expectedNonce: transaction.nonce,
      });
      await oauth.validateApplicationLevelSignature(server, response, requestOptions);
      const claims = oauth.getValidatedIdTokenClaims(tokens);
      if (!claims || !portalUserId.test(claims.sub)) {
        return loginFailure(c, { error: "invalid_token" }, 401, recovery(transaction.destination));
      }
      const target = transaction.destination;
      if ("event_id" in target) {
        const id = configuredEvents.get(target.event_id)?.hackathonId;
        if (id) {
          if (
            !tokens.expires_in ||
            (tokens.scope !== undefined && !tokens.scope.split(" ").includes("roles"))
          )
            throw new Error("Missing roles scope");
          try {
            permissions = await issueGrant(
              portal,
              send,
              target.event_id,
              id,
              claims.sub,
              tokens.access_token,
              tokens.expires_in,
            );
          } catch {
            return loginFailure(c, { error: "login_unavailable" }, 503, recovery(target));
          }
        }
      }
      const name = typeof claims.name === "string" ? claims.name.trim() : "";
      user = { userId: claims.sub, name: [...name].slice(0, LOGIN_LINK_NAME_MAX).join("") || null };
    } catch {
      // Provider errors can contain authorization codes or token data.
      log("portal_callback_failed", {});
      return loginFailure(c, { error: "invalid_token" }, 401, recovery(transaction.destination));
    }

    if (
      "event_id" in transaction.destination &&
      !configuredEvents.has(transaction.destination.event_id)
    ) {
      return loginFailure(c, { error: "not_found" }, 404);
    }
    await issueSession(c, user, session);
    return resume(c, transaction.destination, user, permissions);
  });

  return app;
}
