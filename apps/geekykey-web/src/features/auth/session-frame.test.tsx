import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/provider";
import { createMockClient } from "@/api/mock/client";
import { createQueryClient } from "@/lib/query-client";
import { SessionProvider } from "@/lib/session-provider";
import { ThemeProvider } from "@/lib/theme-provider";
import { routeTree } from "@/routeTree.gen";
import { stubLocation } from "@/test/location";
import { SEEDED_ADMIN_ID, SEEDED_PARTICIPANT_ID } from "@/api/mock/fixtures";

let location: ReturnType<typeof stubLocation>;

beforeEach(() => {
  location = stubLocation();
  vi.restoreAllMocks();
  // Sonner keeps its queue in module state, so a toast raised in one test would otherwise
  // be replayed into the Toaster mounted by the next one.
  toast.dismiss();
});

afterEach(() => {
  location.restore();
});

/*
  The signed-in shell, which `routes/_app.tsx` mounts and nothing else renders.

  SessionFrame is where `/me` becomes what the account menu shows, and where Sign out is
  wired to the session. The account-menu tests pass props straight into AccountMenu, so they
  cannot see any of this: forcing `isGeekyKeyAdmin={false}`, and forcing it to `true`, both
  left the whole suite green. These tests drive the real route tree instead, so the wiring
  from `/me` to the menu is covered.
*/
function signedInAs(userId: string) {
  const api = createMockClient({ latencyMs: [0, 0], storage: null });
  api.mock.setSession(userId);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const queryClient = createQueryClient({ retry: false });
  render(
    <ApiProvider client={api}>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <ThemeProvider>
            <RouterProvider router={router as never} />
          </ThemeProvider>
        </SessionProvider>
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { router, api };
}

/**
 * A Radix menu opened by a synthetic click only mounts in the first test of a file in jsdom,
 * so the menu is opened with the keyboard, as the other suites in this app do.
 */
async function openAccountMenu(user: ReturnType<typeof userEvent.setup>) {
  const menuButton = await screen.findByRole("button", { name: "Account menu" });
  menuButton.focus();
  await user.keyboard("{Enter}");
  return screen.findByRole("menu");
}

describe("the signed-in shell", () => {
  it("shows the user ID from /me", async () => {
    signedInAs(SEEDED_PARTICIPANT_ID);

    const user = userEvent.setup();
    const menu = await openAccountMenu(user);
    expect(within(menu).getByText(SEEDED_PARTICIPANT_ID)).toBeInTheDocument();
  });

  it("reads the GeekyKey admin flag from /me and labels the account, with no admin row", async () => {
    const user = userEvent.setup();
    signedInAs(SEEDED_ADMIN_ID);
    // Wait for the page itself, so the menu opens on a session whose flag is read.
    await screen.findByRole("heading", { name: "My tokens" });

    const menu = await openAccountMenu(user);

    // The flag still reads, so the account says who it is.
    expect(within(menu).getByText("GeekyKey admin")).toBeInTheDocument();
    // No admin console either way: FRO-21 was canceled. A GeekyKey admin's one screen is
    // Token kinds, and they release a token from the token page (8.5).
    expect(within(menu).queryByRole("menuitem", { name: /Admin console/ })).not.toBeInTheDocument();
  });

  it("reads the flag the other way too, so a plain participant is labelled as one", async () => {
    const user = userEvent.setup();
    signedInAs(SEEDED_PARTICIPANT_ID);
    await screen.findByRole("button", { name: "Account menu" });

    const menu = await openAccountMenu(user);

    expect(within(menu).queryByRole("menuitem", { name: /Admin console/ })).not.toBeInTheDocument();
    expect(within(menu).getByText(SEEDED_PARTICIPANT_ID)).toBeInTheDocument();
    expect(within(menu).queryByText("GeekyKey admin")).not.toBeInTheDocument();
  });

  it("signs out from the menu, ending the session and landing on /login", async () => {
    const user = userEvent.setup();
    const { router, api } = signedInAs(SEEDED_PARTICIPANT_ID);
    await screen.findByRole("button", { name: "Account menu" });

    const menu = await openAccountMenu(user);
    await user.click(within(menu).getByRole("menuitem", { name: /Sign out/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    // The mock's own session is gone, so the app cannot recover it on the next read.
    await expect(api.me()).rejects.toMatchObject({ code: "unauthenticated" });
    expect(screen.queryByRole("button", { name: "Account menu" })).not.toBeInTheDocument();
    // A Google user can sign in again as themselves, so nobody asks them first.
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    // Nothing to report: the sign-out worked, and the login screen explains itself.
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  });

  it("shows the error message when signing out fails, and lands on /login anyway", async () => {
    const user = userEvent.setup();
    const { router, api } = signedInAs(SEEDED_PARTICIPANT_ID);
    await screen.findByRole("button", { name: "Account menu" });
    // The service answers 503 to the logout. The provider settles the session regardless, so
    // the screens leave for /login, and the message has to outlive that redirect.
    api.mock.failNext("service_unavailable");

    const menu = await openAccountMenu(user);
    await user.click(within(menu).getByRole("menuitem", { name: /Sign out/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(screen.queryByRole("button", { name: "Account menu" })).not.toBeInTheDocument();
    expect(
      await screen.findByText("A required service is unavailable. Try again shortly."),
    ).toBeInTheDocument();
  });

  /** Chooses Sign out as a guest, and answers with the warning that opens. */
  it("keeps the user's tokens when they sign out", async () => {
    const user = userEvent.setup();
    const { router, api } = signedInAs(SEEDED_PARTICIPANT_ID);
    await screen.findByRole("button", { name: "Account menu" });
    const { tokens } = await api.me();
    const release = vi.spyOn(api, "releaseToken");

    const menu = await openAccountMenu(user);
    await user.click(within(menu).getByRole("menuitem", { name: /Sign out/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(release).not.toHaveBeenCalled();
    expect(window.location.replace).not.toHaveBeenCalled();
    api.mock.setSession(SEEDED_PARTICIPANT_ID);
    expect(await api.me()).toMatchObject({ tokens });
  });

  it("has a theme toggle on a signed-in screen as well as on the login page", async () => {
    signedInAs(SEEDED_PARTICIPANT_ID);

    // The account menu marks the signed-in frame. The loading shell has a theme toggle too,
    // so waiting for the frame first keeps this on the screen the test is about.
    await screen.findByRole("button", { name: "Account menu" });
    expect(screen.getByRole("button", { name: "Change theme" })).toBeInTheDocument();
  });

  it("offers both token pages to a viewer and keeps the current page marked", async () => {
    const { router } = signedInAs(SEEDED_ADMIN_ID);
    const nav = await screen.findByRole("navigation", { name: "Token pages" });
    expect(within(nav).getByRole("link", { name: "My tokens" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await router.navigate({ to: "/admin/token-kinds" });
    await screen.findByRole("heading", { name: "Token kinds" });
    await waitFor(() => expect(screen.getByRole("heading", { name: "Token kinds" })).toHaveFocus());
    expect(within(nav).getByRole("link", { name: "Token kinds" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getByRole("link", { name: "My tokens" })).toHaveAttribute("href", "/");
  });

  it("hides token management navigation from a participant", async () => {
    signedInAs(SEEDED_PARTICIPANT_ID);
    await screen.findByRole("heading", { name: "My tokens" });
    expect(screen.queryByRole("navigation", { name: "Token pages" })).not.toBeInTheDocument();
  });
});
