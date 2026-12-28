/**
 * Actions built around a Strike or a maneuver, and the order to the construct companion.
 *
 * A Strike pays its Charge before the attack roll, but its damage still counts the Charge held at the start. A
 * temporary effect on whoever attacks makes up the difference until the damage is rolled.
 */
import { MODES, MODULE_ID, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { megatonEffect, reachEffect, strikePrimerEffect } from "../core/effects.js";
import { commandBonus, consequences, duoLeap, isHit, silkPenalty, wukongReach } from "../core/rules.js";
import { setting } from "../core/settings.js";
import { activeCombatant, getCharge } from "../core/state.js";
import { postCard, registerCardAction } from "../ui/card.js";
import { promptChoice } from "../ui/dialog.js";
import { expectedHeld, rollFormula, ruledBonus } from "./damage.js";
import { rollOverdriveCheck } from "./overdrive.js";
import { recordReaction } from "./reactions.js";
import { getCompanion, getInnovation, getInnovationItem, hasFeat } from "./requirements.js";
import { consequenceList } from "./saves.js";
import { registerHandler } from "./use.js";

const signed = (value) => (value < 0 ? `${value}` : `+${value}`);
const feet = (value) => t("Area.Feet", { feet: value });

/* Attacks to choose from ------------------------------------------------------------------------------------------ */

const isMelee = ({ item }) => item.isMelee;
const isUnarmed = ({ item }) => item.category === "unarmed";
const usageOf = ({ item }) => item.altUsageType ?? null;

/** Every Strike of an actor, with thrown and combination usages. Preparing the actor's data replaces these objects. */
const strikesOf = (actor) =>
  actor.system.actions.flatMap((action) => [action, ...(action.altUsages ?? [])]).filter(({ type }) => type === "strike");

function describe(strike, damageType) {
  const usage = usageOf(strike) === "thrown" ? "thrown" : isMelee(strike) ? "melee" : "ranged";
  const details = [t(`Strikes.Usage.${usage}`), damageType && game.i18n.localize(damageType)].filter(Boolean).join(", ");
  return `${strike.label} ${signed(strike.totalModifier)} (${details})`;
}

/** The attacks an actor can make now. A versatile weapon gives one per damage type, the current type first. */
function attacksOf(actor, legal = () => true) {
  return strikesOf(actor)
    .filter((strike) => strike.ready && legal(strike))
    .flatMap((strike) => {
      const attack = { actor, itemId: strike.item.id, slug: strike.slug, usage: usageOf(strike), label: describe(strike) };
      const types = strike.versatileOptions ?? [];
      if (!types.length) return [attack];
      return types
        .map(({ value, selected, label }, i) => ({
          current: selected,
          // PF2e stores the weapon's own damage type, which comes first, as null.
          attack: { ...attack, versatile: i === 0 ? null : value, label: describe(strike, label) },
        }))
        .sort((a, b) => b.current - a.current)
        .map((option) => option.attack);
    });
}

const findStrike = ({ actor, itemId, slug, usage }) =>
  strikesOf(actor).find((strike) => strike.item.id === itemId && strike.slug === slug && usageOf(strike) === usage);

/** Expanded Kinetics gives Kinetic Strike to inventors without a weapon innovation: they choose any weapon. */
function innovationAttacks(actor, legal = () => true) {
  const weapon = getInnovationItem(actor, "weapon");
  return attacksOf(actor, (strike) => legal(strike) && (!weapon || strike.item.id === weapon.id));
}

function companionAttacks(actor, legal) {
  const companion = getCompanion(actor);
  return companion?.isOwner ? attacksOf(companion, legal) : [];
}

function megatonAttacks(actor) {
  const known = getInnovation(actor);
  return [
    ...(known.has("weapon") ? innovationAttacks(actor) : []),
    ...(known.has("armor") ? attacksOf(actor, isMelee) : []),
    ...companionAttacks(actor),
  ];
}

/** Attacks that Offensive Boost improves. With an armor innovation the player may also have chosen one weapon. */
function boostedAttacks(actor) {
  const known = getInnovation(actor);
  const boost = actor.itemTypes.effect.find(({ slug }) => slug === "effect-offensive-boost");
  const weaponId = boost?.flags.pf2e?.rulesSelections?.weapon;
  return [
    ...(known.has("weapon") ? innovationAttacks(actor, isMelee) : []),
    ...(known.has("armor") ? attacksOf(actor, (strike) => isMelee(strike) && (isUnarmed(strike) || strike.item.id === weaponId)) : []),
    ...companionAttacks(actor, isMelee),
  ];
}

/* Multiple attack penalty ----------------------------------------------------------------------------------------- */

/** Attacks made in the current turn, by actor uuid. Only used to suggest the penalty. */
const attacksMade = new Map();

function countAttack(actor) {
  const combatant = activeCombatant(actor);
  // A companion is no combatant and acts in the inventor's turn. Attacks in the turn of another are reactions.
  const now = combatant ? combatant.parent.combatant?.id === combatant.id : game.combat?.started;
  if (now) attacksMade.set(actor.uuid, (attacksMade.get(actor.uuid) ?? 0) + 1);
}
const penaltyNow = (actor) => Math.min(attacksMade.get(actor.uuid) ?? 0, 2);

/* Dialog ---------------------------------------------------------------------------------------------------------- */

const select = (name, options, { value = options[0].value, hint } = {}) => ({
  name, type: "select", label: t(`Strikes.Field.${name}`), options, value, hint,
});
const penaltyField = (actor) =>
  select("penalty", [0, 1, 2].map((value) => ({ value, label: t(`Strikes.Penalty.${value}`) })), { value: penaltyNow(actor) });

function attackField(name, attacks, hint) {
  const severalActors = new Set(attacks.map(({ actor }) => actor)).size > 1;
  const options = attacks.map(({ actor, label }, value) => ({ value, label: severalActors ? `${actor.name}: ${label}` : label }));
  return select(name, options, { hint });
}

function warnNoAttack({ actor, entry }) {
  const onlyConstruct = [...getInnovation(actor)].join() === "construct" && !getCompanion(actor)?.isOwner;
  ui.notifications.warn(onlyConstruct ? t("Requirements.NoCompanion") : t("Strikes.NoAttack", { name: entry.name }));
  return false;
}

/** Asks for the attack if there is a choice, and for the penalty. */
function attackDialog(ctx, attacks, { penalty = true, preview } = {}) {
  if (!attacks.length) return warnNoAttack(ctx);
  ctx.attacks = attacks;
  const fields = [...(attacks.length > 1 ? [attackField("attack", attacks)] : []), ...(penalty ? [penaltyField(attacks[0].actor)] : [])];
  return { fields, performers: [], preview };
}
const chosen = ({ attacks, fields }) => ({ attack: attacks[fields.attack ?? 0], penalty: fields.penalty ?? 0 });

/**
 * What a Strike of an unstable action adds to its usual bonus of 1 damage per Charge held: the same again, which makes the
 * unstable bonus. By a table ruling, and only when Charge is spent.
 */
const extraBonus = ({ entry }, spent, held) => (entry.unstable && spent > 0 && setting("unstableStrikes") ? held : 0);

/** A construct companion gets the bonus of its inventor, unless the table has turned that off. */
const sharesBonus = (ctx, attack) => attack.actor === ctx.actor || setting("shareWithConstruct");

/** The part of the preview that all Unstable Strikes share. `state` holds the choices of the dialog. */
function bonusLine(ctx, attack, spent, state) {
  const held = sharesBonus(ctx, attack) ? expectedHeld(ctx, spent, state) : 0;
  return { label: t("Strikes.Bonus"), value: signed(held + extraBonus(ctx, spent, held)) };
}

/* One Strike ------------------------------------------------------------------------------------------------------ */

/**
 * The last Strike of each attacker, by actor id, while its damage or a Hero Point can still follow. Exists only on the
 * client that acted.
 */
const open = new Map();

const primer = (_ctx, _attack, data) => (data.cost || data.bonus ? strikePrimerEffect(data) : null);
const firstTarget = () => [...game.user.targets][0] ?? null;
const lastMessage = (actor, type) =>
  game.messages.contents.findLast(({ speaker, flags }) => speaker.actor === actor.id && flags.pf2e?.context?.type === type);

/** Adds the effect that makes up for the Charge paid since the action began, and gives the bonus of unstable actions. */
async function arm(strike) {
  const { ctx, attack } = strike;
  if (strike.applied) return;
  const source = strike.effect(ctx, attack, {
    cost: ctx.bonusHeld - getCharge(ctx.actor).value,
    bonus: sharesBonus(ctx, attack) ? extraBonus(ctx, ctx.spent, ctx.bonusHeld) : 0,
    predicate: [`item:id:${attack.itemId}`],
  });
  if (source) [strike.applied] = await attack.actor.createEmbeddedDocuments("Item", [source]);
}

async function disarm(strike) {
  const { applied, attack } = strike;
  strike.applied = null;
  if (applied && attack.actor.items.has(applied.id)) await applied.delete();
}

/** Runs what follows the Strike. Once only: a Hero Point may resolve the same Strike again. */
async function followUp(strike) {
  const { onDone } = strike;
  strike.onDone = null;
  await onDone?.(strike);
}

async function close(strike) {
  open.delete(strike.attack.actor.id);
  await disarm(strike);
  await followUp(strike);
}

/** The bonus of a construct companion is written by the client of the GM. Waits for it, but not forever. */
async function companionReady({ ctx, attack }) {
  if (attack.actor === ctx.actor || !setting("shareWithConstruct")) return;
  const shared = () => attack.actor.itemTypes.effect.find((effect) => effect.flags[MODULE_ID]?.effect === "companion-overdrive");
  for (let tries = 0; tries < 40 && (shared()?.badge?.value ?? 0) !== ctx.bonusHeld; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function rollDamage(strike) {
  const { ctx, attack, penalty, target, outcome, message } = strike;
  await companionReady(strike);
  const method = outcome === "criticalSuccess" ? "critical" : "damage";
  const checkContext = message.flags.pf2e.context;
  const roll = await findStrike(attack)[method]({ event: ctx.event, target, mapIncreases: penalty, checkContext });
  if (roll) strike.damage = lastMessage(attack.actor, "damage-roll");
  return !!roll;
}

/** Without a target the system does not know the result. */
const askOutcome = ({ entry }) =>
  promptChoice({
    title: entry.name,
    hint: t("Strikes.NoTarget"),
    options: ["criticalSuccess", "success", "failure"].map((value) => ({ value, label: t(`PF2E.Check.Result.Degree.Attack.${value}`) })),
  });

/** Continues after an attack roll, the first one or a reroll. */
async function resolve(strike, message) {
  const { ctx, attack } = strike;
  strike.message = message;
  strike.outcome = message.flags.pf2e.context.outcome ?? (await askOutcome(ctx));
  if (!strike.outcome) return;
  await strike.onOutcome?.(strike);
  if (!isHit(strike.outcome)) {
    await disarm(strike);
    await followUp(strike);
    return;
  }
  await arm(strike);
  if (ctx.mode !== MODES.full) return;
  // Taken out first, so that onMessage() does not close it as well.
  open.delete(attack.actor.id);
  if (await rollDamage(strike)) await close(strike);
  else open.set(attack.actor.id, strike);
}

/**
 * Pays the Charge and makes a Strike, with its damage in full mode. Otherwise the Strike stays open until the player
 * rolls the damage from the attack card or the turn ends.
 * @param {object} ctx context of useAction()
 * @param {object} options
 * @param {object} options.attack from attacksOf()
 * @param {number} options.penalty 0, 1 or 2 steps of multiple attack penalty
 * @param {Token|null} [options.target]
 * @param {(ctx: object, attack: object, data: {cost: number, bonus: number, predicate: string[]}) => object|null}
 *   [options.effect] source of the temporary effect. `predicate` limits it to the attack
 * @param {boolean} [options.required] if false, the bonus stays when the roll is cancelled
 * @param {(strike: object) => Promise<void>} [options.onOutcome] after the attack roll and after a reroll
 * @param {(strike: object) => Promise<void>} [options.onDone] after a miss, the damage or the end of the turn
 * @returns {Promise<boolean>} false if the attack roll was cancelled
 */
async function makeStrike(ctx, { attack, penalty, target = firstTarget(), effect = primer, required = true, onOutcome, onDone }) {
  const { actor, versatile, usage } = attack;
  const previous = open.get(actor.id);
  if (previous) await close(previous);
  if (versatile !== undefined) {
    await findStrike(attack).item.system.traits.toggles.update({ trait: "versatile", selected: versatile });
  }
  await ctx.commit();
  const strike = { ctx, attack, penalty, target, effect, onOutcome, onDone, applied: null, outcome: null, damage: null };
  try {
    await arm(strike);
    const { variants } = findStrike(attack);
    const roll = await (variants[penalty] ?? variants.at(-1)).roll({ event: ctx.event, target, altUsage: usage });
    if (!roll && required) {
      await disarm(strike);
      return false;
    }
    open.set(actor.id, strike);
    if (roll) await resolve(strike, lastMessage(actor, "attack-roll"));
    return !!roll;
  } catch (error) {
    open.delete(actor.id);
    await disarm(strike);
    throw error;
  }
}

/* Hooks ----------------------------------------------------------------------------------------------------------- */

async function onMessage(message) {
  const context = message.flags.pf2e?.context;
  if (!context || !message.actor) return;
  const isDamage = context.type === "damage-roll";
  if (!isDamage && !context.isReroll && context.traits?.includes("attack")) countAttack(message.actor);

  const strike = open.get(message.speaker.actor);
  if (!strike) return;
  if (isDamage && message.flags.pf2e.origin?.uuid?.endsWith(`.${strike.attack.itemId}`)) {
    strike.damage = message;
    if (!strike.outcome) {
      strike.outcome = context.outcome;
      await strike.onOutcome?.(strike);
    }
    await close(strike);
  } else if (context.isReroll && context.identifier === strike.message?.flags.pf2e.context.identifier) {
    await resolve(strike, message);
  }
}

/** Drops the open Strikes of an encounter. The system or lifecycle.js removes their effects. */
function dropStrikes(combat) {
  attacksMade.clear();
  const dropped = [...open].filter(([, { ctx }]) => combat.combatants.some(({ actor }) => actor?.uuid === ctx.actor.uuid));
  for (const [id] of dropped) open.delete(id);
  return dropped.map(([, strike]) => strike);
}

/** An undone action takes its open Strike along: the bonus ends and nothing follows. Other clients have none open. */
async function onUpdateActor(actor, changed) {
  if (changed.flags?.[MODULE_ID]?.undo !== null) return;
  for (const [id, strike] of open) {
    if (strike.ctx.actor.uuid !== actor.uuid) continue;
    open.delete(id);
    await disarm(strike);
  }
}

/* Kinetic Strike and Kinetic Maneuver ----------------------------------------------------------------------------- */

/** The highest item bonus of a check, to use again in the Overdrive check. */
function itemBonus(message) {
  const bonuses = message.flags.pf2e.modifiers.filter(({ type, enabled }) => enabled && ["item", "potency"].includes(type));
  const modifier = Math.max(0, ...bonuses.map((bonus) => bonus.modifier));
  return modifier ? [{ slug: "kinetic-item-bonus", label: t("Strikes.ItemBonus"), modifier, type: "item" }] : [];
}

const kineticStrike = {
  prepare: (ctx) => attackDialog(ctx, innovationAttacks(ctx.actor)),
  async run(ctx) {
    const { actor, entry, item, event } = ctx;
    // The Charge gained by the check must not count for the damage of this Strike.
    const onDone = ({ outcome, message }) =>
      rollOverdriveCheck(actor, { entry, item, event, modifiers: outcome === "criticalSuccess" ? itemBonus(message) : [] });
    return (await makeStrike(ctx, { ...chosen(ctx), onDone })) && { deferCheck: true };
  },
};

const MANEUVERS = ["disarm", "grapple", "reposition", "shove", "trip", "hide", "sneak"];
const SECRET = ["hide", "sneak"];

const kineticManeuver = {
  prepare({ actor }) {
    const maneuvers = MANEUVERS.map((value) => ({ value, label: t(game.pf2e.actions.get(value).name) }));
    return { fields: [select("maneuver", maneuvers), { ...penaltyField(actor), hint: t("Strikes.PenaltyHint") }] };
  },
  async run({ actor, event, fields: { maneuver, penalty } }) {
    const secret = SECRET.includes(maneuver);
    const [check] = await game.pf2e.actions.get(maneuver).use({ actors: [actor], event, multipleAttackPenalty: secret ? 0 : penalty });
    if (!check) return false;
    // Hide and Sneak are rolled in secret, so their bonus must not reveal the result.
    if (secret) return { modifiers: [{ slug: "kinetic-maneuver", label: t("Strikes.SecretBonus"), modifier: 1, type: "circumstance" }] };
    return { modifiers: check.outcome === "criticalSuccess" ? itemBonus(check.message) : [] };
  },
};

/* Command Construct ----------------------------------------------------------------------------------------------- */

const COMPANION_TIERS = {
  "paragon-companion": "paragon",
  "incredible-construct-companion": "incredible",
  "advanced-construct-companion": "advanced",
};
const bonusOfCommand = (actor, actions) =>
  commandBonus({ actions, tier: COMPANION_TIERS[Object.keys(COMPANION_TIERS).find((slug) => hasFeat(actor, slug))] });

function commandLines(actor, actions) {
  return [
    { label: t("Strikes.Command.Gets"), value: t("Strikes.Command.Actions", { actions: actions + 1 }) },
    { label: t("Strikes.Command.Bonus"), value: signed(bonusOfCommand(actor, actions)) },
  ];
}

const commandConstruct = {
  prepare: ({ actor }) => ({
    fields: [select("actions", [1, 2].map((value) => ({ value, label: t(`Strikes.Command.Spend.${value}`) })))],
    preview: (_spent, { fields }) => commandLines(actor, fields.actions),
  }),
  async run({ actor, token, item, entry, fields: { actions } }) {
    const companion = getCompanion(actor);
    await postCard({
      actor, token, item, entry,
      subtitle: companion?.name,
      stats: commandLines(actor, actions),
      body: `<p>${t("Strikes.Command.Body")}</p>`,
      buttons: companion
        ? [{ action: "open-companion", label: t("Strikes.Command.Open"), icon: "fa-solid fa-robot", data: { uuid: companion.uuid } }]
        : [],
    });
    const modifier = bonusOfCommand(actor, actions);
    return { modifiers: modifier ? [{ slug: "command-construct", label: entry.name, modifier, type: "circumstance" }] : [] };
  },
};

/* Unstable Strikes ------------------------------------------------------------------------------------------------ */

const silkPoison = (spent, held) =>
  consequences("silk-bracelet", "failure", { spent, bonus: ruledBonus(held) }).find(({ op }) => op === "persistent").formula;

/**
 * What each action adds to a normal Strike. `lines(spent, held)` fill the preview and the card. `saveId` is the catalog entry whose
 * save the target rolls after a hit.
 */
const UNSTABLE_STRIKES = {
  "megaton-strike": {
    attacks: megatonAttacks,
    effect: ({ spent }, _attack, data) => megatonEffect({ spent, ...data }),
    lines: (spent) => [{ label: t("Strikes.ExtraDice"), value: signed(spent) }],
    saveId: (actor) => (hasFeat(actor, "gigaton-strike") ? "gigaton-strike" : null),
  },
  "wukong-extension": {
    attacks: (actor) => innovationAttacks(actor, isMelee),
    effect: ({ spent }, { itemId }, data) => reachEffect({ feet: wukongReach(spent), itemId, ...data }),
    lines: (spent) => [{ label: t("Strikes.Reach"), value: feet(wukongReach(spent)) }],
  },
  "silk-bracelet": {
    attacks: (actor) => [...attacksOf(actor, isMelee), ...companionAttacks(actor, isMelee)],
    lines: (spent, held) => [
      { label: t("Strikes.SpeedPenalty"), value: feet(-silkPenalty(spent)) },
      { label: t("Strikes.Poison"), value: silkPoison(spent, held) },
    ],
    saveId: () => "silk-bracelet",
  },
  "distracting-explosion": {
    attacks: boostedAttacks,
    penalty: false,
    lines: (spent) => [{ label: t("Strikes.OnHit"), value: t(spent ? "Strikes.Disrupts" : "Strikes.DamageOnly") }],
  },
};

/** The card of the action, with the save of the target after a hit. */
async function postResult(ctx, { lines, saveId }, { outcome, target }) {
  const { actor, token, item, entry, mode, spent, held, bonusHeld, dc } = ctx;
  const subtitle = t(`PF2E.Check.Result.Degree.Attack.${outcome}`);
  const card = { actor, token, item, entry, spent, held, subtitle, stats: lines(spent, bonusHeld) };
  const entryId = isHit(outcome) ? saveId?.(actor) : null;
  if (entryId) {
    const { save } = getEntry(entryId);
    const bonus = ruledBonus(bonusHeld);
    card.body = consequenceList(entryId, spent, bonus);
    if (mode === MODES.charge) {
      card.body = `<p>@Check[${save.statistic}|dc:${dc}]</p>${card.body}`;
    } else {
      card.saves = { ...save, dc, entryId, spent, bonus, targets: target ? [target.document.uuid] : [], results: {} };
      if (!target) card.buttons = [{ action: "use-targets", label: t("Area.UseTargets"), icon: "fa-solid fa-crosshairs" }];
    }
  }
  await postCard(card);
}

const unstableStrike = {
  prepare(ctx) {
    const { attacks, lines, penalty } = UNSTABLE_STRIKES[ctx.entry.id];
    const list = attacks(ctx.actor);
    const preview = (spent, state) => [
      ...lines(spent, expectedHeld(ctx, spent, state)),
      bonusLine(ctx, list[state?.fields?.attack ?? 0], spent, state),
    ];
    return attackDialog(ctx, list, { penalty, preview });
  },
  async run(ctx) {
    const { actor, entry, trigger } = ctx;
    const action = UNSTABLE_STRIKES[entry.id];
    const onOutcome = (strike) => postResult(ctx, action, strike);
    if (!(await makeStrike(ctx, { ...chosen(ctx), effect: action.effect, onOutcome }))) return false;
    if (entry.cost === "reaction") await recordReaction(actor, trigger?.messageId);
    return {};
  },
};

/* Duo Dragon Kick ------------------------------------------------------------------------------------------------- */

const leapLines = (spent) => [
  { label: t("Strikes.Duo.Far"), value: feet(signed(duoLeap(spent).far)) },
  { label: t("Strikes.Duo.High"), value: feet(signed(duoLeap(spent).high)) },
];

/** One damage roll with the totals of several, so that resistances and weaknesses apply once per damage type. */
async function combineDamage(title, messages) {
  const totals = new Map();
  const persistent = [];
  for (const instance of messages.flatMap(({ rolls }) => rolls[0].instances)) {
    if (instance.persistent) {
      persistent.push(`(${instance.head.expression})[persistent,${instance.type}]`);
      continue;
    }
    const { total = 0, materials = new Set() } = totals.get(instance.type) ?? {};
    totals.set(instance.type, { total: total + instance.total, materials: materials.union(instance.materials) });
  }
  const direct = [...totals].map(([type, { total, materials }]) => `${total}[${[type, ...materials].join(",")}]`);
  const [{ speaker, flags }] = messages;
  const { context, target } = flags.pf2e;
  const note = `<p>${t("Strikes.Duo.Combined")}</p>`;
  await rollFormula([...direct, ...persistent].join(","), { speaker, title, note, flags: { pf2e: { context, target } } });
}

/**
 * The Charge of a critical hit is given by the client of the GM. If it came during the next Strike, it would add to the
 * bonus of that one. Waits for it, but not forever. `left` is the Charge after paying.
 */
async function critChargeArrived(actor, strike, left) {
  const expected = strike?.damage && strike.outcome === "criticalSuccess" && setting("critCharge") && activeCombatant(actor);
  for (let tries = 0; expected && tries < 20 && getCharge(actor).value === left; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const duoDragonKick = {
  prepare(ctx) {
    const { actor } = ctx;
    const mine = attacksOf(actor, isUnarmed);
    const unarmed = companionAttacks(actor, isUnarmed);
    // The attacks of a companion made as an NPC have no category.
    const theirs = unarmed.length ? unarmed : companionAttacks(actor, isMelee);
    if (!mine.length || !theirs.length) return warnNoAttack(ctx);
    ctx.attacks = { mine, theirs };
    return {
      fields: [
        attackField("attack", mine),
        penaltyField(actor),
        attackField("companionAttack", theirs, t("Strikes.Duo.TargetHint")),
      ],
      preview: (spent, state) => [...leapLines(spent), bonusLine(ctx, mine[0], spent, state)],
    };
  },
  async run(ctx) {
    const { actor, token, item, entry, event, spent, held, fields, attacks } = ctx;
    const [first = null, second = first] = game.user.targets;
    const done = [];
    const onDone = async (strike) => {
      done.push(strike);
      if (done.length < 2) return;
      const damage = done.map((each) => each.damage);
      if (first && first === second && damage.every(Boolean)) await combineDamage(entry.name, damage);
      if (setting("duoDragonCheck")) await rollOverdriveCheck(actor, { entry, item, event });
    };

    const attack = attacks.mine[fields.attack];
    await ctx.commit();
    const left = getCharge(actor).value;
    if (!(await makeStrike(ctx, { attack, penalty: fields.penalty, target: first, onDone }))) return false;
    await postCard({ actor, token, item, entry, spent, held, stats: leapLines(spent), body: `<p>${t("Strikes.Duo.Body")}</p>` });
    const companionAttack = attacks.theirs[fields.companionAttack];
    const penalty = penaltyNow(companionAttack.actor);
    await critChargeArrived(actor, done[0], left);
    await makeStrike(ctx, { attack: companionAttack, penalty, target: second, required: false, onDone });
    return {};
  },
};

/* Dual-Form Kinetics ---------------------------------------------------------------------------------------------- */

const dualFormKinetics = {
  prepare: () => ({ preview: (spent) => [{ label: t("Strikes.DualForm.Way"), value: t(`Strikes.DualForm.Cost.${spent}`) }] }),
  async run({ actor, token, item, entry, spent, held }) {
    const stats = [{ label: t("Strikes.DualForm.Way"), value: t(`Strikes.DualForm.Cost.${spent}`) }];
    await postCard({ actor, token, item, entry, spent, held, stats, body: `<p>${t(`Strikes.DualForm.Body.${spent}`)}</p>` });
    return {};
  },
};

export function register() {
  registerHandler("kinetic-strike", kineticStrike);
  registerHandler("kinetic-maneuver", kineticManeuver);
  registerHandler("command-construct", commandConstruct);
  registerHandler("unstable-strike", unstableStrike);
  registerHandler("duo-dragon-kick", duoDragonKick);
  registerHandler("dual-form-kinetics", dualFormKinetics);
  registerCardAction("open-companion", ({ data }) => fromUuidSync(data.uuid)?.sheet.render(true));

  Hooks.on("createChatMessage", onMessage);
  Hooks.on("combatTurnChange", (combat) => {
    for (const strike of dropStrikes(combat)) followUp(strike);
  });
  Hooks.on("deleteCombat", dropStrikes);
  Hooks.on("updateActor", onUpdateActor);
}
