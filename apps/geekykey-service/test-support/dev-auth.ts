import { env } from "cloudflare:test";

// Route tests sign in through dev-login, which is available only without Portal.
export const devAuthSettings = {
  DEV_AUTH_ENABLED: true,
  PORTAL_OIDC_ISSUER: "",
  PORTAL_OIDC_CLIENT_ID: "",
  PORTAL_OIDC_CLIENT_SECRET: "",
  PORTAL_OIDC_REDIRECT_URI: "",
  EVENT_SERVICES: env.EVENT_SERVICES.map((event) => ({ ...event, portal_sign_in: false })),
};
