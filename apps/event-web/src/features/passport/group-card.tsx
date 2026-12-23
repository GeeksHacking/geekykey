import { enabled } from "@/lib/event-modules";
import { type ReactNode, useEffect } from "react";

import { describeError } from "@/api/errors";
import { InlineQueryError } from "@/components/layout/inline-query-error";
import { StaleDataNote } from "@/components/layout/stale-data-note";
import { CornerBrackets } from "@/components/look/corner-brackets";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MyGroupDetails } from "@/features/passport/my-group-details";
import { NamePrompt } from "@/features/passport/name-prompt";
import { useJoinGroups } from "@/features/passport/use-join-groups";
import { useMyGroup } from "@/features/passport/use-my-group";
import { useNamePromptSkip } from "@/features/passport/use-name-prompt-skip";
import { showStaleNote } from "@/lib/rate-limit";
import { useMe, useSession } from "@/lib/session";

function Frame({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="relative rounded-lg border bg-card p-4">
      <CornerBrackets />
      <p className="look-label text-muted-foreground">{label}</p>
      {children}
    </section>
  );
}

/** The card's loading state, from the first read through a join on arrival. */
function Loading() {
  return (
    <div
      className="space-y-2 rounded-lg border bg-card p-4"
      role="status"
      aria-label="Loading your group"
    >
      <Skeleton className="h-3 w-20" />
      <Skeleton className="h-5 w-48" />
    </div>
  );
}

/**
 * The top of the participant's dashboard (spec: participant groups): the name prompt while
 * they have no name, then a Join button until they join, then that they're waiting, then their
 * group, with its location, tags and members' names. A token arrival can join after setup.
 * Someone who joins after Allocate sees their group at
 * once, or, left waiting, to ask an organiser.
 */
export function GroupCard() {
  const { me } = useMe();
  const namePrompt = useNamePromptSkip(me.user.id);
  return (
    <div className="space-y-3">
      {!me.user.has_name && !namePrompt.skipped ? (
        <NamePrompt
          showAvatar={enabled(me, "avatars")}
          userId={me.user.id}
          onSkip={namePrompt.skip}
        />
      ) : null}
      <GroupCardBody />
    </div>
  );
}

/** The card's join state, below the name prompt. */
function GroupCardBody() {
  const { me } = useMe();
  const { groupJoinFor, takeGroupJoin } = useSession();
  const shouldJoin =
    me.user.role === "participant" && me.user.has_name && groupJoinFor === me.user.id;
  const myGroup = useMyGroup();
  const {
    mutate: joinGroups,
    isPending: joinPending,
    isError: joinFailed,
    error: joinError,
  } = useJoinGroups();
  const refetch = () => void myGroup.refetch();

  const status = myGroup.data?.status;
  useEffect(() => {
    if (!shouldJoin || !status || !takeGroupJoin?.()) return;
    if (status === "not_joined") joinGroups();
  }, [shouldJoin, status, takeGroupJoin, joinGroups]);

  if (!myGroup.data) {
    return myGroup.isError ? (
      <InlineQueryError
        error={myGroup.error}
        onRetry={refetch}
        title="Your group couldn't be loaded."
      />
    ) : (
      <Loading />
    );
  }

  if (status === "not_joined" && shouldJoin) return <Loading />;
  const { allocation_started, group } = myGroup.data;
  // What a failed poll means, kept with the last answer so a card isn't lost to it.
  const pollProblem = !myGroup.isError ? null : showStaleNote(myGroup.error, true) ? (
    <StaleDataNote onRetry={refetch} />
  ) : (
    <InlineQueryError
      error={myGroup.error}
      onRetry={refetch}
      title="Your group's updates are delayed."
    />
  );

  return (
    <div className="space-y-3">
      {pollProblem}
      {status === "placed" && group ? (
        <Frame label="Your group">
          <MyGroupDetails group={group} />
        </Frame>
      ) : status === "waiting" ? (
        <Frame label="Groups">
          <p className="type-lead mt-1">You&apos;re waiting for a group.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {/* After Allocate, someone waits only when there was no group to put them in, an
                organiser sent them back, or their group was deleted. */}
            {allocation_started
              ? "Ask an organiser to put you in one."
              : "It will show here. You don't need to do anything else."}
          </p>
        </Frame>
      ) : (
        <Frame label="Groups">
          <p className="mt-1 text-sm text-muted-foreground">
            Press Join when you&apos;re at the event, and you&apos;ll be put in a group.
          </p>
          <Button
            type="button"
            className="mt-3"
            disabled={joinPending}
            onClick={() => joinGroups()}
          >
            Join
          </Button>
          {joinFailed ? (
            <p role="alert" className="mt-2 text-sm text-destructive-text">
              {describeError(joinError)}
            </p>
          ) : null}
        </Frame>
      )}
    </div>
  );
}
