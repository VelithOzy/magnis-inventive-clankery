/** The Overdrive check: a Crafting check that gains Charge. */
import { MODES, MODULE_ID, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { overdriveResult, standardDC } from "../core/rules.js";
import { automationMode } from "../core/settings.js";
import {
  activeCombatant, createQueue, getCharge, getRound, isInventor, markCrit, modifyCharge, remember, snapshot, useOverdriveSlot,
} from "../core/state.js";

const PREFIX = `${MODULE_ID}.overdrive.`;
/** Identifier of a check that the player rolled from the link in the text of an item. */
const LINK_PREFIX = `${PREFIX}link.`;
/** Roll options of every Overdrive check. The links in lang/parts/<lang>/items.json have them too. */
const CHECK = "clankery:overdrive-check";
const SOURCE = "clankery:source:";

/** Rolls wait for each other, for as long as a roll window is open. */
const inOrder = createQueue();
/** Results wait only for each other, so checks count in the order in which they were rolled. */
const applying = createQueue();
/** How many checks from links this client still has to apply, by actor uuid. */
const waiting = new Map();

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
  if (getRound(actor).remaining < 1) return null;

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
    extraRollOptions: [CHECK, `${SOURCE}${entry.id}`],
    callback: async (_roll, outcome) => {
      const gained = await applying(actor, () => applyResult(actor, { identifier, outcome, entryId: entry.id }));
      result = { outcome, gained: gained ?? 0, crit: gained !== null && outcome === "criticalSuccess" };
    },
  });
  return result;
}

/**
 * Gains the Charge of a check, uses one of the round's Overdrive actions, and stores what a Hero Point needs to know.
 * @returns {Promise<number|null>} the Charges gained, or null if another check has used the last action since the roll
 */
async function applyResult(actor, { identifier, outcome, entryId }) {
  const round = getRound(actor);
  if (round.remaining < 1) {
    warnNotCounted();
    return null;
  }
  const { gain, extraAction } = resultOf(outcome, entryId);
  if (gain && !round.key) ui.notifications.info(t("Console.OutOfCombat"));
  const { delta: gained } = await modifyCharge(actor, gain);
  await useOverdriveSlot(actor);
  // Two checks may be critical in one round. Only the first gives the extra action.
  const extra = extraAction && !round.crit;
  if (extra) await markCrit(actor, true);
  await actor.setFlag(MODULE_ID, "lastCheck", { identifier, outcome, gained, crit: extra, entry: entryId, round: round.key });
  return gained;
}

const warnNotCounted = () => ui.notifications.warn(t("Overdrive.NotCounted"));
const sourceOf = ({ options }) => options.find((option) => option.startsWith(SOURCE))?.slice(SOURCE.length) ?? null;

/**
 * The system rolls the link in the text of an item as an ordinary check. This gives the message the identifier of an
 * Overdrive check before it is created, so that every client and a later reroll take it for one.
 */
export function markLinkedCheck(message) {
  const context = message.flags.pf2e?.context;
  const { actor } = message;
  if (!context?.options?.includes(CHECK) || context.identifier || context.isReroll || !context.outcome) return;
  // The system lets anyone roll the link on a chat card for the actor of the card.
  if (!isInventor(actor) || !actor.isOwner || automationMode(sourceOf(context)) === MODES.off) return;
  if (getRound(actor).remaining - (waiting.get(actor.uuid) ?? 0) < 1) warnNotCounted();
  else message.updateSource({ "flags.pf2e.context.identifier": `${LINK_PREFIX}${foundry.utils.randomID()}` });
}

/**
 * Does the snapshot for undo belong to the action of this check, with nothing counted since? Then it stays, because it
 * also holds what the action itself changed.
 */
function hasSnapshot(actor, label) {
  const undo = actor.getFlag(MODULE_ID, "undo");
  const round = actor.getFlag(MODULE_ID, "round");
  const sameRound = undo?.round?.key === round?.key && undo?.round?.used === round?.used;
  return undo?.label === label && undo.charge === getCharge(actor).value && sameRound;
}

/** Applies a check that was rolled from a link. Runs on the client of the user who rolled it. */
export async function applyLinkedCheck(message) {
  const context = contextOf(message);
  const { actor } = message;
  if (!context?.identifier.startsWith(LINK_PREFIX) || message.isReroll) return;
  const { identifier, outcome } = context;
  const entryId = sourceOf(context);
  const label = getEntry(entryId)?.name ?? entryId;
  const count = (change) => waiting.set(actor.uuid, (waiting.get(actor.uuid) ?? 0) + change);
  count(1);
  try {
    await applying(actor, async () => {
      const before = hasSnapshot(actor, label) ? null : remember(actor);
      const gained = await applyResult(actor, { identifier, outcome, entryId });
      if (before && gained !== null) await snapshot(actor, label, before);
    });
  } finally {
    count(-1);
  }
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

  const { outcome, identifier } = context;
  const sourceId = sourceOf(context);
  const { gain } = resultOf(outcome, sourceId);
  const last = message.isReroll ? (actor.getFlag(MODULE_ID, "lastCheck") ?? {}) : null;
  if (last && (last.identifier !== identifier || last.outcome === outcome)) return null;
  const change = activeCombatant(actor) ? gain - (last?.gained ?? 0) : 0;
  const gained = Math.min(Math.max(change, -charge.value), charge.max - charge.value);
  return { actor, outcome, gained, sourceId };
}

/** After a Hero Point: replaces the result of the last check, applying only the difference. */
export async function reapplyReroll(message) {
  // The first result may not be applied yet.
  if (contextOf(message) && message.actor) await applying(message.actor, () => replaceResult(message));
}

async function replaceResult(message) {
  const context = contextOf(message);
  const actor = message.actor;
  const last = actor.getFlag(MODULE_ID, "lastCheck");
  if (last?.identifier !== context.identifier || last.outcome === context.outcome) return;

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
