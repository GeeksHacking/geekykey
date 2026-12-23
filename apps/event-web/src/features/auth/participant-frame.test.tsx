import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { createMockClient } from "@/api/mock/client";
import { ParticipantFrame } from "@/features/auth/participant-frame";
import { SessionContext, type SessionState } from "@/lib/session";
import { ThemeProvider } from "@/lib/theme-provider";
import { makeMe } from "@/test/make-me";
import { createTestProviders } from "@/test/providers";

const me = makeMe({
  user: { id: "dev-organizer-1", display_name: "Priya Raman", role: "organizer" },
});

function renderFrame(loginLinkError: unknown, account = me) {
  const session: SessionState = {
    status: "authenticated",
    me: account,
    error: undefined,
    loginLinkError,
    refresh: async () => {},
    signIn: async () => account,
    signOut: async () => {},
  };
  const rootRoute = createRootRoute({
    component: () => (
      <ParticipantFrame>
        <p>Dashboard</p>
      </ParticipantFrame>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  // The place menu's My tokens asks the Event Service for a login link (BAC-157).
  const { Providers } = createTestProviders(createMockClient({ latencyMs: [0, 0], storage: null }));
  render(
    <ThemeProvider>
      <Providers>
        <SessionContext.Provider value={session}>
          <RouterProvider router={router} />
        </SessionContext.Provider>
      </Providers>
    </ThemeProvider>,
  );
}

describe("ParticipantFrame", () => {
  it("says nothing about a link when the page arrived without one", async () => {
    renderFrame(undefined);

    expect(await screen.findByText("Dashboard")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

it("a named starter participant can reach Passport without networking setup", async () => {
  renderFrame(undefined, makeMe({ modules: [] }));
  expect(await screen.findByText("Dashboard")).toBeInTheDocument();
  expect(screen.getAllByRole("link", { name: "Passport" })).toHaveLength(2);
  expect(screen.queryByRole("link", { name: "Connections" })).toBeNull();
});
