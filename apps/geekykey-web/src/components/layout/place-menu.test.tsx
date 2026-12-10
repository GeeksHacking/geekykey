import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { EventServiceLink } from "@/api/types";
import { PlaceMenu } from "@/components/layout/place-menu";

const events: EventServiceLink[] = [
  { id: "showcase", name: "Capstone Showcase", url: "https://event.geekshacking.com" },
  { id: "hackomania", name: "Hackomania", url: "https://hackomania.example.com" },
];

async function renderMenu(availableEvents = events) {
  const person = userEvent.setup();
  const rootRoute = createRootRoute({
    component: () => <PlaceMenu events={availableEvents} />,
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  if (availableEvents.length > 0)
    await screen.findByRole("button", {
      name: "Switch place, My tokens",
    });
  else await screen.findByText("My tokens");
  return { person };
}

async function openMenu(person: ReturnType<typeof userEvent.setup>) {
  screen.getByRole("button", { name: /Switch place, My tokens|Opening event/ }).focus();
  await person.keyboard("{Enter}");
  await screen.findByRole("menu");
}

describe("PlaceMenu", () => {
  it("shows every event directly and opens the chosen event", async () => {
    const { person } = await renderMenu();
    await openMenu(person);
    expect(screen.getByRole("menuitem", { name: "My tokens" })).toHaveAttribute(
      "data-current",
      "true",
    );
    expect(screen.getByRole("menuitem", { name: "Capstone Showcase" })).not.toHaveAttribute(
      "data-current",
    );
    expect(screen.getByRole("menuitem", { name: "Hackomania" })).toHaveAttribute(
      "href",
      "https://hackomania.example.com/auth/login",
    );
  });

  it("has no empty menu when there are no events", async () => {
    await renderMenu([]);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
