import { readModules } from "./event/module-settings.ts";
import { configureEvent, type EventDefinition, type EventModule } from "./event-modules.ts";
import { isHintHuntGame } from "./event/hint-hunt.ts";
import { createBaseApp } from "./base-app.ts";
import { resetParticipants } from "./participant-reset.ts";
import { claimsStandInRoutes } from "./claims-stand-in/routes.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db/pool.ts";
import type { AnswersGame } from "./event/answers.ts";
import type { ConnectionsGame } from "./event/connections.ts";
import { adminRoutes } from "./event/admin-routes.ts";
import { authRoutes } from "./event/auth-routes.ts";
import { myGroupRoutes } from "./event/group-routes.ts";
import type { Shuffle } from "./event/groups.ts";
import type { GameDeps, GameOnStations } from "./event/games.ts";
import { handoffRoutes } from "./event/handoff-routes.ts";
import { isRelayGame } from "./event/relay.ts";
import { mapRoutes } from "./event/map-routes.ts";
import { meRoutes } from "./event/me-routes.ts";
import type { SessionOptions } from "./event/session-auth.ts";
import { stationMessages } from "./event/station-messages.ts";
import { participantIsReady } from "./event/participant-setup.ts";
import { isOpenSeatGame } from "./event/open-seat.ts";
import {
  HINT_HUNT_POLLS_PER_MINUTE,
  RELAY_POLLS_PER_MINUTE,
  userLimit,
} from "./event/user-limit.ts";
import type { TeamDuelsGame } from "./event/team-duels.ts";

export type AppEnv = {
  Variables: { config: Config; db: Db };
};

/** What the Event Service reaches outside itself, other than its database. */
export interface AppDeps {
  definition?: EventDefinition;
  modules?: readonly EventModule[];
  /** The HTTP call to the GeekyKey Service for station messages. Tests fake it. */
  send?: typeof fetch;
  /** A game takes what it needs when constructed, before any taps arrive (BAC-184, BAC-190). */
  games: (deps: GameDeps) => readonly GameOnStations[];
  /**
   * The clock the station board tells online stations by, and the user limit
   * counts minutes by. Tests pin it.
   */
  now?: () => Date;
  answers: AnswersGame | null;
  connections: ConnectionsGame | null;
  /** For the groups' Allocate, at random unless a test gives its own. */
  shuffle?: Shuffle;
  teamDuels: TeamDuelsGame | null;
}

/**
 * The Event Service, with every route mounted, started with its settings and
 * its database. src/server.ts serves it.
 *
 * Its routes come from two areas: the Event side (src/event/) and the claims
 * stand-in (src/claims-stand-in/). Until the stand-in goes at the switch to
 * the Portal, they share this one server, its settings and its database pool.
 * Stations call the GeekyKey Service, apps/geekykey-service, which reaches
 * both through their routes.
 *
 * The Event side's base takes the games this event runs from here, as its
 * settings name them (src/showcase/), since it imports no game itself, and
 * its answers game from the same settings.
 *
 * Deployment settings stay fixed. Modular events read the organiser selection
 * per request and rebuild the routes only when the selection changes.
 */
export function createApp(config: Config, db: Db, deps: AppDeps = configureEvent()) {
  const { now, definition } = deps;
  // Built once and shared, so every route that reads or writes a session agrees on it,
  // and counted requests share one limit per user. The relay map poll has its own (9.13).
  const session: SessionOptions = {
    secret: config.sessionSecret,
    secure: config.sessionCookieSecure,
    organizers: new Set(config.organizers),
    mapScreens: new Set(config.mapScreens),
    userLimit: userLimit(now),
  };

  const relayLimit = userLimit(now, RELAY_POLLS_PER_MINUTE);
  const hintHuntLimit = userLimit(now, HINT_HUNT_POLLS_PER_MINUTE);
  const settings = definition && { ...definition, defaults: deps.modules ?? [] };
  function routes(
    { send, modules, games: gamesForEvent, answers, connections, teamDuels, shuffle }: AppDeps,
    catalogue = settings,
  ) {
    const messages = stationMessages(config, { send });
    const games = gamesForEvent({
      db,
      now: now ?? (() => new Date()),
      answers,
      stationMessages: messages,
      connections,
      // As the meeting hand-off judges setup (handoff-routes.ts): organizers need none.
      isReady: async (tx, id) =>
        config.organizers.includes(id) || (await participantIsReady(tx, id, answers)),
    }).flatMap((entry) =>
      entry.game.id !== "team_duels" ? [entry] : teamDuels ? [{ ...entry, game: teamDuels }] : [],
    );

    const app = createBaseApp<AppEnv>();

    // Every request shares the one pool. Registered after `/` and `/api/health`,
    // so those answer without the database.
    app.use(async (c, next) => {
      c.set("config", config);
      c.set("db", db);
      await next();
    });

    // The Event side: logging in and out, and what a signed-in user sees.
    const kindOf = (ref?: string, legacy?: string | null) =>
      modules === undefined
        ? legacy
        : modules.includes("token_kinds") && ref
          ? definition?.tokenKinds?.get(ref)
          : undefined;
    app.route("/auth", authRoutes(session, config, modules?.includes("groups") ?? true, kindOf));
    const openSeat = games.map((entry) => entry.game).find(isOpenSeatGame) ?? null;
    app.route(
      "/api/v1/me",
      meRoutes({ modules, session, answers, connections, teamDuels, openSeat, now }),
    );
    if (!modules || modules.includes("groups"))
      app.route(
        "/api/v1/me/group",
        myGroupRoutes({ session, connections, networking: modules?.includes("networking"), now }),
      );
    app.route(
      "/api/v1/admin",
      adminRoutes({
        settings: catalogue,
        modules,
        session,
        games,
        connections,
        now,
        shuffle,
        resetParticipants,
      }),
    );
    if (!modules || modules.includes("map"))
      app.route(
        "/api/v1/map",
        mapRoutes({
          gameIds: modules && games.map(({ game }) => game.id),
          session,
          connections,
          relay: games.map((entry) => entry.game).find(isRelayGame) ?? null,
          relayLimit,
          hintHunt: games.map((entry) => entry.game).find(isHintHuntGame) ?? null,
          hintHuntLimit,
          openSeat,
          now,
        }),
      );
    // What the GeekyKey Service hands the Event side, with the Event Service key.
    app.route(
      "/geekykey/v1",
      handoffRoutes({
        kindOf,
        avatars: modules?.includes("avatars") ?? true,
        key: config.eventServiceKey,
        games,
        connections,
        answers,
        now,
      }),
    );

    // The claims stand-in: who owns each token, for the GeekyKey Service only.
    app.route("/claims-stand-in/v1", claimsStandInRoutes({ key: config.claimsStandInKey }));

    return app;
  }

  if (!settings || !settings.available.length) return routes(deps);
  // Keep only the latest router. In-flight requests finish on their own snapshot.
  const app = createBaseApp<AppEnv>();
  let current: { key: string; router: ReturnType<typeof routes> } | undefined;
  app.all("*", async (c) => {
    const { enabled, available } = await readModules(db, settings);
    const key = JSON.stringify([available, enabled]);
    if (current?.key !== key)
      current = {
        key,
        router: routes(
          { ...deps, ...configureEvent(settings, enabled) },
          { ...settings, available },
        ),
      };
    return current.router.fetch(c.req.raw);
  });
  return app;
}
