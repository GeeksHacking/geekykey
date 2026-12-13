import { and, asc, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import type { Db } from "../db/pool.ts";
import type { ConnectionsGame } from "./connections.ts";
import {
  loadChallenge,
  loadConnectAcross,
  loadPhrase,
  loadShowcase,
  savePhrase,
} from "./event-settings.ts";
import type { Tx } from "./games.ts";
import { countCompleted, dealWords, loadDealtWords, takeWordsBack } from "./phrase.ts";
import { groupAllocation, groupMembers, participantGroups, users } from "./schema.ts";

/*
  Participant groups (.scratch/participant-groups/spec.md): organizers make
  groups, participants join, and allocation places whoever has joined. Each
  participant is in at most one group, since group_members has one row each.
  All the placement rules live here, and the routes hold none.
*/

/**
 * The accounts kept out of every group (the spec's user story 52). Someone
 * added to the local list keeps their row but no read counts or shows it.
 * Portal promotion removes the row so games also stop using the placement.
 */
export type Organizers = ReadonlySet<string>;

/** Leaves out the rows of group_members that belong to organizers. */
function participantsOnly(organizers: Organizers) {
  return organizers.size === 0 ? undefined : notInArray(groupMembers.userId, [...organizers]);
}

/** The one row of group_allocation. */
const ALLOCATION_ROW = 1;

/** A group as the organizers' board lists it. */
export type EventGroup = Awaited<ReturnType<typeof loadGroupBoard>>["groups"][number];

/**
 * Locks the allocation row until `tx` ends, making it first if the
 * evening-before clear has emptied its table, and gives when allocation
 * started. Every write that changes who is in a group calls this first, so
 * those writes take turns, across the service's instances too (the spec's
 * "Concurrency").
 *
 * On TiDB, a plain read after this sees the database as it was before the lock
 * was waited for, so every read after it is a locking read as well
 * (tap-pipeline.ts says more, at #lockStation).
 */
export async function lockAllocation(tx: Tx): Promise<{ startedAt: string | null }> {
  await tx
    .insert(groupAllocation)
    .values({ id: ALLOCATION_ROW })
    // The row already being there is no failure. Never INSERT IGNORE, as user-kinds.ts says.
    .onDuplicateKeyUpdate({ set: { id: sql`${groupAllocation.id}` } });
  const [row] = await tx
    .select({ startedAt: groupAllocation.startedAt })
    .from(groupAllocation)
    .where(eq(groupAllocation.id, ALLOCATION_ROW))
    .for("update");
  return { startedAt: row?.startedAt ?? null };
}

/** What an organizer sets on a group. */
export interface GroupFields {
  name: string;
  tags: string[];
  location: string | null;
  capacity: number | null;
}

/** Whether two names would confuse participants: the same, whatever their capitals. */
function sameGroupName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Makes a group with this name, or gives `"name_taken"` when another has it,
 * whatever its capitals. The check is here rather than in a collation, since
 * the ones that ignore case treat every emoji as the same character. It takes
 * the allocation lock, so of two at once, the second sees the first.
 */
export async function createGroup(
  db: Db,
  fields: GroupFields,
  now: Date,
): Promise<EventGroup | "name_taken"> {
  return db.transaction(async (tx) => {
    await lockAllocation(tx);
    const taken = await tx
      .select({ name: participantGroups.name })
      .from(participantGroups)
      .for("update");
    if (taken.some((group) => sameGroupName(group.name, fields.name))) return "name_taken";
    const group = { id: crypto.randomUUID(), ...fields };
    await tx.insert(participantGroups).values({ ...group, createdAt: now.toISOString() });
    // Nobody is in it yet, so it has reached no other group.
    return { ...group, members: [], reachedGroupIds: [] };
  });
}

/**
 * Sets every field of the group `id`, or gives `"not_found"` when there's no such group, or
 * `"name_taken"` when another group has the name, whatever its capitals. It moves nobody,
 * even when the capacity drops below the group's size, since nothing rebalances by itself (the
 * spec's "Placement rules"). It takes the allocation lock, as createGroup() does, so an edit
 * and a create at once can't both take one name.
 */
export async function editGroup(
  db: Db,
  id: string,
  fields: GroupFields,
): Promise<"not_found" | "name_taken" | null> {
  return db.transaction(async (tx) => {
    await lockAllocation(tx);
    const groups = await tx
      .select({ id: participantGroups.id, name: participantGroups.name })
      .from(participantGroups)
      .for("update");
    if (!groups.some((group) => group.id === id)) return "not_found";
    if (groups.some((group) => group.id !== id && sameGroupName(group.name, fields.name))) {
      return "name_taken";
    }
    await tx.update(participantGroups).set(fields).where(eq(participantGroups.id, id));
    return null;
  });
}

/**
 * Deletes the group `id` and sends its members back to waiting, to be placed at the next
 * Allocate, or gives `"not_found"` when there's no such group. Nobody else moves.
 */
export async function deleteGroup(db: Db, id: string): Promise<"not_found" | null> {
  return db.transaction(async (tx) => {
    await lockAllocation(tx);
    const [group] = await tx
      .select({ id: participantGroups.id })
      .from(participantGroups)
      .where(eq(participantGroups.id, id))
      .for("update");
    if (!group) return "not_found";
    await tx
      .update(groupMembers)
      .set({ groupId: null, placedAt: null, how: null })
      .where(eq(groupMembers.groupId, id));
    await tx.delete(participantGroups).where(eq(participantGroups.id, id));
    return null;
  });
}

/**
 * Joins the user. Before allocation has started, they wait. After it has, they
 * are a latecomer, placed at once by the spec's "Placement rules" without the
 * shuffle, or left waiting when there's no group, and given a word of the phrase
 * if one is set (BAC-169). Someone who has already joined keeps their place. The allocation lock makes many joins at once take
 * turns, so each sees the sizes the one before left.
 */
export async function joinGroups(
  db: Db,
  userId: string,
  now: Date,
  organizers: Organizers,
  hackathon?: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const { startedAt } = await lockAllocation(tx);
    if (hackathon) {
      const [user] = await tx
        .select({ permissions: users.permissions })
        .from(users)
        .where(eq(users.id, userId))
        .for("update");
      if (user?.permissions?.hackathon_id === hackathon && user.permissions.organizer_role) return;
    }
    const [already] = await tx
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(eq(groupMembers.userId, userId))
      .for("update");
    if (already) return;

    const joinedAt = now.toISOString();
    const place =
      startedAt === null
        ? undefined
        : choosePlace((await loadPlacesAndMembers(tx, organizers)).places);
    await tx
      .insert(groupMembers)
      .values(
        place
          ? { userId, joinedAt, groupId: place.id, placedAt: joinedAt, how: "latecomer" }
          : { userId, joinedAt },
      );
    if (place) await dealWords(tx, organizers);
  });
}

/**
 * An organizer's choice of where `userId` goes: the group `groupId`, or waiting when it's null.
 * It may pass a capacity, since an organizer's judgement overrules it (the spec's "Placement
 * rules"). Someone who hasn't joined joins now. Putting someone where they already are changes
 * nothing. It gives `"not_found"` when there's no such user or group, and `"organizer"` for an
 * account on the organizer list, which is never placed (the spec's user story 52).
 */
export async function placeMember(
  db: Db,
  userId: string,
  groupId: string | null,
  now: Date,
  organizers: Organizers,
  hackathon?: string,
): Promise<"not_found" | "organizer" | null> {
  if (organizers.has(userId)) return "organizer";
  return db.transaction(async (tx) => {
    await lockAllocation(tx);
    const [user] = await tx
      .select({ id: users.id, permissions: users.permissions })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!user) return "not_found";
    if (
      hackathon &&
      user.permissions?.hackathon_id === hackathon &&
      user.permissions.organizer_role
    )
      return "organizer";
    if (groupId !== null) {
      const [group] = await tx
        .select({ id: participantGroups.id })
        .from(participantGroups)
        .where(eq(participantGroups.id, groupId))
        .for("update");
      if (!group) return "not_found";
    }
    const [member] = await tx
      .select({ groupId: groupMembers.groupId })
      .from(groupMembers)
      .where(eq(groupMembers.userId, userId))
      .for("update");
    if (member && member.groupId === groupId) return null;

    const at = now.toISOString();
    const place =
      groupId === null
        ? { groupId: null, placedAt: null, how: null }
        : { groupId, placedAt: at, how: "organizer" as const };
    if (member) {
      await tx.update(groupMembers).set(place).where(eq(groupMembers.userId, userId));
    } else {
      await tx.insert(groupMembers).values({ userId, joinedAt: at, ...place });
    }
    // Their first group gives them a word of the phrase, which they keep in any other (BAC-169).
    if (groupId !== null) await dealWords(tx, organizers);
    return null;
  });
}

/**
 * Takes `userId` off the board, as someone who has left, so they no longer count toward a
 * group's size. They can join again, as a latecomer once allocation has started. It gives
 * `"not_found"` when they haven't joined.
 */
export async function removeMember(db: Db, userId: string): Promise<"not_found" | null> {
  return db.transaction(async (tx) => {
    await lockAllocation(tx);
    const [member] = await tx
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(eq(groupMembers.userId, userId))
      .for("update");
    if (!member) return "not_found";
    await tx.delete(groupMembers).where(eq(groupMembers.userId, userId));
    return null;
  });
}

/**
 * Readies the groups for another timed trial (the spec's user story 37): everyone leaves their
 * group and the waiting list, so each has to join again, and allocation goes back to not
 * started. The groups stay as they are. Every word of the phrase is taken back, so it is dealt
 * again as people are placed (BAC-169).
 */
export async function resetAllocation(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await lockAllocation(tx);
    await tx.delete(groupMembers);
    await takeWordsBack(tx);
    await tx
      .update(groupAllocation)
      .set({ startedAt: null })
      .where(eq(groupAllocation.id, ALLOCATION_ROW));
  });
}

/** Puts the waiting list in the order Allocate places it. */
export type Shuffle = <T>(items: T[]) => T[];

/** The fewest joined participants Allocate takes for each group, so nobody is put in one alone. */
export const MIN_PER_GROUP = 2;

/** Why Allocate placed nobody, as its 409 answers (agreement 0.14). */
export type AllocateRefusal =
  | { error: "no_groups" }
  | { error: "too_few_participants"; needed: number };

/**
 * Places everyone waiting by the spec's "Placement rules", in an order
 * `shuffle` gives, each as choosePlace() says, and moves nobody already
 * placed. The first time, it also starts allocation, and from then on
 * joinGroups() places each latecomer as they join.
 *
 * It refuses, placing nobody and starting nothing, when there are no groups,
 * or fewer than 2 joined participants for each group.
 */
export async function allocateWaiting(
  db: Db,
  now: Date,
  shuffle: Shuffle,
  organizers: Organizers,
): Promise<AllocateRefusal | null> {
  return db.transaction(async (tx) => {
    const { startedAt } = await lockAllocation(tx);
    return placeWaiting(tx, startedAt, now, shuffle, organizers);
  });
}

/**
 * allocateWaiting()'s work, inside a transaction that already holds the allocation lock and
 * knows when allocation `startedAt`.
 */
async function placeWaiting(
  tx: Tx,
  startedAt: string | null,
  now: Date,
  shuffle: Shuffle,
  organizers: Organizers,
): Promise<AllocateRefusal | null> {
  const { places, members } = await loadPlacesAndMembers(tx, organizers);
  if (places.length === 0) return { error: "no_groups" };
  const refusal = tooFew(places.length, members.length);
  if (refusal) return refusal;

  const newcomers = new Map(places.map(({ id }) => [id, [] as string[]]));
  const waiting = members.filter((member) => member.groupId === null);
  for (const { userId } of shuffle(waiting)) {
    const place = choosePlace(places)!;
    place.size += 1;
    newcomers.get(place.id)!.push(userId);
  }

  const placedAt = now.toISOString();
  for (const [id, userIds] of newcomers) {
    if (userIds.length === 0) continue;
    await tx
      .update(groupMembers)
      .set({ groupId: id, placedAt, how: "allocated" })
      .where(inArray(groupMembers.userId, userIds));
  }
  if (startedAt === null) {
    await tx
      .update(groupAllocation)
      .set({ startedAt: placedAt })
      .where(eq(groupAllocation.id, ALLOCATION_ROW));
  }
  await dealWords(tx, organizers);
  return null;
}

/**
 * Sets the phrase to `words`, or turns the activity off with null (BAC-169). A phrase that
 * differs from the one set takes every word back and deals them again to everyone placed, and
 * the same phrase again changes nothing. It takes the allocation lock, so a placement at the
 * same moment deals from one phrase or the other, never both.
 */
export async function setPhrase(
  db: Db,
  words: readonly string[] | null,
  organizers: Organizers,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockAllocation(tx);
    const before = await loadPhrase(tx, { lock: true });
    if (before?.join(" ") === words?.join(" ")) return;
    await savePhrase(tx, words);
    await takeWordsBack(tx);
    await dealWords(tx, organizers);
  });
}

/** Allocate's refusal when `joined` is fewer than 2 for each of `groupCount` groups. */
function tooFew(groupCount: number, joined: number): AllocateRefusal | null {
  const needed = MIN_PER_GROUP * groupCount - joined;
  return needed > 0 ? { error: "too_few_participants", needed } : null;
}

/** What an organizer enters in the Groups screen's one-step form (BAC-138, BAC-141, BAC-146). */
export interface SplitFields {
  /** Either each group's capacity, at least MIN_PER_GROUP, or how many groups, which have none. */
  by: { peoplePerGroup: number } | { groupCount: number };
  /** Group n's location is the nth, none past the end, and any past the last group is ignored. */
  locations: (string | null)[];
}

/** Why the one-step form made nothing: Allocate's refusal, or people already in groups. */
export type SplitRefusal = AllocateRefusal | { error: "groups_exist" };

/**
 * How many groups a split by people per group makes of `joined` people (BAC-141). Rounding up puts
 * nobody over the number entered, and the cap stops anyone being alone when 2 is entered and an odd
 * number has joined. The screen's line works this out as well, in event-web's lib/group-fields.ts.
 */
function splitGroupCount(joined: number, peoplePerGroup: number): number {
  return Math.min(Math.ceil(joined / peoplePerGroup), Math.floor(joined / MIN_PER_GROUP));
}

/**
 * The Groups screen's shortcut (BAC-138, BAC-141, BAC-146): counts who has joined, makes the
 * groups, named "Group 1", "Group 2" and so on, then allocates everyone, as allocateWaiting() does.
 * By people per group, splitGroupCount() says how many, and each has that as its capacity. By
 * number of groups, each has no capacity. It all happens in one transaction, so a refusal leaves
 * nothing behind and the same form can be sent again.
 *
 * Groups already there with nobody in them, as after Reset, it replaces, names and locations
 * included, so a second trial can use different numbers. With anyone placed it refuses with
 * `groups_exist`, so it can't overwrite a live board. It also refuses with Allocate's
 * `too_few_participants` when fewer than 2 have joined for each group it would make, counting one
 * at the least. The allocation lock makes two at once take turns, and the second finds the first's
 * groups with people in them.
 */
export async function splitIntoGroups(
  db: Db,
  { by, locations }: SplitFields,
  now: Date,
  shuffle: Shuffle,
  organizers: Organizers,
): Promise<SplitRefusal | null> {
  return db.transaction(async (tx) => {
    const { startedAt } = await lockAllocation(tx);
    const { places, members } = await loadPlacesAndMembers(tx, organizers);
    if (members.some((member) => member.groupId !== null)) return { error: "groups_exist" };
    const [groupCount, capacity] =
      "groupCount" in by
        ? [by.groupCount, null]
        : [splitGroupCount(members.length, by.peoplePerGroup), by.peoplePerGroup];
    const refusal = tooFew(Math.max(groupCount, 1), members.length);
    if (refusal) return refusal;

    if (places.length > 0) {
      const replaced = places.map(({ id }) => id);
      // No participant is in one. An organizer's row may be, from before they were made one.
      await tx
        .update(groupMembers)
        .set({ groupId: null, placedAt: null, how: null })
        .where(inArray(groupMembers.groupId, replaced));
      await tx.delete(participantGroups).where(inArray(participantGroups.id, replaced));
    }
    await tx.insert(participantGroups).values(
      Array.from({ length: groupCount }, (_, i) => ({
        id: crypto.randomUUID(),
        name: `Group ${i + 1}`,
        tags: [],
        location: locations[i] ?? null,
        capacity,
        // A millisecond apart, so the board lists them in number order, oldest first.
        createdAt: new Date(now.getTime() + i).toISOString(),
      })),
    );
    return placeWaiting(tx, startedAt, now, shuffle, organizers);
  });
}

/** A group as allocation counts it, with how many are in it now. */
interface Place {
  id: string;
  capacity: number | null;
  size: number;
}

/**
 * Every group oldest first, with its size, and every participant who has joined. Call it
 * only with the allocation lock held. Its reads lock too, since on TiDB a plain
 * read after the lock could miss a join that the lock waited for.
 */
async function loadPlacesAndMembers(tx: Tx, organizers: Organizers) {
  const groups = await tx
    .select({ id: participantGroups.id, capacity: participantGroups.capacity })
    .from(participantGroups)
    .orderBy(asc(participantGroups.createdAt), asc(participantGroups.id))
    .for("update");
  const members = await tx
    .select({ userId: groupMembers.userId, groupId: groupMembers.groupId })
    .from(groupMembers)
    .where(participantsOnly(organizers))
    .orderBy(asc(groupMembers.joinedAt), asc(groupMembers.userId))
    .for("update");
  const places: Place[] = groups.map(({ id, capacity }) => ({
    id,
    capacity,
    size: members.filter((member) => member.groupId === id).length,
  }));
  return { places, members };
}

/**
 * Where the next person goes by the spec's "Placement rules": the group with
 * the fewest members that still has room, or, when every group is full, the
 * group with the fewest members. The first in `places`, the oldest, wins a tie.
 * None when there are no groups.
 */
function choosePlace(places: Place[]): Place | undefined {
  return smallest(places.filter(hasRoom)) ?? smallest(places);
}

/** Whether a group can take one more without passing its capacity. */
function hasRoom({ capacity, size }: Place): boolean {
  return capacity === null || size < capacity;
}

/** The group with the fewest members, the first in `places` on a tie, or none from an empty list. */
function smallest(places: Place[]): Place | undefined {
  return places.reduce<Place | undefined>(
    (best, place) => (best === undefined || place.size < best.size ? place : best),
    undefined,
  );
}

/** A copy of `items` in a random order (Fisher-Yates). */
export const shuffleAtRandom: Shuffle = (items) => {
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return shuffled;
};

/**
 * Each user's group as it is now, by user ID, for the connections game (BAC-140). Someone
 * who hasn't joined, or is waiting, has none, and isn't in the map. With `lock`, reads the
 * latest placement under the caller's lock (BAC-155). Otherwise a plain read, which a
 * transaction calls before its locks to see the groups as they were at its start.
 */
export async function groupsOf(db: Db | Tx, userIds: readonly string[], { lock = false } = {}) {
  const query = db
    .select({ userId: groupMembers.userId, groupId: groupMembers.groupId })
    .from(groupMembers)
    .where(inArray(groupMembers.userId, [...userIds]));
  const rows = await (lock ? query.for("update") : query);
  return groupByUser(rows);
}

/** When allocation started, or null before it has. */
async function allocationStartedAt(db: Db): Promise<string | null> {
  const [row] = await db
    .select({ startedAt: groupAllocation.startedAt })
    .from(groupAllocation)
    .where(eq(groupAllocation.id, ALLOCATION_ROW));
  return row?.startedAt ?? null;
}

/**
 * Every connection's two people, or none for an event with no connections game (BAC-167).
 * Connections stay when people move group and after Reset, so what they reach follows the groups.
 */
async function pairsOrNone(db: Db, connections: ConnectionsGame | null) {
  return connections ? connections.connectedPairs(db) : [];
}

/**
 * Which other groups each group has reached (BAC-167): a group reaches another when one of its
 * members has a connection with one of that group's, by `groupOf`, the groups as they are now.
 * Someone not in a group, or an organizer, whom `groupOf` leaves out, reaches nothing. Two people
 * in one group reach no other group.
 */
function groupsReached(
  pairs: readonly [string, string][],
  groupOf: ReadonlyMap<string, string>,
): Map<string, Set<string>> {
  const reached = new Map<string, Set<string>>();
  const add = (from: string, to: string) => {
    if (!reached.has(from)) reached.set(from, new Set());
    reached.get(from)!.add(to);
  };
  for (const [one, other] of pairs) {
    const [oneGroup, otherGroup] = [groupOf.get(one), groupOf.get(other)];
    if (!oneGroup || !otherGroup || oneGroup === otherGroup) continue;
    add(oneGroup, otherGroup);
    add(otherGroup, oneGroup);
  }
  return reached;
}

/** Each placed participant's group, by user ID, from rows with a nullable group. */
function groupByUser(members: readonly { userId: string; groupId: string | null }[]) {
  return new Map(members.flatMap(({ userId, groupId }) => (groupId ? [[userId, groupId]] : [])));
}

/**
 * Everything the organizers' Groups screen shows, groups oldest first. Each group's
 * `reachedGroupIds` are the other groups it has reached, in the board's order (BAC-167). The
 * phrase comes with how many participants in a group have every word, or is null when none is
 * set (BAC-169).
 */
export async function loadGroupBoard(
  db: Db,
  organizers: Organizers,
  connections: ConnectionsGame | null,
) {
  const [startedAt, connectAcross, challenge, showcase, words, dealt, pairs, groups, members] =
    await Promise.all([
      allocationStartedAt(db),
      loadConnectAcross(db),
      loadChallenge(db),
      loadShowcase(db),
      loadPhrase(db),
      loadDealtWords(db, organizers),
      pairsOrNone(db, connections),
      db
        .select({
          id: participantGroups.id,
          name: participantGroups.name,
          tags: participantGroups.tags,
          location: participantGroups.location,
          capacity: participantGroups.capacity,
        })
        .from(participantGroups)
        .orderBy(asc(participantGroups.createdAt), asc(participantGroups.id)),
      db
        .select({
          userId: groupMembers.userId,
          displayName: users.displayName,
          groupId: groupMembers.groupId,
          joinedAt: groupMembers.joinedAt,
          placedAt: groupMembers.placedAt,
          how: groupMembers.how,
        })
        .from(groupMembers)
        .innerJoin(users, eq(users.id, groupMembers.userId))
        .where(participantsOnly(organizers))
        .orderBy(asc(groupMembers.joinedAt), asc(groupMembers.userId)),
    ]);
  const reached = groupsReached(pairs, groupByUser(members));
  // The participants in a group now who hold a word. `members` already leaves organizers out.
  const holders = members.flatMap(({ userId, groupId }) =>
    groupId !== null && dealt.has(userId) ? [userId] : [],
  );
  return {
    startedAt,
    connectAcross,
    challenge,
    showcase,
    phrase: words && {
      text: words.join(" "),
      completedCount: countCompleted(words.length, holders, dealt, pairs),
    },
    joinedCount: members.length,
    groups: groups.map((group) => ({
      ...group,
      members: members.filter((member) => member.groupId === group.id),
      reachedGroupIds: groups
        .filter((other) => reached.get(group.id)?.has(other.id))
        .map((other) => other.id),
    })),
    waiting: members.filter((member) => member.groupId === null),
  };
}

/**
 * What a user sees of the groups: whether they've joined, and their own group
 * with its members' names. Never anyone's user ID, nor anyone else's members. An
 * organizer reads `not_joined`. The group comes with every other group that has someone in it,
 * oldest first, by name and whether this group has reached it (BAC-167). A group with nobody in
 * it can't be reached, so listing it would keep "every other group" out of reach for good.
 */
export async function loadMyGroup(
  db: Db,
  userId: string,
  organizers: Organizers,
  connections: ConnectionsGame | null,
) {
  const [startedAt, [mine]] = await Promise.all([
    allocationStartedAt(db),
    db
      .select({
        group: {
          id: participantGroups.id,
          name: participantGroups.name,
          tags: participantGroups.tags,
          location: participantGroups.location,
        },
      })
      .from(groupMembers)
      .leftJoin(participantGroups, eq(participantGroups.id, groupMembers.groupId))
      .where(eq(groupMembers.userId, userId))
      .limit(1),
  ]);
  const allocationStarted = startedAt !== null;
  if (!mine || organizers.has(userId))
    return { status: "not_joined" as const, allocationStarted, group: null };
  if (!mine.group) return { status: "waiting" as const, allocationStarted, group: null };
  const myGroupId = mine.group.id;
  const [groups, placed, pairs] = await Promise.all([
    db
      .select({ id: participantGroups.id, name: participantGroups.name })
      .from(participantGroups)
      .orderBy(asc(participantGroups.createdAt), asc(participantGroups.id)),
    // Everyone placed, for what each group has reached, and the user's own group's names.
    db
      .select({
        userId: groupMembers.userId,
        groupId: groupMembers.groupId,
        displayName: users.displayName,
      })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(and(isNotNull(groupMembers.groupId), participantsOnly(organizers)))
      .orderBy(asc(groupMembers.joinedAt), asc(groupMembers.userId)),
    pairsOrNone(db, connections),
  ]);
  const reached = groupsReached(pairs, groupByUser(placed)).get(myGroupId);
  return {
    status: "placed" as const,
    allocationStarted,
    group: {
      ...mine.group,
      members: placed
        .filter((member) => member.groupId === myGroupId)
        .map(({ displayName }) => ({ displayName })),
      otherGroups: groups
        .filter((group) => group.id !== myGroupId && placed.some((p) => p.groupId === group.id))
        .map((group) => ({ name: group.name, reached: reached?.has(group.id) ?? false })),
    },
  };
}
