import type { EventServiceLink } from "@/api/types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function EventButtons({
  events,
  className,
  tokenLaunch,
}: {
  events: EventServiceLink[];
  className?: string;
  /** An owned token launch carries its UID. A no-group meeting needs only the event ID. */
  tokenLaunch?: { uid?: string };
}) {
  if (events.length === 0) return null;

  return (
    <div className={cn("flex flex-col items-start gap-3", className)}>
      {events.map((event) =>
        tokenLaunch ? (
          <form key={event.id} method="post" action="/auth/event">
            <input type="hidden" name="event_id" value={event.id} />
            {tokenLaunch.uid && <input type="hidden" name="uid" value={tokenLaunch.uid} />}
            <Button type="submit">Open {event.name}</Button>
          </form>
        ) : (
          <Button asChild key={event.id}>
            <a href={new URL("/auth/login", event.url).href}>Open {event.name}</a>
          </Button>
        ),
      )}
    </div>
  );
}
