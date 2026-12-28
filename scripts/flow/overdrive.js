/** The Overdrive check: a Crafting check that gains Charge. */
import { MODULE_ID, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { overdriveResult, standardDC } from "../core/rules.js";
import { activeCombatant, createQueue, getCharge, getRound, markCrit, modifyCharge, useOverdriveSlot } from "../core/state.js";

const PREFIX = `${MODULE_ID}.overdrive.`;
const SOURCE = "clankery:source:";

const inOrder = createQueue();

/** The Charge feat has its own list of results. */
const resultOf = (outcome, entryId) => overdriveResult(outcome, { focused: entryId === "charge" });

/**
 * Rolls the check, gains the Charge and uses one of the round's Overdrive actions. A check that starts while the window of
 * another is open waits for it, because it may have used the last action.
 * @param {Actor} actor
 * @param {object} [options]
 * @param {object} [options.entry] the catalog entry that gives the check
 * @param {object[]} [options.modifiers] PF2e modifiers or their data: `{slug, label, modifier, type}`
 * @returns {Promise<{outcome: string, gained: number, crit: boolean}|null>} null if the round has no Overdrive action
 *   left or the roll was cancelled
 */
export const rollOverdriveCheck = (actor, options = {}) => inOrder(actor, () => rollCheck(actor, options));

async function rollCheck(actor, { entry = getEntry("overdrive"), modifiers = [], item = null, event = null }) {
  const round = getRound(actor);
  if (round.remaining < 1) return null;

  const { Modifier, settings } = game.pf2e;
  const identifier = `${PREFIX}${foundry.utils.randomID()}`;
  let result = null;
  await actor.skills.crafting.roll({
    identifier,
    dc: { value: standardDC(actor.level, { pwol: settings.variants.pwol.enabled }), visible: true },
    title: t("Overdrive.CheckTitle", { name: entry.name }),
    // The system expects an item of the roller, not one read from a compendium.
    item: item?.actor === actor ? item : null,
    event,
    modifiers: modifiers.map((data) => (data instanceof Modifier ? data : new Modifier(data))),
    extraRollOptions: ["clankery:overdrive-check", `${SOURCE}${entry.id}`],
    callback: async (_roll, outcome) => {
      const { gain, extraAction } = resultOf(outcome, entry.id);
      const { delta: gained } = await modifyCharge(actor, gain);
      await useOverdriveSlot(actor);
      // Two checks may be critical in one round. Only the first gives the extra action.
      const extra = extraAction && !round.crit;
      if (extra) await markCrit(actor, true);
      await actor.setFlag(MODULE_ID, "lastCheck", { identifier, outcome, gained, crit: extra, entry: entry.id, round: round.key });
      result = { outcome, gained, crit: outcome === "criticalSuccess" };
    },
  });
  return result;
}

const contextOf = (message) => {
  const context = message.flags.pf2e?.context;
  return context?.identifier?.startsWith(PREFIX) ? context : null;
};
export const isOverdriveCheck = (message) => !!contextOf(message);

/**
 * Reads an Overdrive check message at the moment it is created, before its Charge is applied.
 * @returns {{actor: Actor, outcome: string, gained: number, sourceId: string}|null} null for other messages and for
 *   rerolls that change nothing
 */
export function readCheck(message) {
  const context = contextOf(message);
  const actor = message.actor;
  const charge = getCharge(actor);
  if (!context || !charge) return null;

  const { outcome, options, identifier } = context;
  const sourceId = options.find((option) => option.startsWith(SOURCE))?.slice(SOURCE.length) ?? null;
  const { gain } = resultOf(outcome, sourceId);
  const last = message.isReroll ? (actor.getFlag(MODULE_ID, "lastCheck") ?? {}) : null;
  if (last && (last.identifier !== identifier || last.outcome === outcome)) return null;
  const change = activeCombatant(actor) ? gain - (last?.gained ?? 0) : 0;
  const gained = Math.min(Math.max(change, -charge.value), charge.max - charge.value);
  return { actor, outcome, gained, sourceId };
}

/** After a Hero Point: replaces the result of the last check, applying only the difference. */
export async function reapplyReroll(message) {
  const context = contextOf(message);
  const actor = message.actor;
  const last = actor?.getFlag(MODULE_ID, "lastCheck");
  if (!context || last?.identifier !== context.identifier || last.outcome === context.outcome) return;

  const { outcome } = context;
  const { gain, extraAction } = resultOf(outcome, last.entry);
  const { delta } = await modifyCharge(actor, gain - last.gained);
  // The extra action belongs to the round of the check, so a later round does not get it.
  const round = getRound(actor);
  const extra = round.key === last.round ? extraAction && (last.crit || !round.crit) : last.crit;
  if (extra !== last.crit) await markCrit(actor, extra);
  await actor.setFlag(MODULE_ID, "lastCheck", { ...last, outcome, gained: last.gained + delta, crit: extra });

  // Assistive Gadgets: the bonus to Aid depends on the critical success.
  const crit = outcome === "criticalSuccess";
  for (const effect of actor.itemTypes.effect) {
    const flags = effect.flags[MODULE_ID];
    if (last.entry === "assistive-gadgets" && flags?.effect === "aid-prepared" && flags.crit !== crit) {
      await effect.setFlag(MODULE_ID, "crit", crit);
    }
  }
}
