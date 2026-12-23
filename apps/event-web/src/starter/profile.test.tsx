import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Wordmark } from "@/components/layout/wordmark";
import { StationList } from "@/features/map/station-list";
import { BOOTH_NAMES } from "@/lib/booth";
import { profile } from "@/event-profile";

vi.mock("@/event-profile", () => import("@/starter/profile"));

it("a new event lists stations without a venue plan or event branding", () => {
  expect(BOOTH_NAMES).toEqual([]);
  expect(profile.card.title).toBe("GeekyKey");
  render(
    <>
      <Wordmark size="lg" />
      <StationList
        placed={[]}
        unplaced={[
          {
            station_id: "entry",
            name: "Welcome",
            game: "passport",
            booth: "West entrance",
            disabled: false,
            taps: 2,
            unique_participants: 1,
            last_tap_at: null,
          },
        ]}
      />
    </>,
  );
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText("West entrance")).toBeDefined();
  expect(screen.getByText("Welcome")).toBeDefined();
  expect(screen.queryByText(/not on the map/i)).toBeNull();
});
