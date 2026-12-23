import { profile } from "@/event-profile";
import { useMemo } from "react";

import type { MeResponse } from "@/api/types";
import { PageHeading } from "@/components/layout/page-heading";
import { AvatarStage } from "@/features/passport/avatar/avatar-stage";
import { ColoursDialog } from "@/features/passport/avatar/colours-dialog";
import { DemoPieces } from "@/features/passport/avatar/demo-pieces";
import { useDressedUrl } from "@/features/passport/avatar/layers";
import { MemoryCardDialog } from "@/features/passport/avatar/memory-card-dialog";
import { demoOutfitFrom, outfitFrom } from "@/features/passport/avatar/outfit";
import { OutfitPieces } from "@/features/passport/avatar/outfit-pieces";
import { StickerButton } from "@/features/passport/avatar/sticker-button";
import { useAvatarColours } from "@/features/passport/avatar/use-avatar-colours";
import { useDemoOutfit } from "@/features/passport/avatar/use-demo-outfit";
import type { PassportChanges } from "@/features/passport/passport-changes";

interface AvatarHeroProps {
  me: MeResponse;
  /** What the last poll changed: a new connection's or win's pieces fly in, and the last one also spins. */
  changes: PassportChanges;
}

/**
 * The dashboard's lead (FRO-105): the guest's avatar, dressed one piece per connection and one
 * more for a win, then the pieces and a caption with the counts the points summary used to show.
 */
export function AvatarHero({ me, changes }: AvatarHeroProps) {
  const { colours } = useAvatarColours(me.user.id);
  const isOrganizer = me.user.role === "organizer";
  const demo = useDemoOutfit();
  const demoOn = isOrganizer ? demo.on : null;
  const outfit = useMemo(
    () =>
      demoOn === null
        ? outfitFrom(me.connections, colours.character, me.round_wins ?? 0)
        : demoOutfitFrom(colours.character, demoOn),
    [me.connections, me.round_wins, colours.character, demoOn],
  );
  const flatUrl = useDressedUrl(outfit.slots, colours);
  const arriving = useMemo(() => {
    if (demoOn !== null) return demo.arriving;
    if (changes.pieces === null) return [];
    return outfit.slots
      .slice(changes.pieces.from, changes.pieces.to)
      .filter((slot) => slot.worn)
      .map((slot) => slot.piece.key);
  }, [outfit.slots, changes.pieces, demoOn, demo.arriving]);
  const name = me.user.display_name ?? "Guest";

  return (
    <section aria-label="Your avatar" className="space-y-5">
      <AvatarStage
        slots={outfit.slots}
        colours={colours}
        arriving={arriving}
        completing={outfit.complete && arriving.length > 0}
        flatUrl={flatUrl}
        title={
          <>
            <p className="look-label text-primary-text">{profile.card.title}</p>
            <div className="mt-1">
              <PageHeading>{name}</PageHeading>
            </div>
          </>
        }
      />
      <OutfitPieces
        outfit={outfit}
        points={me.points}
        arriving={arriving}
        pointsRose={changes.points !== null}
      />
      <div className="space-y-2">
        <div className="flex flex-wrap justify-center gap-2">
          <StickerButton slots={outfit.slots} colours={colours} describedBy="sticker-hint" />
          <MemoryCardDialog slots={outfit.slots} colours={colours} name={name} />
          <ColoursDialog userId={me.user.id} />
        </div>
        <p id="sticker-hint" className="text-center text-sm text-muted-foreground">
          You can add this picture as a sticker in WhatsApp.
        </p>
      </div>
      {isOrganizer ? <DemoPieces character={colours.character} demo={demo} /> : null}
    </section>
  );
}
