/** The light mortar: Load, Launch and Recoiling Relocation. */
import { MODES, MODULE_ID, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { launchFormula, MORTAR_BURST, relocationDistance } from "../core/rules.js";
import { automationMode } from "../core/settings.js";
import { getRound } from "../core/state.js";
import { postCard } from "../ui/card.js";
import { cardOf, postArea } from "./damage.js";
import { checkRequirements, getItem, hasFeat } from "./requirements.js";
import { registerHandler, useAction } from "./use.js";

const stateOf = (actor) => actor.getFlag(MODULE_ID, "mortar") ?? { loaded: false, launched: null };
const setState = (actor, change) => actor.setFlag(MODULE_ID, "mortar", { ...stateOf(actor), ...change });

/** The module knows if the mortar is loaded only while it handles both actions. */
const tracksLoading = () => ["load-light-mortar", "launch-light-mortar"].every((id) => automationMode(id) !== MODES.off);

function refuse(key) {
  ui.notifications.warn(t(key));
  return false;
}

const loadMortar = {
  prepare({ actor }) {
    if (tracksLoading() && stateOf(actor).loaded) return refuse("Mortar.AlreadyLoaded");
    const overdrive = { name: "overdrive", type: "checkbox", label: t("Mortar.WithOverdrive"), value: true };
    return { fields: getRound(actor).remaining > 0 ? [overdrive] : [] };
  },
  async run(ctx) {
    await setState(ctx.actor, { loaded: true });
    await postCard({ ...cardOf(ctx), body: `<p>${t("Mortar.Loaded")}</p>` });
    return { deferCheck: !ctx.fields.overdrive };
  },
};

/** The damage of a Launch by this actor. */
export function mortarFormula(actor, held) {
  const boost = hasFeat(actor, "offensive-boost") ? actor.flags.pf2e.inventor?.offensiveBoost : null;
  return launchFormula({ level: actor.level, held, boost });
}

/** Recoiling Relocation is triggered by a Launch. Its spending dialog is the prompt. */
async function offerRelocation({ actor, event }) {
  const entry = getEntry("recoiling-relocation");
  if (!getItem(actor, entry) || automationMode(entry.id) === MODES.off || checkRequirements(actor, entry)) return;
  await useAction(actor, entry.id, { event });
}

const launchMortar = {
  prepare({ actor }) {
    const { loaded, launched } = stateOf(actor);
    const { key } = getRound(actor);
    if (key && launched === key) return refuse("Mortar.AlreadyLaunched");
    return tracksLoading() && !loaded ? refuse("Mortar.NotLoaded") : {};
  },
  async run(ctx) {
    const { actor, mode, dc, bonusHeld } = ctx;
    await setState(actor, { loaded: false, launched: getRound(actor).key });
    await postArea(cardOf(ctx), {
      mode,
      dc,
      formula: mortarFormula(actor, bonusHeld),
      template: `<p>@Template[burst|distance:${MORTAR_BURST}]</p>`,
    });
    await offerRelocation(ctx);
  },
};

const moveLine = (spent) => ({ label: t("Mortar.MoveUpTo"), value: t("Area.Feet", { feet: relocationDistance(spent) }) });

const relocation = {
  prepare: () => ({ preview: (spent) => [moveLine(spent)] }),
  async run(ctx) {
    await postCard({ ...cardOf(ctx), stats: [moveLine(ctx.spent)], body: `<p>${t("Mortar.Relocate")}</p>` });
  },
};

export function register() {
  registerHandler("load-light-mortar", loadMortar);
  registerHandler("launch-light-mortar", launchMortar);
  registerHandler("recoiling-relocation", relocation);
}
