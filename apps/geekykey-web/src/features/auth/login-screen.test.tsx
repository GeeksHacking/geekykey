import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createMockClient } from "@/api/mock/client";
import type { MeResponse } from "@/api/types";
import { ApiProvider } from "@/api/provider";
import { LoginScreen } from "@/features/auth/login-screen";
import { SessionContext, type SessionState } from "@/lib/session";
import { ThemeProvider } from "@/lib/theme-provider";

const { goAfterLogin } = vi.hoisted(() => ({ goAfterLogin: vi.fn() }));

vi.mock("@/features/auth/use-go-after-login", () => ({
  useGoAfterLogin: () => goAfterLogin,
}));

const me: MeResponse = {
  user: { id: "dev-user-1", is_geekykey_admin: false },
  tokens: [],
  events: [],
};

function session(status: SessionState["status"], extra: Partial<SessionState> = {}): SessionState {
  return {
    ...extra,
    status,
    me: status === "authenticated" ? me : null,
    error: undefined,
    refresh: async () => {},
    signIn: async () => me,
    signOut: async () => {},
  };
}

function renderLogin(returnTo?: string, extra: Partial<SessionState> = {}) {
  const api = createMockClient({ latencyMs: [0, 0], storage: null });
  const view = (status: SessionState["status"]) => (
    <ThemeProvider>
      <ApiProvider client={api}>
        <SessionContext.Provider value={session(status, extra)}>
          <LoginScreen returnTo={returnTo} />
        </SessionContext.Provider>
      </ApiProvider>
    </ThemeProvider>
  );
  const { rerender } = render(view("anonymous"));
  return { api, rerender, view };
}

beforeEach(() => {
  goAfterLogin.mockReset();
});

describe("LoginScreen", () => {
  it("navigates exactly once after a successful sign-in", async () => {
    const { rerender, view } = renderLogin("/t/04A1B2C3D4E5F6");
    expect(goAfterLogin).not.toHaveBeenCalled();

    rerender(view("authenticated"));

    await waitFor(() => expect(goAfterLogin).toHaveBeenCalledTimes(1));
    expect(goAfterLogin).toHaveBeenCalledWith("/t/04A1B2C3D4E5F6");
    rerender(view("authenticated"));
    expect(goAfterLogin).toHaveBeenCalledTimes(1);
  });

  it("says nothing about a link when the page came without one", () => {
    renderLogin();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says what signing in is for, without promising an account", () => {
    renderLogin();

    // Agreement 7.2: Google's sign-in is for anyone, and GeeksHacking's own login is only
    // offered once its provider is set up.
    expect(screen.getByText("Sign in to see your tokens.")).toBeInTheDocument();
  });

  it("points the local form at the buttons above it", () => {
    renderLogin();

    expect(
      screen.getByText(
        "Use a seeded account. The buttons above are how the showcase signs you in.",
      ),
    ).toBeInTheDocument();
  });
});
