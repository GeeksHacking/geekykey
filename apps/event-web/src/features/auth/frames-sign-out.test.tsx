import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMockClient } from "@/api/mock/client";
import { AdminFrame } from "@/features/auth/admin-frame";
import { ParticipantFrame } from "@/features/auth/participant-frame";
import { useSession } from "@/lib/session";
import { ThemeProvider } from "@/lib/theme-provider";
import { stubLocation } from "@/test/location";
import { createTestProviders } from "@/test/providers";

let location: ReturnType<typeof stubLocation>;

beforeEach(() => {
  localStorage.clear();
  location = stubLocation();
});

afterEach(() => {
  location.restore();
  localStorage.clear();
});

function SignedIn({ children }: { children: ReactNode }) {
  return useSession().me ? children : null;
}

describe("the account menu's Sign out", () => {
  it.each([
    ["participant", ParticipantFrame],
    ["organiser", AdminFrame],
  ])("ends a linked session locally, from the %s screens", async (_, Frame) => {
    const api = createMockClient({ latencyMs: [0, 0], storage: null });
    const { Providers } = createTestProviders(api, { session: true, loginLink: "mock" });
    const root = createRootRoute({
      component: () => (
        <SignedIn>
          <Frame>
            <p>Screen</p>
          </Frame>
        </SignedIn>
      ),
    });
    const login = createRoute({ getParentRoute: () => root, path: "/login" });
    const router = createRouter({
      routeTree: root.addChildren([login]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(
      <ThemeProvider>
        <Providers>
          <RouterProvider router={router as never} />
        </Providers>
      </ThemeProvider>,
    );
    const user = userEvent.setup();

    const [menuButton] = await screen.findAllByRole("button", { name: "Account menu" });
    menuButton!.focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("menuitem", { name: /Sign out/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(location.assign).not.toHaveBeenCalled();
    await expect(api.me()).rejects.toMatchObject({ code: "unauthenticated" });
  });
});
