import { claimsStandInRoutes } from "./claims-stand-in/routes.ts";
import { showcaseGames, showcaseTeamDuels } from "./showcase/games.ts";
import { showcaseAnswers, showcaseConnections } from "./showcase/questions.ts";
import { start } from "./start.ts";

start(
  {
    games: showcaseGames,
    answers: showcaseAnswers,
    connections: showcaseConnections,
    teamDuels: showcaseTeamDuels,
  },
  {
    secret: "CLAIMS_STAND_IN_KEY",
    mount(app, key) {
      app.route("/claims-stand-in/v1", claimsStandInRoutes({ key }));
    },
  },
);
