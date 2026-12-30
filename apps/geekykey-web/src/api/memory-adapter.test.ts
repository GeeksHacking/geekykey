import { expect, it } from "vitest";
import { eventEdit, toMemory, type WorkerMemory } from "@/api/memory-adapter";

const record: WorkerMemory = {
  event_id: "garden",
  release_id: "first",
  title: "Garden",
  revision: 0,
  items: ["badge", "oak"],
  avatar: null,
  layout: null,
};

it("qualifies Worker IDs with the pinned event and release even before the first edit", () => {
  const { items, avatar, layout, revision } = toMemory(record);
  expect({ items, avatar, layout, revision }).toEqual({
    items: [
      { event_id: "garden", release_id: "first", item_id: "badge" },
      { event_id: "garden", release_id: "first", item_id: "oak" },
    ],
    avatar: null,
    layout: { left: null, right: null },
    revision: 0,
  });
});

it("round trips event edits without sending the inventory or personal space", () => {
  const edit = { revision: 7, avatar: "badge", layout: { left: null, right: "oak" } };
  expect(eventEdit(toMemory({ ...record, ...edit }))).toEqual(edit);
});

it("refuses to convert an unknown saved ID into an empty slot", () => {
  expect(() => toMemory({ ...record, layout: { left: "missing", right: null } })).toThrow(
    "Invalid event item",
  );
});
