import assert from "node:assert/strict";
import { createServer } from "node:http";
import { buffer } from "node:stream/consumers";
import { timingSafeEqual } from "node:crypto";
import { readWriterLog } from "../../geekykey-web/src/features/token-kinds/read-writer-log.ts";
import { createApp as geekyKey } from "../src/app.ts";
import { loadConfig as geekyKeyConfig } from "../src/config.ts";
import { hashStationKey } from "../src/station-keys.ts";
import { fakeLimiter } from "./fake-limiter.ts";
import { fakeStationSockets } from "./fake-station-sockets.ts";
import { fakePortal, PORTAL_TEST_CLIENT, PORTAL_TEST_SECRET } from "./portal-provider.ts";

process.once(
  "message",
  async ({
    issuer,
    screens,
    claimsOrigin,
    claimsKey,
    writer,
    admin,
    viewer,
    entries,
    aKey,
    bKey,
  }) => {
    const callback = screens + "/auth/callback";
    const portal = await fakePortal(issuer, callback);
    // Node lacks the Workers extension used to compare the writer key.
    Object.assign(crypto.subtle, { timingSafeEqual });
    const key = geekyKey(
      geekyKeyConfig({
        PORTAL_OIDC_ISSUER: issuer,
        PORTAL_OIDC_REDIRECT_URI: callback,
        PORTAL_OIDC_CLIENT_ID: PORTAL_TEST_CLIENT,
        PORTAL_OIDC_CLIENT_SECRET: PORTAL_TEST_SECRET,
        EVENT_SERVICES: entries,
        EVENT_SERVICE_KEY_ALPHA: aKey,
        EVENT_SERVICE_KEY_BRAVO: bKey,
        CLAIMS_STAND_IN_URL: claimsOrigin + "/claims-stand-in/v1",
        CLAIMS_STAND_IN_KEY: claimsKey,
        TOKEN_WRITER_KEY_HASH: await hashStationKey(writer),
        SESSION_SECRET: crypto.randomUUID(),
        TOKEN_KIND_VIEWERS: [viewer],
        GEEKYKEY_ADMINS: [admin],
        MAX_TOKENS_PER_USER: 3,
        MAX_TAPS_PER_REQUEST: 500,
        TAP_DEADLINE_MS: 4000,
      }),
      {
        send: async (address, init) => {
          const url = new URL(address);
          if (url.origin === new URL(issuer).origin) return portal.respond(url, init.body);
          assert.ok(
            url.origin === claimsOrigin || entries.some((entry) => entry.url === url.origin),
            address,
          );
          return fetch(address, { ...init, redirect: "error" });
        },
        stationSockets: fakeStationSockets(),
        stationLimit: fakeLimiter(60),
        userLimit: fakeLimiter(60),
        writerLimit: fakeLimiter(60),
        tokenLimit: fakeLimiter(20),
      },
    );

    // Simulate the screen proxy and the Worker's waitUntil lifecycle.
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, screens);
      const pending = [];
      let response;
      if (url.pathname === "/connect/authorize") {
        portal.idTokenOverrides.sub = req.headers["x-fixture-user"];
        response = await portal.respond(url);
      } else if (url.pathname === "/fixture/authorizations") {
        response = Response.json(portal.authorizations);
      } else {
        response = await key.request(
          url,
          {
            method: req.method,
            headers: { ...req.headers, host: url.host },
            body: req.method === "POST" ? await buffer(req) : undefined,
          },
          {},
          { waitUntil: (task) => pending.push(task) },
        );
        await Promise.all(pending);
      }
      res.writeHead(response.status, {
        ...Object.fromEntries(response.headers),
        "set-cookie": response.headers.getSetCookie(),
      });
      res.end(Buffer.from(await response.arrayBuffer()));
    });
    const backup = readWriterLog("Uploads off\n04A1B2C3D4E5F7,S\n");
    server.listen(0, "127.0.0.1", () =>
      process.send({ url: "http://127.0.0.1:" + server.address().port, backup }),
    );
  },
);
process.on("disconnect", () => process.exit());
