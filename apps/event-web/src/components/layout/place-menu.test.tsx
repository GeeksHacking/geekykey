import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { createMockClient, type MockApiClient } from "@/api/mock/client";
import { PlaceMenu } from "@/components/layout/place-menu";
import { GEEKYKEY_SCREENS_URL } from "@/lib/constants";
import { createTestProviders } from "@/test/providers";

/** The place menu on a signed-in page, over the mock Event Service. */
async function openMenu(api: MockApiClient) {
  const { Providers } = createTestProviders(api);
  const rootRoute = createRootRoute({
    component: () => <PlaceMenu place="event" isOrganiser={false} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: "/", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <Providers>
      <RouterProvider router={router as never} />
    </Providers>,
  );
  const person = userEvent.setup();
  (await screen.findByRole("button", { name: "Switch place, Event screens" })).focus();
  await person.keyboard("{Enter}");
  return { person, menu: await screen.findByRole("menu") };
}

it("links directly to GeekyKey's My tokens", async () => {
  const api = createMockClient({ latencyMs: [0, 0], storage: null });
  const { menu } = await openMenu(api);
  expect(within(menu).getByRole("menuitem", { name: "My tokens" })).toHaveAttribute(
    "href",
    GEEKYKEY_SCREENS_URL,
  );
});
