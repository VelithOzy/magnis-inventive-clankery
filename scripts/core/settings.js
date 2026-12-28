/** Module settings and the automation level of each action. */
import { MODES, MODULE_ID } from "../constants.js";

/** Table rulings and other world settings. `config: false` ones are edited in the workshop window or by code. */
const WORLD = {
  automation: { type: Object, default: {}, config: false },
  autoRetool: { type: Boolean, default: true },
  hardCap: { type: Boolean, default: false },
  strictOrder: { type: Boolean, default: false },
  duoDragonCheck: { type: Boolean, default: false },
  shareWithConstruct: { type: Boolean, default: true },
  deepFreezeUnstable: { type: Boolean, default: true },
  unstableBonusAll: { type: Boolean, default: true },
  unstableStrikes: { type: Boolean, default: true },
  critCharge: { type: Boolean, default: true },
  strictMines: { type: Boolean, default: false },
  turnPrompts: { type: Boolean, default: true },
};
const CLIENT = {
  consoleOpen: { type: Boolean, default: true },
  consolePosition: { type: Object, default: {}, config: false },
  motion: { type: Boolean, default: true },
  sheetGauge: { type: Boolean, default: true },
};

export function register() {
  Hooks.once("init", () => {
    for (const [scope, group] of Object.entries({ world: WORLD, client: CLIENT })) {
      for (const [key, data] of Object.entries(group)) {
        game.settings.register(MODULE_ID, key, {
          name: `CLANKERY.Settings.${key}.Name`,
          hint: `CLANKERY.Settings.${key}.Hint`,
          scope,
          config: true,
          ...data,
        });
      }
    }
  });
}

/** Value of a setting, or its default while settings are not available. */
export function setting(key) {
  const fallback = (WORLD[key] ?? CLIENT[key])?.default;
  return globalThis.game?.settings?.get(MODULE_ID, key) ?? fallback;
}

/** @returns {"off"|"charge"|"full"} */
export function automationMode(id) {
  return setting("automation")[id] ?? MODES.full;
}

/** Sets the automation level of one action for the whole world. GM only. */
export function setAutomationMode(id, mode) {
  if (!MODES[mode]) throw new Error(`Unknown automation level: ${mode}`);
  return game.settings.set(MODULE_ID, "automation", { ...setting("automation"), [id]: mode });
}

/** Puts every action back to full automation. GM only. */
export const resetAutomation = () => game.settings.set(MODULE_ID, "automation", {});
