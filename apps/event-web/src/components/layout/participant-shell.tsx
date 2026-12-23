import { House, Stamp, UserCircle, UsersThree } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import type { User } from "@/api/types";
import { AccountMenu } from "@/components/layout/account-menu";
import { PlaceMenu } from "@/components/layout/place-menu";
import { NavLink } from "@/components/layout/nav-link";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { useRouteHeadingFocus } from "@/lib/use-route-heading-focus";
import { Wordmark } from "@/components/layout/wordmark";

const NAV = [
  { to: "/", label: "Home", icon: House, exact: true },
  { to: "/connections", label: "Connections", icon: UsersThree, exact: false },
  { to: "/passport", label: "Passport", icon: Stamp, exact: false },
  { to: "/profile", label: "Profile", icon: UserCircle, exact: false },
] as const;

interface ParticipantShellProps {
  showConnections?: boolean;
  user: User;
  onSignOut: () => void;
  children: ReactNode;
  showNavigation?: boolean;
  /** Connection requests waiting on the Connections tab, so another tab still says they're there. */
  connectionRequests?: number;
}

/** Phone first: bottom tab bar under md, the same links move into the header above it. */
export function ParticipantShell({
  showConnections = true,
  user,
  onSignOut,
  children,
  showNavigation = true,
  connectionRequests = 0,
}: ParticipantShellProps) {
  useRouteHeadingFocus();
  const nav = NAV.filter((item) => showConnections || item.to !== "/connections");
  const countFor = (to: string) =>
    to === "/connections"
      ? {
          value: connectionRequests,
          label: connectionRequests === 1 ? "connection request" : "connection requests",
        }
      : undefined;

  return (
    <div className="flex min-h-[100dvh] flex-col bg-look-grid">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:shadow-sm"
      >
        Skip to content
      </a>
      <header className="border-b bg-background/90 backdrop-blur-sm md:sticky md:top-0 md:z-30">
        <div className="mx-auto flex h-14 w-full max-w-3xl items-center justify-between gap-4 px-4">
          {/* The wordmark keeps its width; a long account name gives way first. */}
          <Link to="/" aria-label="GeekyKey home" className="shrink-0">
            <Wordmark />
          </Link>
          <div className="flex min-w-0 items-center gap-1">
            <ThemeToggle />
            <AccountMenu user={user} onSignOut={onSignOut} />
          </div>
        </div>
        {showNavigation ? (
          <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-4 border-t px-4 py-2">
            <PlaceMenu place="event" isOrganiser={user.role === "organizer"} />
            <nav aria-label="Sections" className="hidden items-center gap-1 md:flex">
              {nav.map((item) => (
                <NavLink key={item.to} variant="top" count={countFor(item.to)} {...item} />
              ))}
            </nav>
          </div>
        ) : null}
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-3xl flex-1 px-4 pb-28 pt-6 outline-hidden md:pb-12"
      >
        {children}
      </main>
      {showNavigation ? (
        <nav
          aria-label="Sections"
          className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm md:hidden"
        >
          <div className="mx-auto flex max-w-3xl px-2">
            {nav.map((item) => (
              <NavLink key={item.to} variant="bar" count={countFor(item.to)} {...item} />
            ))}
          </div>
        </nav>
      ) : null}
    </div>
  );
}
