import { Cloud, Flower, Leaf, Moon, Star, Sun, Tree } from "@phosphor-icons/react";
import { compatible, type Edit, type Collection, itemKey } from "@/api/memories";
import { NativeSelect } from "@/components/ui/native-select";

const icons = {
  cloud: Cloud,
  flower: Flower,
  leaf: Leaf,
  moon: Moon,
  star: Star,
  sun: Sun,
  tree: Tree,
};
const slots = ["left", "avatar", "right"] as const;
const labels = { left: "Left", avatar: "Avatar", right: "Right" };

interface Props {
  sources: Collection[];
  theme: Collection;
  edit: Edit;
  disabled: boolean;
  onChange: (edit: Edit) => void;
}

export function Room({ sources, theme, edit, disabled, onChange }: Props) {
  const Backdrop = theme.release.backdrop === "trees" ? Tree : Star;
  const items = sources.flatMap(({ memory, release }) =>
    release.viewer_version === 1
      ? memory.items
          .filter((item) => compatible(memory, item))
          .map((item) => ({ item, asset: release.catalogue[item.item_id], title: memory.title }))
      : [],
  );
  return (
    <fieldset
      disabled={disabled}
      className="grid min-w-0 grid-cols-3 gap-2 rounded-lg border bg-muted/40 p-3 sm:gap-4 sm:p-6"
    >
      <legend className="sr-only">{theme.memory.title} layout</legend>
      <div className="col-span-3 flex items-center justify-between gap-2 text-sm font-medium">
        <Backdrop aria-hidden weight="duotone" className="size-6" />
        {theme.memory.title}
        <Backdrop aria-hidden weight="duotone" className="size-6" />
      </div>
      {slots.map((slot) => {
        const current = slot === "avatar" ? edit.avatar : edit.layout[slot];
        const asset = items.find((entry) => itemKey(entry.item) === itemKey(current))?.asset;
        const Icon = asset?.icon && icons[asset.icon];
        const choices = items.filter(
          (entry) => entry.asset?.kind === (slot === "avatar" ? "avatar" : "decoration"),
        );
        function choose(id: string) {
          const item = choices.find((option) => itemKey(option.item) === id)?.item ?? null;
          if (slot === "avatar") return onChange({ ...edit, avatar: item });
          const other = slot === "left" ? "right" : "left";
          const layout = { ...edit.layout, [slot]: item };
          if (itemKey(layout[other]) === id) layout[other] = null;
          onChange({ ...edit, layout });
        }
        return (
          <div key={slot} className="grid min-w-0 grid-rows-[1fr_auto] gap-3">
            <div className="flex min-h-24 flex-col items-center justify-center gap-1 border-b border-foreground/30 text-center text-sm">
              {Icon ? (
                <Icon
                  aria-hidden
                  weight="fill"
                  className={slot === "avatar" ? "size-14 text-primary-text" : "size-9"}
                />
              ) : current ? (
                <span>Artwork unavailable</span>
              ) : null}
              <span>{current ? (asset?.name ?? current.item_id) : "Empty"}</span>
            </div>
            <div className="grid gap-1">
              <label className="text-sm font-medium" htmlFor={"space-" + slot}>
                {labels[slot]}
              </label>
              <NativeSelect
                id={"space-" + slot}
                value={itemKey(current)}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">None</option>
                {current && !asset && <option value={itemKey(current)}>{current.item_id}</option>}
                {choices.map(({ item, asset, title }) => (
                  <option key={itemKey(item)} value={itemKey(item)}>
                    {asset?.name}
                    {sources.length > 1 ? " (" + title + ")" : ""}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}
