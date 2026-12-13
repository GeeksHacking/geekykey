import { Hono } from "hono";
import { z } from "zod";
import type { Claims } from "./claims.ts";
import type { Config } from "./config.ts";
import { userIdSchema } from "./lib/user-id.ts";
import { jsonBody } from "./lib/validate.ts";
import { loginFailure } from "./login-failure.ts";
import { portalRoutes } from "./portal-routes.ts";
import type { Send } from "./service-request.ts";
import { clearSession, issueSession, type SessionOptions } from "./session.ts";

const devLoginSchema = z.object({ user_id: userIdSchema });

export function authRoutes(
  session: SessionOptions,
  config: Config,
  send: Send,
  claims: Claims,
  claimsDeadlineMs: number,
) {
  const app = new Hono();

  if (config.portal) {
    app.route(
      "/",
      portalRoutes(session, config.portal, config.eventServices, send, claims, claimsDeadlineMs),
    );
  } else {
    app.get("/login", (c) => loginFailure(c, { error: "login_unavailable" }, 503));
  }

  if (config.devAuthEnabled && !config.portal) {
    app.post("/dev-login", jsonBody(devLoginSchema), async (c) => {
      await issueSession(c, { userId: c.req.valid("json").user_id, name: null }, session);
      return c.body(null, 204);
    });
  }

  app.post("/logout", (c) => {
    clearSession(c, session);
    return c.body(null, 204);
  });

  return app;
}
