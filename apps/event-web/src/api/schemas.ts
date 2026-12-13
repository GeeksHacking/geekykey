import { isSafeReturnTo } from "@/lib/return-path";
import * as z from "zod/mini";

import { NetworkError } from "@/api/errors";
import { ACCEPT_CONNECTION_REQUEST_STATUSES, CHALLENGES, CONNECT_ACROSS } from "@/api/types";
import type {
  AcceptConnectionRequestResponse,
  ConnectionChallenge,
  ResetParticipantsResponse,
  ShowcaseSetting,
  ConnectionRule,
  EventGroup,
  EventStationBoardResponse,
  FallbackTapResponse,
  GroupBoardResponse,
  ListTapsResponse,
  MapResponse,
  MapRelayResponse,
  MapHintHuntResponse,
  MeResponse,
  MyGroupResponse,
  PlayReactionResponse,
  SetStationPassportResponse,
  StationKeyResponse,
  StationResponse,
  StatsResponse,
  UpdateMeResponse,
} from "@/api/types";

/*
  The response schemas below are exported for the Event Service's route tests, which import
  this file by path and parse their answers with them
  (apps/event-service/src/test-helpers.ts). TypeScript cannot see that caller, so a
  dead-export sweep must leave those alone.
*/

export const loginLinkResponseSchema = z.object({
  return_to: z.string().check(z.refine(isSafeReturnTo)),
  join_group_for: z.nullable(z.string().check(z.minLength(1), z.maxLength(128))),
});

export const parseLoginLinkResponse = (input: unknown) =>
  parseOrganizerResponse(loginLinkResponseSchema, input);

const isoTimestamp = z.iso.datetime({ offset: true });
const role = z.enum(["participant", "organizer", "volunteer"]);
export const fallbackStationsSchema = z.object({
  stations: z.array(z.object({ id: z.string(), name: z.string(), online: z.boolean() })),
});
export const parseFallbackStations = (input: unknown) =>
  parseOrganizerResponse(fallbackStationsSchema, input);
const tapStatus = z.enum(["accepted", "cooldown", "no_game"]);
const tapSource = z.enum(["nfc", "qr_fallback"]);

// BAC-191. The service checks the shape, not the keys, so a new colour on the screens needs no deploy.
const avatarLookSchema = z.object({
  character: z.string(),
  skin: z.string(),
  hair: z.string(),
  suit: z.string(),
});

const userSchema = z.object({
  id: z.string(),
  display_name: z.nullable(z.string()),
  role,
  has_name: z.boolean(),
  answers: z.record(z.string(), z.string()),
  // BAC-147. A missing value reads as none, so the screens work with a service from before it.
  bio: z.prefault(z.nullable(z.string()), null),
  contact_line: z.prefault(z.nullable(z.string()), null),
  avatar: z.prefault(z.nullable(avatarLookSchema), null),
});

const questionSchema = z.object({
  id: z.string(),
  text: z.string(),
  choices: z.array(z.object({ id: z.string(), text: z.string() })),
});

const reactionPlay = z.enum(["not_played", "played", "early", "missed"]);
const reactionMs = z.nullable(z.int().check(z.gte(1), z.lte(120_000)));

// BAC-156, for the next agreement version, sections 8.1 and 8.11.
const reactionSchema = z.object({
  play_by: isoTimestamp,
  your_play: reactionPlay,
  your_ms: reactionMs,
  their_play: reactionPlay,
  their_ms: reactionMs,
  result: z.nullable(z.enum(["win", "loss"])),
});

const connectionSchema = z.object({
  // BAC-156. A previous service sends no ID, and its connections have no reaction test to play.
  id: z.prefault(z.nullable(z.string()), null),
  connected_at: isoTimestamp,
  // BAC-136. A missing name reads as none, so the screens work with a service from before it.
  display_name: z.prefault(z.nullable(z.string()), null),
  bio: z.prefault(z.nullable(z.string()), null),
  contact_line: z.prefault(z.nullable(z.string()), null),
  avatar: z.prefault(z.nullable(avatarLookSchema), null),
  kind: z.nullable(z.string()),
  match: z.nullable(z.int().check(z.gte(0), z.lte(100))),
  // BAC-150, approved for the next agreement version, section 8.1. A previous service sends no dice.
  dice: z.prefault(
    z.nullable(
      z.object({
        your_roll: z.int().check(z.gte(1), z.lte(6)),
        their_roll: z.int().check(z.gte(1), z.lte(6)),
        result: z.enum(["win", "loss"]),
      }),
    ),
    null,
  ),
  reaction: z.prefault(z.nullable(reactionSchema), null),
  // BAC-169, agreement 0.14. Missing with no phrase to see.
  word: z.optional(z.nullable(z.object({ text: z.string(), already_had: z.boolean() }))),
  shared: z.nullable(z.array(z.string())),
  shared_at: isoTimestamp,
});

const connectionRequestSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  // BAC-151. A missing bio reads as none, so the screens work with a service from before it.
  bio: z.prefault(z.nullable(z.string()), null),
  avatar: z.prefault(z.nullable(avatarLookSchema), null),
  requested_at: isoTimestamp,
});

// BAC-190, for the agreement version after 0.14. Missing when the event has no open seat.
const openSeatSchema = z.object({
  status: z.enum(["open", "taken", "closed"]),
  role: z.enum(["sitter", "taker"]),
  station_id: z.string(),
  booth: z.nullable(z.string()),
  opened_at: isoTimestamp,
  closes_at: isoTimestamp,
  taken_at: z.nullable(isoTimestamp),
  other_display_name: z.nullable(z.string()),
  prompt: z.nullable(z.string()),
});

const stampSchema = z.object({
  station_id: z.string(),
  name: z.string(),
  location: z.nullable(z.string()),
  points: z.int().check(z.nonnegative()),
  link: z.nullable(z.string()),
  earned_at: z.nullable(isoTimestamp),
});

const meTapSchema = z.object({
  id: z.int(),
  station_id: z.string(),
  station_name: z.nullable(z.string()),
  status: tapStatus,
  source: tapSource,
  tapped_at: z.nullable(isoTimestamp),
  received_at: isoTimestamp,
});

const eventPassportSchema = z.object({
  name: z.string(),
  location: z.nullable(z.string()),
  points: z.int().check(z.nonnegative()),
  link: z.nullable(z.string()),
  added_at: isoTimestamp,
});

const eventStationBoardStationSchema = z.object({
  id: z.string(),
  label: z.string(),
  created_at: isoTimestamp,
  disabled_at: z.nullable(isoTimestamp),
  game: z.nullable(z.string()),
  game_fixed: z.boolean(),
  booth: z.nullable(z.string()),
  passport: z.nullable(eventPassportSchema),
  last_seen_at: z.nullable(isoTimestamp),
  online: z.boolean(),
  firmware_version: z.nullable(z.string()),
  buffered_taps: z.nullable(z.int().check(z.nonnegative())),
  reader_ok: z.nullable(z.boolean()),
  last_tap_at: z.nullable(isoTimestamp),
});

export const eventStationBoardResponseSchema: z.ZodMiniType<EventStationBoardResponse> = z.object({
  stations: z.array(eventStationBoardStationSchema),
  games: z.optional(z.array(z.object({ id: z.string(), name: z.string() }))),
});

/** Agreement 9.1. Here `station_id` sits inside `passport`, which the board's doesn't have. */
export const setStationPassportResponseSchema: z.ZodMiniType<SetStationPassportResponse> = z.object(
  {
    passport: z.extend(eventPassportSchema, { station_id: z.string() }),
  },
);

/** Agreement 9.7 and 9.8: the station as the board lists it, with the key shown once. */
export const stationKeyResponseSchema: z.ZodMiniType<StationKeyResponse> = z.object({
  station: eventStationBoardStationSchema,
  api_key: z.string(),
});

/** Agreement 9.9: the station as the board lists it, and no key. */
export const stationResponseSchema: z.ZodMiniType<StationResponse> = z.object({
  station: eventStationBoardStationSchema,
});

const count = z.int().check(z.nonnegative());

/** Agreement 9.5. */
export const statsResponseSchema: z.ZodMiniType<StatsResponse> = z.object({
  total_taps: count,
  accepted_taps: count,
  unique_participants: count,
  stations: z.array(
    z.object({
      station_id: z.string(),
      name: z.string(),
      accepted_taps: count,
      unique_participants: count,
    }),
  ),
});

/** Agreement 9.10. Has no user ID, display name or token UID, so nothing here can carry one. */
const mapResponseSchema: z.ZodMiniType<MapResponse> = z.object({
  stations: z.array(
    z.object({
      station_id: z.string(),
      game: z.nullable(z.string()),
      name: z.nullable(z.string()),
      booth: z.nullable(z.string()),
      disabled: z.boolean(),
      taps: count,
      unique_participants: count,
      last_tap_at: z.nullable(isoTimestamp),
      // BAC-190, for the agreement version after 0.14. Missing when the event has no open seat.
      open_seat_until: z.optional(z.nullable(isoTimestamp)),
    }),
  ),
  connections: z.optional(
    z.object({
      count,
      links: z.array(z.tuple([z.int(), z.int()])),
    }),
  ),
});

/** Agreement 9.13. Unknown fields are stripped, including any accidental names. */
export const mapRelayResponseSchema: z.ZodMiniType<MapRelayResponse> = z.object({
  relay: z.nullable(
    z.object({
      stations: z.array(z.string()),
      game: z.nullable(
        z.object({
          started_at: isoTimestamp,
          transfers: count,
          transfers_needed: z.union([z.literal(3), z.literal(4)]),
          calling_station_id: z.nullable(z.string()),
          waiting_station_id: z.nullable(z.string()),
          waiting_until: z.nullable(isoTimestamp),
          ended_at: z.nullable(isoTimestamp),
          complete: z.boolean(),
        }),
      ),
    }),
  ),
});

/** Agreement 9.22. Strip unknown fields, including any accidental target identity. */
export const mapHintHuntResponseSchema: z.ZodMiniType<MapHintHuntResponse> = z.object({
  hint_hunt: z.nullable(
    z.object({
      rounds: z.array(
        z.object({
          station_id: z.string(),
          opened_at: isoTimestamp,
          joining_until: isoTimestamp,
          players: count,
          started_at: z.nullable(isoTimestamp),
          hints: z.array(z.object({ question: z.string(), choice: z.string(), short: z.string() })),
          tries_left: z.int().check(z.gte(0), z.lte(3)),
          next_hint_at: z.nullable(isoTimestamp),
          ends_at: z.nullable(isoTimestamp),
          ended_at: z.nullable(isoTimestamp),
          ended_how: z.nullable(z.enum(["won", "lost_tries", "lost_time", "too_few", "no_target"])),
        }),
      ),
    }),
  ),
});

/** Agreement 9.3. The log holds stored taps only, so no `duplicate`, and each has a user. */
export const listTapsResponseSchema: z.ZodMiniType<ListTapsResponse> = z.object({
  taps: z.array(
    z.object({
      id: z.int(),
      client_tap_id: z.string(),
      station: z.object({ id: z.string(), name: z.nullable(z.string()) }),
      user: z.object({ id: z.string(), display_name: z.nullable(z.string()) }),
      status: tapStatus,
      source: tapSource,
      tapped_at: z.nullable(isoTimestamp),
      received_at: isoTimestamp,
    }),
  ),
  next_before_id: z.nullable(z.int()),
});

/** Agreement 9.4. A fallback goes only to a passport station, so it is never `no_game`. */
export const fallbackTapResponseSchema: z.ZodMiniType<FallbackTapResponse> = z.object({
  result: z.object({ id: z.int(), status: z.enum(["accepted", "cooldown"]) }),
});

/**
 * The Event Service's /me, matching MeResponse in api/types.ts.
 *
 * It has no `tokens`: version 0.2 removes them from this endpoint as one of its
 * one-off removals (API-AGREEMENT.md:58-61), and the backend stopped sending
 * them at checkpoint 3. A user's tokens are on the GeekyKey Service's /me
 * (API-AGREEMENT.md:8.4), which is a different service and a different session.
 *
 * `connection_requests` is agreement 0.14 (BAC-149). It reads a missing
 * field as none, so a screens build can run against a service that hasn't shipped it yet.
 */
export const meResponseSchema: z.ZodMiniType<MeResponse> = z.object({
  // BAC-155, agreement 0.14.
  round_wins: z.optional(z.int().check(z.nonnegative())),
  round: z.optional(
    z.nullable(
      z.object({
        id: z.string().check(z.uuid()),
        state: z.enum(["opening", "playing", "ended"]),
        closes_at: isoTimestamp,
        players: z.int().check(z.positive()),
        challenge: z.nullable(z.enum(["dice", "reaction"])),
        team: z.nullable(z.enum(["a", "b"])),
        teammates: z.array(z.string()),
        duels: z.array(
          z.object({
            id: z.string().check(z.uuid()),
            opponent: z.string(),
            dice: z.nullable(
              z.object({
                your_roll: z.int().check(z.minimum(1), z.maximum(6)),
                their_roll: z.int().check(z.minimum(1), z.maximum(6)),
                result: z.enum(["win", "loss"]),
              }),
            ),
            reaction: z.nullable(reactionSchema),
          }),
        ),
        result: z.nullable(
          z.object({
            outcome: z.enum(["win", "loss", "nobody_joined"]),
            your_team_wins: z.int().check(z.nonnegative()),
            their_team_wins: z.int().check(z.nonnegative()),
          }),
        ),
      }),
    ),
  ),
  user: userSchema,
  questions: z.nullable(z.array(questionSchema)),
  points: z.int().check(z.nonnegative()),
  stamps: z.array(stampSchema),
  recent_taps: z.array(meTapSchema),
  connection_requests: z.prefault(z.array(connectionRequestSchema), []),
  connections: z.array(connectionSchema),
  // BAC-169, agreement 0.14. Missing with no phrase to see.
  phrase: z.optional(
    z
      .object({
        words: z.array(z.nullable(z.string())).check(z.minLength(2)),
        your_word: z.int().check(z.nonnegative()),
      })
      // Their own word is always one they have, which the card names.
      .check(z.refine(({ words, your_word }) => typeof words[your_word] === "string")),
  ),
  // BAC-190, for the agreement version after 0.14. Missing when the event has no open seat.
  open_seat: z.optional(z.nullable(openSeatSchema)),
  // Agreement 9.21, for the next version. An older Event Service leaves it out.
  showcase: z.optional(z.boolean()),
});

/** Accepting a connection request's answer (BAC-149, agreement 0.14). */
export const acceptConnectionRequestResponseSchema: z.ZodMiniType<AcceptConnectionRequestResponse> =
  z.object({
    status: z.enum(ACCEPT_CONNECTION_REQUEST_STATUSES),
  });

/** A reaction test's play's answer (BAC-156, agreement 0.14, 8.11). */
export const playReactionResponseSchema: z.ZodMiniType<PlayReactionResponse> = z.object({
  reaction: reactionSchema,
});

/** PATCH /api/v1/me's answer (agreement 8.7), which goes straight into the ["me"] cache. */
export const updateMeResponseSchema: z.ZodMiniType<UpdateMeResponse> = z.object({
  user: userSchema,
});

/**
 * The Event Service's route tests import this schema by this name
 * (apps/event-service/src/test-helpers.ts), so it stays while the screens call the method
 * that answers it `updateMe`. It is the same schema.
 */
export const setDisplayNameResponseSchema = updateMeResponseSchema;

/** GET and POST /api/v1/me/group (agreement 0.14). */
export const myGroupResponseSchema: z.ZodMiniType<MyGroupResponse> = z.object({
  status: z.enum(["not_joined", "waiting", "placed"]),
  allocation_started: z.boolean(),
  group: z.nullable(
    z.object({
      id: z.string(),
      name: z.string(),
      tags: z.array(z.string()),
      location: z.nullable(z.string()),
      members: z.array(z.object({ display_name: z.string() })),
      // BAC-167, agreement 0.14; an older Event Service leaves it out.
      other_groups: z.optional(z.array(z.object({ name: z.string(), reached: z.boolean() }))),
    }),
  ),
});

/** Who may connect (BAC-140, agreement 0.14). */
const connectAcrossSchema = z.enum(CONNECT_ACROSS);

/** PUT /api/v1/admin/connections/rule's answer (BAC-140, agreement 0.14). */
export const connectionRuleSchema: z.ZodMiniType<ConnectionRule> = z.object({
  connect_across: connectAcrossSchema,
});

/** Which challenge a new connection plays (BAC-161, agreement 0.14). */
const challengeSchema = z.enum(CHALLENGES);

/** PUT /api/v1/admin/connections/challenge's answer (BAC-161, agreement 0.14). */
export const connectionChallengeSchema: z.ZodMiniType<ConnectionChallenge> = z.object({
  challenge: challengeSchema,
});

/** PUT /api/v1/admin/showcase's answer (agreement 9.21, for the next version). */
export const showcaseSettingSchema: z.ZodMiniType<ShowcaseSetting> = z.object({
  showcase: z.boolean(),
});

/** POST /api/v1/admin/participants/reset's answer (agreement 9.22, for the next version). */
export const resetParticipantsResponseSchema: z.ZodMiniType<ResetParticipantsResponse> = z.object({
  participants: z.int().check(z.nonnegative()),
});

/** A group on the organizers' board, and POST /api/v1/admin/groups's answer. */
export const eventGroupSchema: z.ZodMiniType<EventGroup> = z.object({
  id: z.string(),
  name: z.string(),
  tags: z.array(z.string()),
  location: z.nullable(z.string()),
  capacity: z.nullable(z.int()),
  members: z.array(
    z.object({
      user_id: z.string(),
      display_name: z.string(),
      joined_at: isoTimestamp,
      placed_at: isoTimestamp,
      how: z.enum(["allocated", "latecomer", "organizer"]),
    }),
  ),
  // BAC-167, agreement 0.14; an older Event Service leaves it out.
  reached_group_ids: z.optional(z.array(z.string())),
});

/** GET /api/v1/admin/groups and POST /api/v1/admin/groups/allocate. */
export const groupBoardResponseSchema: z.ZodMiniType<GroupBoardResponse> = z.object({
  allocation_started_at: z.nullable(isoTimestamp),
  connect_across: connectAcrossSchema,
  challenge: z.optional(challengeSchema),
  // Agreement 9.21, for the next version; an older Event Service leaves it out.
  showcase: z.optional(z.boolean()),
  // BAC-169, agreement 0.14; an older Event Service leaves it out.
  phrase: z.optional(
    z.nullable(z.object({ text: z.string(), completed_count: z.int().check(z.nonnegative()) })),
  ),
  joined_count: z.int(),
  groups: z.array(eventGroupSchema),
  waiting: z.array(
    z.object({ user_id: z.string(), display_name: z.string(), joined_at: isoTimestamp }),
  ),
});

export function parseEventStationBoardResponse(input: unknown): EventStationBoardResponse {
  const result = eventStationBoardResponseSchema.safeParse(input);
  if (!result.success) {
    throw new NetworkError("The server returned an unexpected station board");
  }
  return result.data;
}

export function parseMeResponse(input: unknown): MeResponse {
  const result = meResponseSchema.safeParse(input);
  if (!result.success) {
    throw new NetworkError("The server returned an unexpected response");
  }
  return result.data;
}

export function parseUpdateMeResponse(input: unknown): UpdateMeResponse {
  const result = updateMeResponseSchema.safeParse(input);
  if (!result.success) {
    throw new NetworkError("The server returned an unexpected response");
  }
  return result.data;
}

/** Checks an organizer answer against its schema, so a wrong shape fails here and not in a screen. */
function parseOrganizerResponse<T>(schema: z.ZodMiniType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new NetworkError("The server returned an unexpected response");
  }
  return result.data;
}

export const parseStatsResponse = (input: unknown) =>
  parseOrganizerResponse(statsResponseSchema, input);

export const parseMapResponse = (input: unknown) =>
  parseOrganizerResponse(mapResponseSchema, input);

export const parseListTapsResponse = (input: unknown) =>
  parseOrganizerResponse(listTapsResponseSchema, input);

export const parseFallbackTapResponse = (input: unknown) =>
  parseOrganizerResponse(fallbackTapResponseSchema, input);

export const parseStationKeyResponse = (input: unknown) =>
  parseOrganizerResponse(stationKeyResponseSchema, input);

export const parseStationResponse = (input: unknown) =>
  parseOrganizerResponse(stationResponseSchema, input);

export const parseSetStationPassportResponse = (input: unknown) =>
  parseOrganizerResponse(setStationPassportResponseSchema, input);

export const parseMyGroupResponse = (input: unknown) =>
  parseOrganizerResponse(myGroupResponseSchema, input);

export const parseEventGroup = (input: unknown) => parseOrganizerResponse(eventGroupSchema, input);

export const parseGroupBoardResponse = (input: unknown) =>
  parseOrganizerResponse(groupBoardResponseSchema, input);

export const parseConnectionRule = (input: unknown) =>
  parseOrganizerResponse(connectionRuleSchema, input);

export const parseConnectionChallenge = (input: unknown) =>
  parseOrganizerResponse(connectionChallengeSchema, input);

export const parseShowcaseSetting = (input: unknown) =>
  parseOrganizerResponse(showcaseSettingSchema, input);

export const parseResetParticipantsResponse = (input: unknown) =>
  parseOrganizerResponse(resetParticipantsResponseSchema, input);

export const parseAcceptConnectionRequestResponse = (input: unknown) =>
  parseOrganizerResponse(acceptConnectionRequestResponseSchema, input);

export const parsePlayReactionResponse = (input: unknown) =>
  parseOrganizerResponse(playReactionResponseSchema, input);

export const parseMapRelayResponse = (input: unknown) =>
  parseOrganizerResponse(mapRelayResponseSchema, input);

export const parseMapHintHuntResponse = (input: unknown) =>
  parseOrganizerResponse(mapHintHuntResponseSchema, input);
