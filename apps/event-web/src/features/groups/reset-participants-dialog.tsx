import { useState } from "react";

import { describeError } from "@/api/errors";
import { CornerBrackets } from "@/components/look/corner-brackets";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useGroupBoardBusy, useGroupBoardChange } from "@/features/groups/use-group-board";

/**
 * The reset of every participant (BAC-202). It always asks first, as the groups' Reset does, since
 * it can't be undone. Radix mounts the content only once it opens, so each opening starts without
 * the last one's error.
 */
export function ResetParticipantsDialog() {
  const [open, setOpen] = useState(false);
  const busy = useGroupBoardBusy();
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" disabled={busy}>
          Reset all participants
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <CornerBrackets />
        <ResetParticipantsConfirm onDone={() => setOpen(false)} />
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ResetParticipantsConfirm({ onDone }: { onDone: () => void }) {
  const reset = useGroupBoardChange();
  const [error, setError] = useState<string | null>(null);

  async function handleConfirm() {
    setError(null);
    try {
      await reset.mutateAsync({ type: "resetParticipants" });
      onDone();
    } catch (caught) {
      setError(describeError(caught));
    }
  }

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Reset all participants?</AlertDialogTitle>
        <AlertDialogDescription>
          Participants sign out of this event and lose their profiles, answers, stamps, connections,
          requests and group places. They keep ownership of their tokens. Organisers and map screens
          stay signed in. Stations, groups and settings stay. This can't be undone.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {error ? (
        <p role="alert" className="text-sm text-destructive-text">
          {error}
        </p>
      ) : null}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={reset.busy}>Cancel</AlertDialogCancel>
        {/* AlertDialogAction is a Close, so preventDefault holds the alert open until the call
            has answered, and a refusal has somewhere to show. */}
        <AlertDialogAction
          disabled={reset.busy}
          onClick={(event) => {
            event.preventDefault();
            void handleConfirm();
          }}
        >
          {reset.isPending ? "Resetting" : "Reset"}
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}
