import { calculatePKCECodeChallenge } from "oauth4webapi";

export const PORTAL_TEST_USER = "cb0d66f9-e88a-4726-92cd-d3f037e3627d";
export const PORTAL_TEST_CLIENT = "geekykey-test";
export const PORTAL_TEST_SECRET = "local-test-client-secret";

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

const encoder = new TextEncoder();
const encodeJson = (value: object) => base64Url(encoder.encode(JSON.stringify(value)));

/** A test issuer with discovery, one test account, PKCE and signed ID tokens. */
export async function fakePortal(issuer: string, redirectUri: string) {
  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: Uint8Array.of(1, 0, 1),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  if (!("publicKey" in keys)) throw new Error("Expected a signing key pair");
  const { publicKey, privateKey } = keys;
  const jwk = {
    ...(await crypto.subtle.exportKey("jwk", publicKey)),
    alg: "RS256",
    kid: "local",
    use: "sig",
  };
  const codes = new Map<string, URLSearchParams>();
  const tokenOverrides: Record<string, unknown> = {};
  const userInfoOverrides: Record<string, unknown> = {};
  const roles = new Map<string, "Admin" | "Volunteer" | null>();
  const tokens = new Set<string>();
  let authorizations = 0;
  const idTokenOverrides: Record<string, unknown> = {};

  function error(code: string) {
    return Response.json({ error: code }, { status: 400 });
  }

  async function respond(url: URL, body?: URLSearchParams, authorization?: string | null) {
    switch (url.pathname) {
      case "/.well-known/openid-configuration":
        return Response.json({
          issuer,
          authorization_endpoint: new URL("/connect/authorize", issuer).href,
          token_endpoint: new URL("/connect/token", issuer).href,
          jwks_uri: new URL("/.well-known/jwks", issuer).href,
          authorization_response_iss_parameter_supported: true,
          code_challenge_methods_supported: ["S256"],
          id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["client_secret_post"],
        });
      case "/.well-known/jwks":
        return Response.json({ keys: [jwk] });
      case "/connect/authorize": {
        const query = url.searchParams;
        if (
          query.get("client_id") !== PORTAL_TEST_CLIENT ||
          query.get("redirect_uri") !== redirectUri ||
          query.get("response_type") !== "code" ||
          !["openid profile", "openid profile roles"].includes(query.get("scope") ?? "") ||
          query.get("code_challenge_method") !== "S256" ||
          !query.has("code_challenge") ||
          !query.has("state") ||
          !query.has("nonce")
        )
          return error("invalid_request");
        authorizations++;
        const code = crypto.randomUUID();
        codes.set(code, query);
        const callback = new URL(redirectUri);
        callback.search = new URLSearchParams({
          code,
          state: query.get("state")!,
          iss: issuer,
        }).toString();
        return Response.redirect(callback.href, 303);
      }
      case "/connect/token": {
        if (
          body?.get("client_id") !== PORTAL_TEST_CLIENT ||
          body.get("client_secret") !== PORTAL_TEST_SECRET
        ) {
          return error("invalid_client");
        }
        const code = body.get("code") ?? "";
        const query = codes.get(code);
        if (
          !query ||
          body.get("grant_type") !== "authorization_code" ||
          body.get("redirect_uri") !== redirectUri ||
          (await calculatePKCECodeChallenge(body.get("code_verifier") ?? "")) !==
            query.get("code_challenge")
        ) {
          return error("invalid_grant");
        }
        codes.delete(code);
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: issuer,
          aud: PORTAL_TEST_CLIENT,
          sub: PORTAL_TEST_USER,
          name: "Ada Lim",
          iat: now,
          exp: now + 300,
          nonce: query.get("nonce"),
          ...idTokenOverrides,
        };
        const unsigned = `${encodeJson({ alg: "RS256", kid: jwk.kid })}.${encodeJson(claims)}`;
        const signature = await crypto.subtle.sign(
          "RSASSA-PKCS1-v1_5",
          privateKey,
          encoder.encode(unsigned),
        );
        const token = crypto.randomUUID();
        if (query.get("scope") === "openid profile roles") tokens.add("Bearer " + token);
        return Response.json({
          expires_in: 3600,
          id_token: `${unsigned}.${base64Url(new Uint8Array(signature))}`,
          access_token: token,
          token_type: "Bearer",
          ...tokenOverrides,
        });
      }
      case "/connect/userinfo": {
        if (!tokens.has(authorization ?? "")) return new Response(null, { status: 403 });
        const hackathon_id = url.searchParams.get("hackathon_id");
        if (!hackathon_id) return error("invalid_request");
        return Response.json({
          sub: PORTAL_TEST_USER,
          hackathon_id,
          organizer_role: roles.get(hackathon_id) ?? null,
          ...userInfoOverrides,
        });
      }
      default:
        return new Response(null, { status: 404 });
    }
  }

  return {
    respond,
    idTokenOverrides,
    tokenOverrides,
    roles,
    userInfoOverrides,
    get authorizations() {
      return authorizations;
    },
  };
}
