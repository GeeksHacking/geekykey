import { AccountSockets, VisitSockets } from "../src/social/sockets.ts";
import type { Channels } from "../src/social/live.ts";
import { guestArt } from "./guest-room.ts";
export { default, StationSockets } from "../src/worker.ts";

type Bindings = Channels & { TEST_LIVE_DB: D1Database };
export class TestAccounts extends AccountSockets {
  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env.TEST_LIVE_DB, env);
  }
}
export class TestGames extends VisitSockets {
  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env.TEST_LIVE_DB, env, guestArt());
  }
}
