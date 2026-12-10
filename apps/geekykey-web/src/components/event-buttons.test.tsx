import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { EventButtons } from "@/components/event-buttons";

it("opens each event at its own service's sign-in route", () => {
  render(
    <EventButtons
      events={[
        { id: "alpha", name: "Alpha", url: "https://alpha.test" },
        { id: "bravo", name: "Bravo", url: "https://bravo.test" },
      ]}
    />,
  );

  expect(screen.getByRole("link", { name: "Open Alpha" })).toHaveAttribute(
    "href",
    "https://alpha.test/auth/login",
  );
  expect(screen.getByRole("link", { name: "Open Bravo" })).toHaveAttribute(
    "href",
    "https://bravo.test/auth/login",
  );
});
