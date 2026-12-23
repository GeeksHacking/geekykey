import type { AppDeps } from "./app.ts";
import type { Question } from "./event/answers.ts";
import type { GameOnStations } from "./event/games.ts";
import { answersGame } from "./games/connections/answers.ts";
import { connectionsGame } from "./games/connections/connections.ts";
import { hintHuntGame } from "./games/hint-hunt/hint-hunt.ts";
import { openSeatGame, openSeatRequests } from "./games/open-seat/open-seat.ts";
import { passport } from "./games/passport/passport.ts";
import { relayGame } from "./games/relay/relay.ts";
import { teamDuelsGame } from "./games/team-duels/team-duels.ts";

export const requires = {
  groups: [],
  networking: [],
  answers: [],
  team_duels: [],
  relay: ["groups"],
  open_seat: ["networking"],
  hint_hunt: ["groups", "answers"],
  phrase: ["groups", "networking"],
  map: [],
  avatars: [],
} as const;

export type EventModule = keyof typeof requires;

export interface EventDefinition {
  available: readonly EventModule[];
  questions?: readonly Question[];
}

/** Resolve the developer's event definition and the organiser's selection for one set of routes. */
export function configureEvent(
  event: EventDefinition = { available: [] },
  enabled: readonly EventModule[] = [],
): AppDeps {
  const modules = [...new Set(enabled)];
  for (const name of modules) {
    if (!Object.hasOwn(requires, name) || !event.available.includes(name)) {
      throw new Error(`Unavailable event module: ${name}`);
    }
    for (const dependency of requires[name]) {
      if (!modules.includes(dependency)) throw new Error(`${name} requires ${dependency}`);
    }
  }
  const questions = event.questions ?? [];
  if (modules.includes("answers") && !questions.length)
    throw new Error("answers requires questions");
  const answers = modules.includes("answers") ? answersGame(questions) : null;
  const connections = modules.includes("networking")
    ? connectionsGame(answers, {
        requestRules: modules.includes("open_seat") ? [openSeatRequests] : [],
      })
    : null;
  const teamDuels = modules.includes("team_duels") ? teamDuelsGame() : null;
  return {
    modules,
    definition: event,
    answers,
    connections,
    teamDuels,
    games(deps) {
      const games: GameOnStations[] = [{ game: passport, stations: "chosen", name: "Passport" }];
      if (teamDuels) games.push({ game: teamDuels, stations: "chosen", name: "Team duels" });
      if (modules.includes("relay"))
        games.push({ game: relayGame(deps), stations: "chosen", name: "Relay" });
      if (modules.includes("open_seat"))
        games.push({ game: openSeatGame(deps), stations: "chosen", name: "Open seat" });
      if (modules.includes("hint_hunt"))
        games.push({ game: hintHuntGame(deps), stations: "chosen", name: "Hint hunt" });
      return games;
    },
  };
}
