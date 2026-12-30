import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createMockClient } from "@/api/mock/client";
import { SEEDED_PARTICIPANT_ID as owner } from "@/api/mock/fixtures";
import { createMemoryFixtures } from "@/api/mock/memories";
import { OurSpace } from "@/features/our-space/our-space";
import { createTestProviders } from "@/test/providers";

function setup() {
  const data = createMemoryFixtures();
  const client = createMockClient({ memoryFixtures: data, latencyMs: [0, 0], storage: null });
  client.mock.data.event_services = [];
  client.mock.setSession(owner);
  const api = client.mock.memories!;
  const { Providers } = createTestProviders(client);
  const user = userEvent.setup();
  function show(id = owner) {
    client.mock.setSession(id);
    return <OurSpace key={id} user={id} api={api} />;
  }
  function mount() {
    const view = render(show(), { wrapper: Providers });
    return (id: string) => view.rerender(show(id));
  }
  async function choose(label: string, value: string) {
    await user.selectOptions(await screen.findByLabelText(label), value);
  }
  async function save() {
    await user.click(screen.getByRole("button", { name: "Save changes" }));
  }
  return { data, api, client, mount, choose, save, user };
}

it("mixes owned items in one personal layout without changing either event memory", async () => {
  const { api, mount, choose, save } = setup();
  const garden = await api.open("garden");
  const sky = await api.open("sky");
  expect(await api.space()).toEqual({ revision: 0, space: null });
  mount();
  await choose("Avatar", "sky:first:badge");
  await choose("Left", "garden:first:oak");
  await choose("Right", "sky:first:cloud");
  await choose("Event theme", "sky");
  await save();
  await screen.findByText("Changes saved.");
  expect(await api.space()).toEqual({
    revision: 1,
    space: {
      theme_event_id: "sky",
      avatar: sky.avatar,
      layout: { left: garden.layout.left, right: sky.layout.right },
    },
  });
  expect(await api.open("garden")).toEqual(garden);
  expect(await api.open("sky")).toEqual(sky);
  await choose("Saved layout", "garden");
  expect(screen.getByLabelText("Avatar")).toHaveDisplayValue("Leaf");
  expect(screen.queryByText("Moon")).toBeNull();
  await choose("Saved layout", "sky");
  expect(screen.getByLabelText("Avatar")).toHaveDisplayValue("Moon");
  await choose("Saved layout", "");
  expect(screen.getByLabelText("Event theme")).toHaveDisplayValue("Night sky");
  expect(screen.getByLabelText("Left")).toHaveDisplayValue("Oak (Garden)");
});

it("preserves a concurrent award when saving an event avatar and layout", async () => {
  const { api, data, mount, choose, save } = setup();
  mount();
  await choose("Saved layout", "garden");
  await choose("Avatar", "garden:first:sun");
  await choose("Right", "garden:first:oak");
  data.accounts.get(owner)![0]!.items.push("bloom");
  await save();
  await screen.findByText("Changes saved.");
  expect(screen.getByLabelText("Left")).toHaveValue("");
  expect(screen.getByLabelText("Right")).toHaveDisplayValue("Oak");
  expect(screen.getByLabelText("Avatar")).toHaveDisplayValue("Sun");
  expect(screen.getAllByRole("option", { name: "Daisy" })).toHaveLength(2);
  expect(await api.space()).toEqual({ revision: 0, space: null });
  await choose("Saved layout", "sky");
  await choose("Avatar", "sky:first:star");
  await save();
  await screen.findByText("Changes saved.");
  await choose("Saved layout", "garden");
  expect(screen.getByLabelText("Avatar")).toHaveDisplayValue("Sun");
  expect(screen.getByLabelText("Right")).toHaveDisplayValue("Oak");
});

it.each(["garden", ""])("reloads the winning edit after a stale save for '%s'", async (id) => {
  const { api, mount, choose, save } = setup();
  mount();
  if (id) await choose("Saved layout", id);
  await choose("Avatar", "garden:first:sun");
  const edit = { avatar: null, layout: { left: null, right: null } };
  if (id) await api.save(id, { revision: 1, ...edit });
  else await api.saveSpace({ revision: 0, space: { theme_event_id: "sky", ...edit } });
  await save();
  expect(await screen.findByRole("alert")).toHaveTextContent("newer layout");
  expect(screen.getByLabelText("Avatar")).toHaveValue("");
  if (!id) expect(screen.getByLabelText("Event theme")).toHaveValue("sky");
  await choose("Avatar", "garden:first:sun");
  await save();
  await screen.findByText("Changes saved.");
});

it("rejects unowned, incompatible, wrong-release and mixed event edits atomically", async () => {
  const { api } = setup();
  const garden = await api.open("garden");
  const sky = await api.open("sky");
  await expect(
    api.save("garden", { revision: 1, avatar: sky.avatar, layout: garden.layout }),
  ).rejects.toThrow("forbidden");
  for (const left of [
    garden.avatar,
    { ...garden.layout.left!, item_id: "bloom" },
    { ...garden.layout.left!, release_id: "other" },
  ]) {
    await expect(
      api.saveSpace({
        revision: 0,
        space: { theme_event_id: "sky", avatar: null, layout: { left, right: null } },
      }),
    ).rejects.toThrow("forbidden");
  }
  expect(await api.open("garden")).toEqual(garden);
  expect(await api.space()).toEqual({ revision: 0, space: null });
});

it("keeps item names without artwork and refuses an unknown viewer version", async () => {
  const { data, mount, choose } = setup();
  data.releases.get("garden")!.catalogue.oak!.icon = null;
  data.releases.get("sky")!.viewer_version = 2;
  mount();
  await choose("Saved layout", "garden");
  expect(screen.getByText("Artwork unavailable")).toBeVisible();
  expect(screen.getByLabelText("Left")).toHaveDisplayValue("Oak");
  await choose("Saved layout", "sky");
  expect(screen.getByRole("alert")).toHaveTextContent("different viewer");
  expect(screen.queryByLabelText("Avatar")).toBeNull();
});

it("keeps saves after card replacement and hides them from the next holder", async () => {
  const { client, api, mount, choose, save } = setup();
  const switchTo = mount();
  await choose("Avatar", "garden:first:sun");
  await save();
  await screen.findByText("Changes saved.");
  const card = (await client.me()).tokens[0]!.uid;
  await client.releaseToken(card);
  await client.claimToken("04E5F7091B3D");
  expect((await api.space()).space?.avatar?.item_id).toBe("sun");
  await choose("Avatar", "sky:first:badge");
  switchTo("next");
  await client.claimToken(card);
  await screen.findByText(/Earn a theme/);
  expect(screen.queryByText("Garden")).toBeNull();
  await expect(api.open("garden")).rejects.toThrow("not_found");
  expect(await api.space()).toEqual({ revision: 0, space: null });
  switchTo(owner);
  expect(await screen.findByLabelText("Avatar")).toHaveValue("garden:first:sun");
});

it("can retry a failed archive read", async () => {
  const { api, mount, user } = setup();
  vi.spyOn(api, "list").mockRejectedValueOnce(new Error());
  mount();
  await user.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByLabelText("Avatar");
});

it("keeps the editor closed until the latest revision can be read", async () => {
  const { api, mount, choose, save, user } = setup();
  mount();
  await choose("Avatar", "garden:first:sun");
  await api.saveSpace({
    revision: 0,
    space: { theme_event_id: "sky", avatar: null, layout: { left: null, right: null } },
  });
  vi.spyOn(api, "space").mockRejectedValueOnce(new Error());
  await save();
  await screen.findByText(/couldn't load your personal layout/);
  expect(screen.queryByLabelText("Avatar")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByLabelText("Event theme")).toHaveValue("sky");
});

it("edits a new Worker memory with local IDs and null initial slots", async () => {
  const { api, data, mount, choose, save } = setup();
  const record = data.accounts.get(owner)![0]!;
  Object.assign(record, { revision: 0, avatar: null, layout: null });
  mount();
  await choose("Saved layout", "garden");
  for (const slot of ["Avatar", "Left", "Right"])
    expect(await screen.findByLabelText(slot)).toHaveValue("");
  await choose("Avatar", "garden:first:badge");
  await choose("Right", "garden:first:oak");
  await save();
  await screen.findByText("Changes saved.");
  expect(record).toMatchObject({
    revision: 1,
    items: ["badge", "oak", "sun"],
    avatar: "badge",
    layout: { left: null, right: "oak" },
  });
  expect((await api.open("garden")).layout.right).toEqual({
    event_id: "garden",
    release_id: "first",
    item_id: "oak",
  });
});

it.each(["open", "release"] as const)(
  "isolates an event %s failure and restores a mixed layout on retry",
  async (method) => {
    const { api, mount, choose, save, user } = setup();
    const garden = await api.open("garden");
    const sky = await api.open("sky");
    const space = { theme_event_id: "sky", avatar: garden.avatar, layout: sky.layout };
    await api.saveSpace({ revision: 0, space });
    vi.spyOn(api, method).mockRejectedValueOnce(new Error());
    mount();
    await screen.findByText(/couldn't open Garden/);
    await screen.findByText(/saved layout is unchanged/);
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    await choose("Saved layout", "garden");
    expect(screen.queryByLabelText("Avatar")).toBeNull();
    await choose("Saved layout", "sky");
    await choose("Avatar", "sky:first:star");
    await save();
    await screen.findByText("Changes saved.");
    expect((await api.open("sky")).avatar?.item_id).toBe("star");
    expect(await api.space()).toEqual({ revision: 1, space });
    await choose("Saved layout", "");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Avatar")).toHaveDisplayValue("Leaf (Garden)");
    expect(screen.getByLabelText("Right")).toHaveDisplayValue("Cloud (Night sky)");
  },
);

it("allows unaffected personal saves while a release is unavailable", async () => {
  const { api, data, mount, choose, save } = setup();
  data.releases.delete("garden");
  mount();
  await screen.findByText(/couldn't open Garden/);
  await choose("Avatar", "sky:first:badge");
  await save();
  await screen.findByText("Changes saved.");
  expect((await api.space()).space?.theme_event_id).toBe("sky");
});
