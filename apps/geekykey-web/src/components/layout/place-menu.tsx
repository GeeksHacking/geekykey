import { CalendarBlank, CaretDown, Key } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";

import type { EventServiceLink } from "@/api/types";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

// Keep the current place yellow when pointer or keyboard focus moves to another row.
const CURRENT_ITEM =
  "min-h-11 data-[current=true]:bg-primary data-[current=true]:text-primary-foreground data-[current=true]:inset-ring data-[current=true]:inset-ring-primary-edge data-[current=true]:focus:bg-primary data-[current=true]:focus:text-primary-foreground data-[current=true]:focus-visible:outline data-[current=true]:focus-visible:outline-2 data-[current=true]:focus-visible:outline-offset-2 data-[current=true]:focus-visible:outline-ring";

export function PlaceMenu({ events }: { events: EventServiceLink[] }) {
  if (events.length === 0) {
    return (
      <span className="flex h-10 items-center gap-2 px-3 text-sm font-medium">
        <Key aria-hidden className="size-4" />
        My tokens
      </span>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="gap-2 px-3" aria-label="Switch place, My tokens">
          <Key aria-hidden />
          <span>My tokens</span>
          <CaretDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-64 max-w-[calc(100vw-2rem)] [&_[role=menuitem]]:transition-none"
      >
        <DropdownMenuLabel>Go to</DropdownMenuLabel>
        <DropdownMenuItem asChild data-current="true" className={CURRENT_ITEM}>
          <Link to="/" aria-current="location">
            <Key aria-hidden />
            My tokens
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Event screens</DropdownMenuLabel>
        {events.map((event) => (
          <DropdownMenuItem asChild key={event.id} className="min-h-11">
            <a href={new URL("/auth/login", event.url).href}>
              <CalendarBlank aria-hidden />
              <span className="min-w-0 [overflow-wrap:anywhere]">{event.name}</span>
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
