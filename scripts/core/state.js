/** Charge, the round counter, loans to allies and undo. The only file that writes Charge. */
import { CHARGE_SLUG, MODULE_ID } from "../constants.js";
import { clampCharge, overdriveLimit, roundKey } from "./rules.js";
import { setting } from "./settings.js";

/* Reading --------------------------------------------------------------------------------------------------------- */

/** @returns {{value: number, max: number}|null} null when the actor has no Charge resource */
export function getCharge(actor) {
  const resource = actor?.getResource?.(CHARGE_SLUG);
  return resource ? { value: resource.value, max: resource.max } : null;
}

export const isInventor = (actor) => !!getCharge(actor);
export const inOverdrive = (actor) => (getCharge(actor)?.value ?? 0) >= 1;

/** True if the actor has a feat or class feature with this slug. */
export const hasFeat = (actor, slug) => !!actor?.itemTypes?.feat.some((feat) => feat.slug === slug);

/**
 * The actor's combatant in an encounter that has started, or null. An old encounter may still be open in the tracker, so
 * the one that lifecycle.js recorded for an inventor comes first, then the newest.
 */
export function activeCombatant(actor) {
  if (!actor) return null;
  const started = game.combats.filter((combat) => combat.started);
  const own = started.map(({ combatants }) => combatants.find((c) => c.actor?.uuid === actor.uuid)).filter(Boolean);
  return own.find(({ parent }) => parent.id === actor.getFlag(MODULE_ID, "combat")) ?? own.at(-1) ?? null;
}

/** Overdrive actions of the inventor's current round, which lasts from their turn until their next one. */
export function getRound(actor) {
  const combatant = activeCombatant(actor);
  if (!combatant) return { key: null, used: 0, crit: false, limit: Infinity, remaining: Infinity };

  const { id: combatId, round, turn, turns } = combatant.parent;
  const key = roundKey({ combatId, round, turn, index: turns.findIndex((c) => c.id === combatant.id) });
  const stored = actor.getFlag(MODULE_ID, "round");
  const { used, crit } = stored?.key === key ? stored : { used: 0, crit: false };
  const limit = overdriveLimit({
    legendary: hasFeat(actor, "legendary-overdrive"),
    crit,
    endless: hasFeat(actor, "endless-capacitors"),
    hardCap: setting("hardCap"),
  });
  return { key, used, crit, limit, remaining: Math.max(0, limit - used) };
}

/* Who acts -------------------------------------------------------------------------------------------------------- */

/** The user who should see prompts for this actor: an active player who owns it, else the active GM. */
export function playerOf(actor) {
  const players = game.users.filter((user) => user.active && !user.isGM && actor.testUserPermission(user, "OWNER"));
  return players.find((user) => user.character?.id === actor.id) ?? players[0] ?? game.users.activeGM;
}

/** The one user whose client reacts to events of this actor: the active GM, else the player. */
export const responsibleUser = (actor) => game.users.activeGM ?? playerOf(actor);
export const isResponsible = (actor) => !!actor && responsibleUser(actor)?.id === game.user.id;

/* Writing --------------------------------------------------------------------------------------------------------- */

/**
 * Creates a function that runs tasks one after another per document, so that a task never works on values that an
 * earlier one is still changing.
 * @returns {<T>(document: {uuid: string}, task: () => Promise<T>) => Promise<T>}
 */
export function createQueue() {
  const tails = new Map();
  return (document, task) => {
    const result = (tails.get(document.uuid) ?? Promise.resolve()).then(task);
    tails.set(document.uuid, result.catch(() => {}));
    return result;
  };
}
const inOrder = createQueue();

const QUERY = `${MODULE_ID}.charge`;
const TIMEOUT = 6_000;

/** Changes that depend on the value of this moment. They run one after another on a single client, see write(). */
const WRITES = {
  async charge(actor, { amount, absolute = false, force = false }) {
    const charge = getCharge(actor);
    if (!charge) return { value: 0, max: 0, delta: 0 };
    const { value, max } = charge;
    const target = clampCharge(absolute ? amount : value + amount, max);
    const blocked = target > value && !force && !activeCombatant(actor);
    if (blocked || target === value || !actor.isOwner) return { value, max, delta: 0 };
    await actor.updateResource(CHARGE_SLUG, target);
    return { value: target, max, delta: target - value };
  },
  async openLoan(actor, loan) {
    await actor.setFlag(MODULE_ID, "loans", [...openLoans(actor), loan]);
  },
  async endLoan(actor, { id }) {
    const loan = openLoans(actor).find((other) => other.id === id);
    if (!loan) return;
    await actor.setFlag(MODULE_ID, "loans", openLoans(actor).filter((other) => other !== loan));
    await WRITES.charge(actor, { amount: loan.spent - 1 });
  },
};

/**
 * PF2e stores the Charge as an absolute number, so two clients that write at the same time would lose a change. The
 * player's client writes everything: its own changes at once, those of a GM or a trigger when they arrive there.
 */
async function write(actor, name, data) {
  const here = () => inOrder(actor, () => WRITES[name](actor, data));
  const writer = playerOf(actor);
  if (!writer || writer.isSelf || !actor.isOwner) return here();
  const request = { actorUuid: actor.uuid, name, data, until: game.time.serverTime + TIMEOUT / 2 };
  try {
    const answer = await writer.query(QUERY, request, { timeout: TIMEOUT });
    if (answer) return answer.result;
  } catch {
    // The player left, or their client sleeps.
  }
  return here();
}

/** The writer's side. A request that comes too late is refused, because its sender stops waiting and writes it. */
async function onRequest({ actorUuid, name, data, until }, { user }) {
  const actor = fromUuidSync(actorUuid);
  if (!actor?.testUserPermission(user, "OWNER") || game.time.serverTime > until) return null;
  return { result: await inOrder(actor, () => WRITES[name](actor, data)) };
}

/**
 * Adds or removes Charges. The result is kept between 0 and the maximum.
 * @param {object} [options]
 * @param {boolean} [options.force] allow a gain outside an encounter
 * @returns {Promise<{value: number, max: number, delta: number}>} `delta` is what really changed
 */
export const modifyCharge = (actor, amount, { force } = {}) => write(actor, "charge", { amount, force });

/** Sets the number of Charges, with the same rules as modifyCharge(). */
export const setCharge = (actor, amount, { force } = {}) => write(actor, "charge", { amount, force, absolute: true });

function writeRound(actor, change) {
  return inOrder(actor, async () => {
    const { key, used, crit } = getRound(actor);
    if (key) await actor.setFlag(MODULE_ID, "round", { key, used, crit, ...change({ used, crit }) });
  });
}

/** Counts Overdrive actions against the current round. Does nothing outside an encounter. */
export const useOverdriveSlot = (actor, amount = 1) => writeRound(actor, ({ used }) => ({ used: Math.max(0, used + amount) }));
/** Records whether a critical success gave one more Overdrive action this round. */
export const markCrit = (actor, value) => writeRound(actor, () => ({ crit: !!value }));

/* Charge lent to allies ------------------------------------------------------------------------------------------- */

/**
 * The loans of an inventor that have not ended. This list decides: lifecycle.js deletes the effect of a loan that is not
 * in it, and ends a loan here when its last effect is gone.
 * @returns {{id: string, entryId: string, spent: number}[]}
 */
export const openLoans = (actor) => actor.getFlag(MODULE_ID, "loans") ?? [];

export const openLoan = (actor, loan) => write(actor, "openLoan", loan);
/** Ends a loan. The inventor regains its Charges, except one. Does nothing if the loan has already ended. */
export const endLoan = (actor, id) => write(actor, "endLoan", { id });

/** Every actor that can carry an effect of ours: those of the world, of placed tokens and of encounters. */
export function everyActor() {
  const placed = (canvas.tokens?.placeables ?? []).map((token) => token.actor);
  const fighting = game.combats.contents.flatMap((combat) => combat.combatants.map((combatant) => combatant.actor));
  return new Set([...game.actors, ...placed, ...fighting].filter(Boolean));
}

/** The effects of an inventor's loans, on every ally. */
export const loanEffects = (inventor) =>
  [...everyActor()].flatMap((actor) =>
    actor.itemTypes.effect.filter(({ flags }) => {
      const { effect, originUuid } = flags[MODULE_ID] ?? {};
      return effect === "ally-overdrive" && originUuid === inventor.uuid;
    }));

/* Undo ------------------------------------------------------------------------------------------------------------ */

/** Flags that an action can change besides the Charge. */
const COUNTERS = ["round", "redundancies", "mines", "mortar", "reaction", "answered", "loans"];

/** The Charge and the counters of an actor. Read it before an action changes them. */
export function remember(actor) {
  const counters = COUNTERS.map((key) => [key, foundry.utils.deepClone(actor.getFlag(MODULE_ID, key) ?? null)]);
  return { charge: getCharge(actor)?.value ?? 0, ...Object.fromEntries(counters) };
}

/** Stores what undo() goes back to, replacing the previous snapshot. */
export async function snapshot(actor, label, before = remember(actor)) {
  if (isInventor(actor)) await actor.setFlag(MODULE_ID, "undo", { label, ...before });
}

/** The loans of a snapshot that are still open. Newer ones are not among them. */
export const stillOpen = (actor, { loans }) => (loans ?? []).filter(({ id }) => openLoans(actor).some((loan) => loan.id === id));

/**
 * Restores the last snapshot. Hit Points and effects stay as they are, except the Overdrive that the action lent, and
 * flow/strikes.js drops a Strike of the action that still waits for its damage.
 * @returns {Promise<boolean>} false when there is nothing to undo
 */
export async function undo(actor) {
  const saved = actor.getFlag(MODULE_ID, "undo");
  if (!saved) return false;
  const loans = stillOpen(actor, saved);
  const lent = (list) => list.reduce((sum, { spent }) => sum + spent - 1, 0);
  // What an older loan gave back since then is not in the snapshot.
  const repaid = lent(saved.loans ?? []) - lent(loans);
  await setCharge(actor, saved.charge + repaid, { force: true });
  await actor.update({
    ...Object.fromEntries(COUNTERS.map((key) => [`flags.${MODULE_ID}.${key}`, saved[key] ?? null])),
    [`flags.${MODULE_ID}.loans`]: loans,
    [`flags.${MODULE_ID}.undo`]: null,
    // A Hero Point spent later on the undone check must not change the Charge.
    [`flags.${MODULE_ID}.lastCheck`]: null,
  });
  return true;
}

export function register() {
  Hooks.once("init", () => {
    CONFIG.queries[QUERY] = onRequest;
  });
}
