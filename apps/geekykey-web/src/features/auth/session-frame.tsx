import { ArrowLeft } from "@phosphor-icons/react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { toast } from "sonner";

import { useRouteHeadingFocus } from "@/lib/use-route-heading-focus";
import { describeError } from "@/api/errors";
import { TokenHeader } from "@/components/layout/token-header";
import { HOME_PATH } from "@/lib/constants";
import { useMe, useSession } from "@/lib/session";

/**
 * Joins the session to a signed-in screen, its navigation and the sign-out that
 * returns to /login. Route files stay one line.
 */
export function SessionFrame({ children }: { children: ReactNode }) {
  useRouteHeadingFocus();
  const { me } = useMe();
  const session = useSession();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  async function signOut() {
    try {
      await session.signOut();
      await navigate({ to: "/login", replace: true });
    } catch (error) {
      toast.error(describeError(error));
    }
  }

  return (
    <div className="flex min-h-[100dvh] flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-2"
      >
        Skip to content
      </a>
      <TokenHeader user={me.user} events={me.events} onSignOut={() => void signOut()} />

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-3xl flex-1 px-4 pt-6 pb-16 outline-hidden"
      >
        {pathname.startsWith("/t/") ? (
          <Link
            to={HOME_PATH}
            className="mb-4 inline-flex min-h-10 items-center gap-2 text-sm text-primary-text underline-offset-4 hover:underline"
          >
            <ArrowLeft aria-hidden className="size-4" />
            My tokens
          </Link>
        ) : null}
        {children}
      </main>
    </div>
  );
}
