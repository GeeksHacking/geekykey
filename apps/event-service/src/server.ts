import { showcaseGames, showcaseTeamDuels } from "./showcase/games.ts";
import { showcaseAnswers, showcaseConnections } from "./showcase/questions.ts";
import { start } from "./start.ts";

start({
  games: showcaseGames,
  answers: showcaseAnswers,
  connections: showcaseConnections,
  teamDuels: showcaseTeamDuels,
});
