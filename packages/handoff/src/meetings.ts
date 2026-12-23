import { z } from "zod";
import { avatarLook } from "./avatar.ts";
import { tokenKind } from "./taps.ts";

/** A user ID, as the hand-off's taps carry one (the agreement's 11.2). */
const userId = z.string().min(1).max(128);

/**
 * The meeting hand-off, `POST /geekykey/v1/meetings`: a user tapped their
 * phone on someone else's token, one half of a connection, which sends the
 * owner a connection request or accepts theirs (the agreement's 11.10). Sent
 * only to an Event Service whose entry in EVENT_SERVICES takes meetings.
 */
export const meetingsRequest = z
  .object({
    user_id: userId.describe("The user who tapped"),
    user_token_ref: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .optional(),
    owner_token_ref: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .optional(),
    user_kind: tokenKind.describe(
      "The kind of the tapper's own token claimed first, or null for none",
    ),
    owner_id: userId.describe("The owner of the token tapped, never the user who tapped"),
    owner_kind: tokenKind.describe("The kind of the token tapped, or null for none"),
  })
  .refine(({ user_id, owner_id }) => user_id !== owner_id, {
    message: "owner_id must not be user_id",
    path: ["owner_id"],
  });

/** What an Event Service answers a half with (the agreement's 11.10). */
export const MEETING_STATUSES = [
  "answers_needed",
  "waiting",
  "connected",
  "already_connected",
  "same_kind",
  "no_kind",
  "same_group",
  "no_group",
] as const;

export type MeetingStatus = (typeof MEETING_STATUSES)[number];

/** The meeting hand-off's answer. */
export const meetingsAnswer = z.object({
  status: z
    .enum(MEETING_STATUSES)
    .describe(
      "answers_needed: the tapper, or the sender of an older request being accepted, must finish their name and answers; no new half is kept and an existing request stays. " +
        "waiting: the owner has a connection request, which waits until they answer it. " +
        "connected: the half accepted the owner's request. " +
        "already_connected: the two were connected before. same_kind: connecting across token kinds, " +
        "both have a kind and the kinds are equal, so no request is sent. no_kind: connecting " +
        "across token kinds, either person has no kind, so no request is sent. same_group: connecting across groups, the two " +
        "are in the same group, so nothing is kept. no_group: connecting across groups, and " +
        "either isn't in a group, so nothing is kept",
    ),
  // No longest length: 8.7's limit is on a name the user sets, and a name from a login can be
  // longer. A previous Event Service sends no name, so it reads as null.
  owner_name: z
    .string()
    .min(1)
    .nullable()
    .default(null)
    .describe(
      "The owner's current name, which the token page shows so that people notice swapped " +
        "tokens, or null when they have no name of their own or this Event Service has never " +
        "seen them",
    ),
  // No longest length: 8.7's limit is checked when the user writes a bio, and a bio this schema
  // refused would turn every tap on that person into `unavailable`. A previous Event Service
  // sends none, so it reads as null.
  owner_bio: z
    .string()
    .min(1)
    .nullable()
    .default(null)
    .describe(
      "The owner's current bio, which the token page shows under their name, or null when they " +
        "have none or this Event Service has never seen them",
    ),
  // The agreement's sections 1 and 11.10: a previous Event Service sends none. An unreadable
  // look reads as null too, so it never turns the whole meeting into `unavailable`.
  owner_avatar: avatarLook
    .nullable()
    .default(null)
    .catch(null)
    .describe("The owner's current avatar look, or null when none is available"),
});

export type MeetingsRequest = z.infer<typeof meetingsRequest>;
export type MeetingsAnswer = z.infer<typeof meetingsAnswer>;
