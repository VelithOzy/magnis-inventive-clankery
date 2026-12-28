/** Xidao Sea Mine Drop: the daily supply, placing mines and detonating them. */
import { MODULE_ID, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { damageFormula } from "../core/rules.js";
import { automationMode, setting } from "../core/settings.js";
import { getCharge, inOverdrive } from "../core/state.js";
import { postCard, registerCardAction } from "../ui/card.js";
import { cardOf, itemFor, postArea } from "./damage.js";
import { registerHandler } from "./use.js";

/** `used`: daily mines already placed. `batch`: id of the latest use, the only one with live mines. `left`: those mines. */
const stateOf = (actor) => actor.getFlag(MODULE_ID, "mines") ?? { used: 0, batch: null, left: 0 };
const setState = (actor, change) => actor.setFlag(MODULE_ID, "mines", { ...stateOf(actor), ...change });

/**
 * Daily mines that are still available. They cost no Charge, and there are as many as the maximum Charge. A table ruling
 * can ask for at least 1 Charge held.
 */
export function freeMines(actor) {
  if (setting("strictMines") && !inOverdrive(actor)) return 0;
  return Math.max(0, (getCharge(actor)?.max ?? 0) - stateOf(actor).used);
}

const mineFormula = (level) => damageFormula("sea-mine", { level, spent: 0, held: 0 });

const seaMines = {
  prepare({ actor, level, virtual }) {
    const available = virtual ? 0 : freeMines(actor);
    const free = {
      name: "free",
      type: "number",
      label: t("Mines.Free"),
      hint: t("Mines.FreeHint", { available }),
      value: 1,
      min: 0,
      max: available,
    };
    return {
      fields: available ? [free] : [],
      preview: (spent, { fields }) => [
        { label: t("Mines.Total"), value: spent + (fields.free ?? 0) },
        { label: t("Mines.DamageEach"), value: mineFormula(level) },
      ],
    };
  },

  async run(ctx) {
    const { actor, spent, fields } = ctx;
    const free = fields.free ?? 0;
    const placed = spent + free;
    if (!placed) {
      ui.notifications.warn(t("Mines.ChooseOne"));
      return false;
    }
    const batch = foundry.utils.randomID();
    await postCard({
      ...cardOf(ctx),
      stats: [{ label: t("Mines.Total"), value: placed }],
      body: `<p>${t("Mines.Place")}</p><p>@Template[square|distance:5]{${t("Mines.Mark")}}</p>`,
      buttons: [{ action: "detonate", label: t("Mines.Detonate"), icon: "fa-solid fa-explosion", data: { batch } }],
    });
    await setState(actor, { used: stateOf(actor).used + free, batch, left: placed });
  },
};

/** The button stays available, because it works once for each mine. */
async function detonate({ data: { batch }, actor }) {
  if (!actor?.isOwner) return;
  const { batch: latest, left } = stateOf(actor);
  if (batch !== latest || left < 1) {
    ui.notifications.warn(t(batch === latest ? "Mines.NoneLeft" : "Mines.Inert"));
    return;
  }
  await setState(actor, { left: left - 1 });

  const entry = getEntry("xidao-sea-mine-drop");
  const token = actor.getActiveTokens(true, true)[0] ?? null;
  await postArea({ actor, token, item: await itemFor(actor, entry), entry, spent: 0, held: 0 }, {
    mode: automationMode(entry.id),
    formula: mineFormula(actor.level),
    dc: (actor.classDCs?.inventor ?? actor.classDC)?.dc.value ?? null,
    // The area around a mine is a square, because PF2e emanations need a token to start from.
    template: `<p>@Template[square|distance:15]{${t("Mines.Area")}}</p>`,
    notes: `<p>${t("Mines.Left", { left: left - 1 })}</p>`,
  });
}

/** New mines come with daily preparations. Runs on the client of whoever rested. */
function onRest(actor) {
  if (actor.isOwner && stateOf(actor).used) setState(actor, { used: 0 });
}

export function register() {
  registerHandler("sea-mines", seaMines);
  registerCardAction("detonate", detonate);
  Hooks.on("pf2e.restForTheNight", onRest);
}
