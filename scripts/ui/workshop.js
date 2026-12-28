/** GM window: how much of each action is automated, and the table rulings. */
import { MODES, MODULE_ID, t } from "../constants.js";
import { usable } from "../core/catalog.js";
import { automationMode, setting } from "../core/settings.js";
import { controlKind, controlShape, KINDS } from "./gauge.js";

const { ApplicationV2, HandlebarsApplicationMixin } = globalThis.foundry?.applications?.api ?? {};
const Base = ApplicationV2 ? HandlebarsApplicationMixin(ApplicationV2) : class {};

const modeOptions = (selected) =>
  Object.values(MODES).map((mode) => ({ mode, label: t(`Workshop.Mode.${mode}`), selected: mode === selected }));

/** Yes or no world settings of the module, with their texts. */
function rulings() {
  return [...game.settings.settings.values()]
    .filter((config) => config.namespace === MODULE_ID && config.scope === "world" && config.type === Boolean)
    .map(({ key, name, hint }) => ({ key, name: t(name), hint: t(hint), value: setting(key) }));
}

/** Usable catalog entries in display order, each with its automation level. */
export function workshopGroups() {
  const entries = usable().toSorted((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  return KINDS
    .map((id) => ({
      id,
      label: t(`Kind.${id}`),
      shape: controlShape(id),
      modes: modeOptions(),
      entries: entries
        .filter((entry) => controlKind(entry) === id)
        .map(({ id: entryId, name, level }) => ({ id: entryId, name, level, modes: modeOptions(automationMode(entryId)) })),
    }))
    .filter((group) => group.entries.length);
}

/** Saves the form: `{mode: {[entryId]: level}, ruling: {[key]: boolean}}`. Only what changed is written. */
export async function saveWorkshop({ mode = {}, ruling = {} }) {
  if (Object.entries(mode).some(([id, level]) => automationMode(id) !== level)) {
    await game.settings.set(MODULE_ID, "automation", { ...setting("automation"), ...mode });
  }
  for (const [key, value] of Object.entries(ruling)) {
    if (setting(key) !== value) await game.settings.set(MODULE_ID, key, value);
  }
}

export class Workshop extends Base {
  static DEFAULT_OPTIONS = {
    id: "clankery-workshop",
    classes: ["clankery", "clankery-workshop"],
    tag: "form",
    window: { title: "CLANKERY.Workshop.Title", icon: "fa-solid fa-screwdriver-wrench", resizable: true, contentClasses: ["standard-form"] },
    position: { width: 620, height: 720 },
    actions: { bulk: Workshop.#onBulk },
    form: { handler: Workshop.#onSubmit, closeOnSubmit: true },
  };

  static PARTS = {
    main: { template: `modules/${MODULE_ID}/templates/workshop.hbs`, scrollable: [".clankery-workshop__scroll"] },
  };

  async _prepareContext() {
    return { groups: workshopGroups(), rulings: rulings() };
  }

  /** Sets every action of a group to one level, in the form only. */
  static #onBulk(event, target) {
    const { group, mode } = target.dataset;
    for (const input of this.element.querySelectorAll(`[data-group="${group}"] input[value="${mode}"]`)) input.checked = true;
  }

  static async #onSubmit(event, form, formData) {
    await saveWorkshop(foundry.utils.expandObject(formData.object));
    ui.notifications.info(t("Workshop.Saved"));
  }
}

export function register() {
  Hooks.once("init", () => {
    game.settings.registerMenu(MODULE_ID, "workshop", {
      name: "CLANKERY.Workshop.Title",
      label: "CLANKERY.Workshop.Open",
      hint: "CLANKERY.Workshop.Hint",
      icon: "fa-solid fa-screwdriver-wrench",
      type: Workshop,
      restricted: true,
    });
  });
}
