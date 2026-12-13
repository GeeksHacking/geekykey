import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createMockClient } from "@/api/mock/client";
import { SEEDED_ORGANIZER_ID } from "@/api/mock/fixtures";
import { ThemeProvider } from "@/lib/theme-provider";
import { routeTree } from "@/routeTree.gen";
import { createTestProviders } from "@/test/providers";

function volunteerAt(path: string) {
  const api = createMockClient({ latencyMs: [0, 0], storage: null });
  api.mock.setSession(SEEDED_ORGANIZER_ID);
  api.mock.data.users.find((user) => user.id === SEEDED_ORGANIZER_ID)!.role = "volunteer";
  const board = vi.spyOn(api, "listStationBoard");
  const { Providers } = createTestProviders(api, { session: true });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <Providers>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </Providers>,
  );
  return board;
}

it("shows only check-ins and the live map in the volunteer console", async () => {
  const board = volunteerAt("/admin/fallback");
  expect(await screen.findByRole("heading", { name: "QR fallback" })).toBeInTheDocument();
  expect(await screen.findByRole("combobox")).toBeInTheDocument();
  expect(screen.getAllByRole("link", { name: "Live map" })[0]).toHaveAttribute("href", "/map");
  expect(
    screen.queryByRole("link", { name: /Stations|Groups|Scan log|Summary/ }),
  ).not.toBeInTheDocument();
  expect(board).not.toHaveBeenCalled();
});

it("blocks a volunteer opening the station board directly", async () => {
  const board = volunteerAt("/admin/stations");
  expect(await screen.findByRole("heading", { name: "Organisers only" })).toBeInTheDocument();
  expect(board).not.toHaveBeenCalled();
});
