/** PF2e Dailies: choose the allies of Ubiquitous Overdrive during daily preparations. */
import { MODULE_ID, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { entryUuid } from "../core/ids.js";

const MAX_ALLIES = 6;

/** The daily, in the shape that PF2e Dailies expects. The choice is stored in `flags[MODULE_ID].allies` as actor uuids. */
export function alliesDaily() {
  const feat = getEntry("ubiquitous-overdrive");
  return {
    key: "clankery-allies",
    label: feat.name,
    items: [{ slug: "feat", uuid: entryUuid(feat), required: true }],
    rows: (actor) => {
      const allies = (game.actors.party?.members ?? []).filter((member) => member.uuid !== actor.uuid);
      const options = [
        { value: "", label: t("Integrations.Dailies.None"), skipUnique: true },
        ...allies.map((ally) => ({ value: ally.uuid, label: ally.name })),
      ];
      return Array.from({ length: Math.min(MAX_ALLIES, allies.length) }, (_, index) => ({
        type: "select",
        slug: `ally${index + 1}`,
        label: t("Integrations.Dailies.Ally", { number: index + 1 }),
        unique: "allies",
        empty: true,
        options,
      }));
    },
    process: async ({ actor, rows, messages }) => {
      const allies = Object.values(rows).filter(Boolean);
      await actor.setFlag(MODULE_ID, "allies", allies);
      if (!allies.length) return;
      messages.addGroup("allies", feat.name);
      for (const uuid of allies) messages.add("allies", { label: fromUuidSync(uuid)?.name ?? uuid });
    },
  };
}

/** Adds our daily when PF2e Dailies is active. */
export function register() {
  Hooks.once("ready", () => game.dailies?.api.registerCustomDailies([alliesDaily()]));
}
