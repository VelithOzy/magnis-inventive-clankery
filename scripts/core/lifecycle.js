/** Reacts to encounters, turns, rest, rerolls and Charge changes. One client acts for each actor: isResponsible(). */
import { CHARGE_SLUG, HOOKS, MODULE_ID } from "../constants.js";
import { applyLinkedCheck, isOverdriveCheck, markLinkedCheck, readCheck, reapplyReroll } from "../flow/overdrive.js";
import { getCompanion } from "../flow/requirements.js";
import { companionOverdriveEffect, overdriveEffect } from "./effects.js";
import { setting } from "./settings.js";
import {
  activeCombatant, createQueue, endLoan, everyActor, getCharge, isInventor, isResponsible, loanEffects, modifyCharge, openLoans, playerOf, setCharge,
} from "./state.js";

/** Marks our own writes to the Overdrive effect, so that they are not taken for a player's click on its counter. */
const SYNC = { clankerySync: true };
const MIRRORS = ["overdrive", "companion-overdrive"];

const inOrder = createQueue();
const flagsOf = (item) => item.flags[MODULE_ID] ?? {};
const effectsOf = (actor, kind) => actor.itemTypes.effect.filter((effect) => flagsOf(effect).effect === kind);
const ids = (items) => items.map((item) => item.id);
const actorsIn = (combat) => combat.combatants.map((combatant) => combatant.actor).filter(Boolean);
const isExpired = (effect) => effect.remainingDuration.expired;
const setFlags = (actor, flags) =>
  actor.update(Object.fromEntries(Object.entries(flags).map(([key, value]) => [`flags.${MODULE_ID}.${key}`, value])));

/* Charge changes -------------------------------------------------------------------------------------------------- */

/** Charge of each inventor as this client last saw it. Item updates do not carry the old value. */
const lastSeen = new Map();

function announceCharge(actor, value, max, userId) {
  const previous = lastSeen.get(actor.uuid) ?? 0;
  lastSeen.set(actor.uuid, value);
  if (value === previous) return;
  Hooks.callAll(HOOKS.chargeChanged, actor, { value, previous, max, userId });
  if (value > previous) Hooks.callAll(HOOKS.chargeGained, actor, value - previous, value, max, userId);
  else Hooks.callAll(HOOKS.chargeSpent, actor, previous - value, value, max, userId);
  if (!previous) Hooks.callAll(HOOKS.overdriveStarted, actor, value, max, userId);
  if (!value) Hooks.callAll(HOOKS.overdriveEnded, actor, userId);
}

/** Covers every way to change Charge: this module, the sheet, a macro, adding or removing the feature. */
function onChargeItem(item, userId, { removed = false } = {}) {
  const { actor } = item;
  // The source is already new here, while the prepared actor may still be the old one.
  const rule = item._source.system.rules?.find((r) => r.key === "SpecialResource" && r.slug === CHARGE_SLUG);
  if (!actor || !rule) return;
  const max = getCharge(actor)?.max ?? 0;
  announceCharge(actor, removed ? 0 : Math.min(rule.value ?? max, max), max, userId);
  if (isResponsible(actor)) syncOverdrive(actor);
}

/* Overdrive effect ------------------------------------------------------------------------------------------------ */

async function mirror(actor, kind, value, source) {
  const [existing, ...extra] = effectsOf(actor, kind);
  const stale = value > 0 ? extra : [existing, ...extra].filter(Boolean);
  if (stale.length) await actor.deleteEmbeddedDocuments("Item", ids(stale), SYNC);
  if (value < 1) return;
  if (!existing) {
    await actor.createEmbeddedDocuments("Item", [source]);
  } else if (existing.system.badge.value !== value) {
    const { badge, rules } = source.system;
    await existing.update({ "system.badge": badge, "system.rules": rules }, SYNC);
  }
}

/** Keeps one effect on the inventor and one on the construct companion, both equal to the Charge. */
function syncOverdrive(actor) {
  return inOrder(actor, async () => {
    const { value, max } = getCharge(actor) ?? { value: 0, max: 0 };
    await mirror(actor, "overdrive", value, overdriveEffect({ value, max }));

    const companion = getCompanion(actor);
    if (!companion?.isOwner) return;
    // Charges spent on a Strike of the companion still count until its damage is rolled.
    const pending = effectsOf(companion, "strike").reduce((sum, effect) => sum + flagsOf(effect).cost, 0);
    const shared = setting("shareWithConstruct") ? value + pending : 0;
    await mirror(companion, "companion-overdrive", shared, companionOverdriveEffect({ value: shared }));
  });
}

/** The inventor of a construct companion. A token that is not linked has its own copy of the actor, with the same id. */
const inventorOf = (companion) =>
  game.actors.find((actor) => isInventor(actor) && getCompanion(actor)?.id === companion?.id) ?? null;

/** A Strike effect that starts or ends on a companion changes the bonus it shares. */
function onStrikeEffect(item) {
  if (flagsOf(item).effect !== "strike") return;
  const inventor = inventorOf(item.actor);
  if (isResponsible(inventor)) syncOverdrive(inventor);
}

/** PF2e lets a player click the counter of an effect. On the Overdrive effect that edits the Charge. */
function onCounterEdited(item, options, userId, value) {
  const byHand = flagsOf(item).effect === "overdrive" && !options.clankerySync && userId === game.user.id;
  if (byHand && isInventor(item.actor)) setCharge(item.actor, value, { force: true });
}

/* Effects that depend on the turn order --------------------------------------------------------------------------- */

const position = (combatant) => combatant.parent.turns.findIndex((other) => other.id === combatant.id);

/** Sets when a new effect ends. PF2e counts from the initiative of whoever caused it, which is wrong for these. */
function onPreCreateItem(item) {
  const { until } = flagsOf(item);
  const own = until && activeCombatant(item.actor);
  const combatant = until === "turn" ? game.combat?.combatant : own;
  if (!until || !combatant) return;
  const thisRound = until === "turn" || position(own) > own.parent.turn;
  item.updateSource({ "system.start.initiative": combatant.initiative, "system.duration.value": thisRound ? 0 : 1 });
}

/** Deletes the effects of an actor that match and still exist, because two events can end the same one. */
function removeEffects(actor, matches) {
  return inOrder(actor, async () => {
    const effects = actor.itemTypes.effect.filter(matches);
    if (effects.length) await actor.deleteEmbeddedDocuments("Item", ids(effects));
  });
}

/** An ally lost the Overdrive of a loan. The loan ends with its last effect. */
function onLoanEffectDeleted(item) {
  const { effect, originUuid, loan } = flagsOf(item);
  const inventor = effect === "ally-overdrive" ? fromUuidSync(originUuid) : null;
  if (!isResponsible(inventor)) return;
  if (!loanEffects(inventor).some((other) => other.id !== item.id && flagsOf(other).loan === loan)) endLoan(inventor, loan);
}

/** Loans were opened or ended: allies keep only the effects of open ones, also allies outside the encounter. */
function dropEndedLoans(inventor) {
  const isOver = (effect) => !openLoans(inventor).some(({ id }) => id === flagsOf(effect).loan);
  for (const effect of loanEffects(inventor)) {
    if (isOver(effect) && isResponsible(effect.actor)) removeEffects(effect.actor, (other) => other.id === effect.id);
  }
}

/** A shared Overdrive boosted an ally's Strike damage: the inventor gains a Charge when their turn starts. */
function onDamageRolled(message) {
  const { type, sourceType } = message.flags.pf2e?.context ?? {};
  if (type !== "damage-roll" || sourceType !== "attack" || !message.actor) return;
  for (const effect of effectsOf(message.actor, "ally-overdrive")) {
    const { shared, originUuid } = flagsOf(effect);
    const inventor = shared ? fromUuidSync(originUuid) : null;
    if (isResponsible(inventor)) inventor.setFlag(MODULE_ID, "sharedHit", true);
  }
}

const CRITS_REMEMBERED = 20;

/**
 * By a table ruling a critical hit with a Strike gives the inventor a Charge, whatever the innovation is. This waits for
 * the damage roll, so that the new Charge does not count for the same hit, and so that it works without a target too.
 */
function onCriticalHit(message) {
  const { context, origin } = message.flags.pf2e ?? {};
  const isStrike = context?.type === "damage-roll" && context.sourceType === "attack" && ["weapon", "melee"].includes(origin?.type);
  if (!isStrike || context.outcome !== "criticalSuccess" || !message.actor || !setting("critCharge")) return;
  const inventor = isInventor(message.actor) ? message.actor : inventorOf(message.actor);
  const combat = activeCombatant(inventor)?.parent;
  if (!isResponsible(inventor) || !combat) return;
  const started = combat._stats?.createdTime ?? 0;
  /** Attacks of this encounter with the same weapon. */
  const isAttack = ({ speaker, flags, timestamp }) =>
    speaker.actor === message.speaker.actor && flags.pf2e?.context?.type === "attack-roll" &&
    flags.pf2e.origin?.uuid === origin.uuid && !(timestamp < started);
  inOrder(inventor, async () => {
    // Each attack counts once, also when its damage is rolled again or after another attack.
    const counted = inventor.getFlag(MODULE_ID, "critHits") ?? [];
    const attacks = game.messages.contents.filter(isAttack);
    // An attack without a target has no outcome. It can only be the one that this damage follows, so the latest.
    const attack = attacks.findLast(({ id, flags }, index) => {
      const outcome = flags.pf2e.context.outcome ?? (index === attacks.length - 1 ? "criticalSuccess" : null);
      return outcome === "criticalSuccess" && !counted.includes(id);
    });
    if (!attack) return;
    await setFlags(inventor, { critHits: [...counted, attack.id].slice(-CRITS_REMEMBERED) });
    await modifyCharge(inventor, 1);
  });
}

/* Encounters and turns -------------------------------------------------------------------------------------------- */

/** What an actor remembers only during one encounter. */
const FRESH = { round: null, turn: null, undo: null, lastCheck: null, sharedHit: false, loans: null };

/**
 * An encounter starts at 0 Charge, for late joiners too. Its id is stored, so that this happens only once.
 * @param {boolean} [joined] true when it has just begun or the inventor has just joined. Otherwise the encounter that the
 *   inventor is already in goes on, although another one advances
 */
function enterCombat(actor, combat, joined = false) {
  return inOrder(actor, async () => {
    const current = actor.getFlag(MODULE_ID, "combat");
    if (current === combat.id || (!joined && activeCombatant(actor)?.parent.id === current)) return;
    await setCharge(actor, 0);
    await setFlags(actor, { ...FRESH, combat: combat.id });
  });
}

/** Deletes our effects that belong to the encounter. Those that last minutes stay. */
async function removeCombatEffects(actor) {
  const mine = actor.itemTypes.effect.filter((item) => {
    const { effect } = flagsOf(item);
    return effect && !MIRRORS.includes(effect) && item.system.duration.unit !== "minutes";
  });
  if (mine.length) await actor.deleteEmbeddedDocuments("Item", ids(mine));
}

function leaveCombat(actor) {
  return inOrder(actor, async () => {
    const current = activeCombatant(actor)?.parent.id;
    // Charge belongs to the recorded encounter. An older one that is still open does not keep it.
    if (current && current === (actor.getFlag(MODULE_ID, "combat") ?? current)) return;
    await removeCombatEffects(actor);
    if (!isInventor(actor)) return;
    // The flags go first: loans that end after this give nothing back.
    await setFlags(actor, { ...FRESH, combat: null });
    await setCharge(actor, 0);
    const companion = getCompanion(actor);
    if (companion?.isOwner) await removeCombatEffects(companion);
  });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * PF2e deletes expired effects, unless the world turned that off. Then we end the ones that count until they are deleted:
 * the loans and the Strikes that waited for their damage.
 */
function endExpired() {
  if (game.pf2e.settings.automation.removeEffects) return;
  const ends = (effect) => ["ally-overdrive", "strike"].includes(flagsOf(effect).effect) && isExpired(effect);
  for (const actor of everyActor()) if (actor.itemTypes.effect.some(ends) && isResponsible(actor)) removeEffects(actor, ends);
}

/** Gains first, then the flag that makes the player's client fire the turnPrompt hook. */
function startTurn(actor, combat, round) {
  enterCombat(actor, combat);
  return inOrder(actor, async () => {
    const turn = `${combat.id}:${round}`;
    if (activeCombatant(actor)?.parent.id !== combat.id || actor.getFlag(MODULE_ID, "turn") === turn) return;
    for (let i = 0; i < 20 && loanEffects(actor).some(isExpired); i++) await wait(50);
    // Runs after the refunds even when it adds nothing, because Charge writes happen in order.
    await modifyCharge(actor, actor.getFlag(MODULE_ID, "sharedHit") ? 1 : 0);
    await setFlags(actor, { turn, sharedHit: false });
  });
}

function onUpdateCombat(combat, changed) {
  if (!combat.started || !("round" in changed)) return;
  for (const actor of actorsIn(combat)) if (isInventor(actor) && isResponsible(actor)) enterCombat(actor, combat, combat.round === 1);
}

function onCreateCombatant({ actor, parent: combat }) {
  if (combat.started && isInventor(actor) && isResponsible(actor)) enterCombat(actor, combat, true);
}

function onTurnChange(combat, _prior, current) {
  endExpired();
  const started = combat.combatants.get(current.combatantId)?.actor;
  if (isInventor(started) && isResponsible(started)) startTurn(started, combat, current.round);
}

function onDeleteCombat(combat) {
  if (!combat.started) return;
  for (const actor of actorsIn(combat)) if (isResponsible(actor)) leaveCombat(actor);
}

function onDeleteCombatant({ actor, parent: combat }) {
  if (combat.started && isResponsible(actor)) leaveCombat(actor);
}

/** Runs on the client of whoever rested. */
async function onRest(actor) {
  if (!isInventor(actor) || !actor.isOwner) return;
  await setCharge(actor, 0);
  const effects = actor.itemTypes.effect.filter((item) => flagsOf(item).effect && !MIRRORS.includes(flagsOf(item).effect));
  if (effects.length) await actor.deleteEmbeddedDocuments("Item", ids(effects));
  await setFlags(actor, { round: null, undo: null, lastCheck: null, redundancies: null, loans: null });
}

/* Messages and flags that become hooks ---------------------------------------------------------------------------- */

function onCreateMessage(message, _options, userId) {
  if (!isOverdriveCheck(message)) {
    onDamageRolled(message);
    onCriticalHit(message);
    return;
  }
  const check = readCheck(message);
  if (check) Hooks.callAll(HOOKS.overdriveCheck, check.actor, check.outcome, check.gained, check.sourceId, userId);
  if (userId !== game.user.id) return;
  if (message.isReroll) reapplyReroll(message);
  else applyLinkedCheck(message);
}

function onUpdateActor(actor, changed, _options, userId) {
  const flags = changed.flags?.[MODULE_ID];
  if (flags?.lastUse?.id) {
    const { entryId, spent, held } = actor.getFlag(MODULE_ID, "lastUse");
    Hooks.callAll(HOOKS.unstableUsed, actor, entryId, spent, held, userId);
  }
  if (flags?.companion && isResponsible(actor)) syncOverdrive(actor);
  if (flags && "loans" in flags) dropEndedLoans(actor);
  if (flags?.turn && setting("turnPrompts") && playerOf(actor)?.id === game.user.id) {
    Hooks.callAll(HOOKS.turnPrompt, actor);
  }
}

export function register() {
  Hooks.once("ready", () => {
    for (const actor of game.actors) if (isInventor(actor)) lastSeen.set(actor.uuid, getCharge(actor).value);
  });

  Hooks.on("preCreateItem", onPreCreateItem);
  Hooks.on("createItem", (item, _options, userId) => {
    onChargeItem(item, userId);
    onStrikeEffect(item);
  });
  Hooks.on("updateItem", (item, changed, options, userId) => {
    if (changed.system?.rules) onChargeItem(item, userId);
    if (changed.system?.badge) onCounterEdited(item, options, userId, item.system.badge?.value);
  });
  Hooks.on("deleteItem", (item, options, userId) => {
    onChargeItem(item, userId, { removed: true });
    onStrikeEffect(item);
    onCounterEdited(item, options, userId, 0);
    onLoanEffectDeleted(item);
  });

  Hooks.on("updateCombat", onUpdateCombat);
  Hooks.on("createCombatant", onCreateCombatant);
  Hooks.on("combatTurnChange", onTurnChange);
  Hooks.on("updateWorldTime", endExpired);
  Hooks.on("deleteCombat", onDeleteCombat);
  Hooks.on("deleteCombatant", onDeleteCombatant);
  Hooks.on("pf2e.restForTheNight", onRest);

  Hooks.on("preCreateChatMessage", markLinkedCheck);
  Hooks.on("createChatMessage", onCreateMessage);
  Hooks.on("updateActor", onUpdateActor);
}
