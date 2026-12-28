/** Reactions, offered on the chat message that triggers them, and the damage of Electrify Armor. */
import { MODES, MODULE_ID, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { electrifyEffect, geobukseonEffect } from "../core/effects.js";
import { packUuid } from "../core/ids.js";
import { damageFormula, electrifyTriggers, isHit, negatedDamage, standardDC } from "../core/rules.js";
import { automationMode } from "../core/settings.js";
import { activeCombatant, getRound, isInventor, isResponsible, playerOf } from "../core/state.js";
import { buildTargetHelperFlags, targetHelperActive } from "../integrations/toolbelt.js";
import { postCard, registerCardAction } from "../ui/card.js";
import { html } from "../ui/html.js";
import { cardOf, expectedHeld, itemFor, postArea, postDamage, readable, ruledBonus } from "./damage.js";
import { checkRequirements, getInnovationItem, getItem, hasRevolutionary } from "./requirements.js";
import { claim, traitOptions } from "./saves.js";
import { registerHandler, useAction } from "./use.js";

const HP_PATH = "system.attributes.hp.value";
const CAST_SPELL = "origin:action:slug:cast-a-spell";
const RARITY_DC = { uncommon: 2, rare: 5, unique: 10 };
/** How many answered messages an actor remembers. */
const MEMORY = 10;

/* Effects of the inventor ----------------------------------------------------------------------------------------- */

/** Effects of one kind that this module created and that have not expired. */
export const effectsOf = (actor, kind) =>
  actor.itemTypes.effect.filter((effect) => effect.flags[MODULE_ID]?.effect === kind && !effect.remainingDuration.expired);

/** Adds an effect in the place of those that an earlier use left behind. */
export async function replaceEffect(actor, source, old = effectsOf(actor, source.flags[MODULE_ID].effect)) {
  if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((effect) => effect.id));
  await actor.createEmbeddedDocuments("Item", [source]);
}

/* What was already used ------------------------------------------------------------------------------------------- */

/** PF2e does not track reactions, so this knows only those used through the module. Always true outside encounters. */
export function reactionReady(actor) {
  const { key } = getRound(actor);
  return !key || actor.getFlag(MODULE_ID, "reaction") !== key;
}

const answeredBy = (actor) => actor.getFlag(MODULE_ID, "answered") ?? [];

/**
 * Records that the inventor used their reaction. Done before the effects, so that nobody can answer the same message
 * twice.
 * @param {Actor} actor
 * @param {string|null} [messageId] the message that triggered it
 */
export async function recordReaction(actor, messageId = null) {
  const answered = messageId ? [...answeredBy(actor), messageId].slice(-MEMORY) : answeredBy(actor);
  await actor.update({ [`flags.${MODULE_ID}.reaction`]: getRound(actor).key, [`flags.${MODULE_ID}.answered`]: answered });
}

/* Damage taken ---------------------------------------------------------------------------------------------------- */

/** Damage just taken on this client, by actor uuid. The message of the system leaves out what went below 0 HP. */
const damageTaken = new Map();

function onUpdateActor(actor, _changed, options, userId) {
  if (userId === game.user.id && options.damageTaken > 0) damageTaken.set(actor.uuid, options.damageTaken);
}

function onPreCreateMessage(message) {
  const uuid = readDamage(message)?.uuid;
  if (!damageTaken.has(uuid)) return;
  message.updateSource({ [`flags.${MODULE_ID}.damageTaken`]: damageTaken.get(uuid) });
  damageTaken.delete(uuid);
}

/** The damage that a message of the system reports, or null. `lost` is what really left the sheet, `total` all of it. */
function readDamage(message) {
  const { context, appliedDamage } = message?.flags.pf2e ?? {};
  if (context?.type !== "damage-taken" || !appliedDamage || appliedDamage.isHealing || appliedDamage.isReverted) return null;
  const { uuid, updates } = appliedDamage;
  const lost = updates.reduce((sum, { value }) => sum + value, 0);
  const total = message.flags[MODULE_ID]?.damageTaken ?? lost;
  return total > 0 ? { id: message.id, uuid, updates, lost, total, options: context.options ?? [] } : null;
}

const lastDamage = (actor) => readDamage(game.messages.contents.findLast((message) => readDamage(message)?.uuid === actor.uuid));

/**
 * Reverses part of the damage, last loss first: Hit Points, stamina, temporary Hit Points.
 * @returns {Promise<number>} what the actor got back
 */
async function giveBack(actor, token, { updates, lost, total }, prevented) {
  // What went below 0 HP was never taken from the sheet, so it is prevented first.
  const amount = Math.max(0, lost - Math.max(0, total - prevented));
  let left = amount;
  const changes = {};
  for (const { path, value } of updates.toReversed()) {
    const back = Math.min(value, left);
    left -= back;
    if (back && path === HP_PATH) await actor.applyDamage({ damage: -back, token: token ?? actor.prototypeToken, final: true });
    else if (back) changes[path] = foundry.utils.getProperty(actor, path) + back;
  }
  if (!foundry.utils.isEmpty(changes)) await actor.update(changes);
  return amount;
}

/**
 * Takes an amount off damage that was applied: at once in full automation, else with a button.
 * @returns {Promise<{body: string, buttons: object[]}>} parts for the card
 */
async function reduceDamage({ actor, token, mode }, damage, prevented) {
  const buttons = [];
  let body = "";
  if (mode === MODES.full) {
    body = `<p>${t("Reactions.GaveBack", { amount: await giveBack(actor, token, damage, prevented) })}</p>`;
  } else {
    const label = t("Reactions.GiveBack", { amount: Math.min(prevented, damage.total) });
    buttons.push({ action: "give-back", label, icon: "fa-solid fa-heart-circle-plus", data: { messageId: damage.id, prevented } });
  }
  if (actor.hasCondition("dying")) body += `<p>${t("Reactions.StillDying")}</p>`;
  return { body, buttons };
}

async function onGiveBack({ message: card, data: { messageId, prevented }, actor }) {
  const damage = readDamage(game.messages.get(messageId));
  if (!damage || !actor?.isOwner || !(await claim(card, "give-back"))) return;
  await giveBack(actor, actor.getActiveTokens(true, true)[0], damage, prevented);
}

/* Triggers -------------------------------------------------------------------------------------------------------- */

/** The damage that the reaction can answer: that of the clicked message, else the last one still unanswered. */
function openDamage({ actor, trigger }) {
  const damage = trigger ? readDamage(game.messages.get(trigger.messageId)) : lastDamage(actor);
  return damage && !answeredBy(actor).includes(damage.id) ? damage : null;
}

/** Without a clicked message the player chooses between the last damage and damage that nobody applied yet. */
function damageChoice({ trigger }, damage) {
  if (trigger || !damage) return [];
  const options = [
    { value: damage.id, label: t("Reactions.LastDamage", { amount: damage.total }) },
    { value: "", label: t("Reactions.NotApplied") },
  ];
  return [{ name: "answer", type: "select", label: t("Reactions.Answer"), options, value: damage.id }];
}

const chosenDamage = ({ trigger, fields }) => readDamage(game.messages.get(trigger?.messageId ?? fields.answer));

function alreadyAnswered({ actor, trigger }) {
  if (!answeredBy(actor).includes(trigger?.messageId)) return false;
  ui.notifications.warn(t("Reactions.Answered"));
  return true;
}

/* Negate Damage --------------------------------------------------------------------------------------------------- */

const negateDamage = {
  prepare(ctx) {
    if (alreadyAnswered(ctx)) return false;
    const preview = (spent) => [{ label: t("Reactions.Prevents"), value: negatedDamage(spent) }];
    return { fields: damageChoice(ctx, openDamage(ctx)), preview };
  },
  async run(ctx) {
    const { actor, spent } = ctx;
    const damage = chosenDamage(ctx);
    const prevented = negatedDamage(spent);
    await recordReaction(actor, damage?.id);
    const result = damage ? await reduceDamage(ctx, damage, prevented) : { body: `<p>${t("Reactions.ReduceFirst")}</p>` };
    await postCard({ ...cardOf(ctx), stats: [{ label: t("Reactions.Prevents"), value: prevented }], ...result });
  },
};

/* Geobukseon Retaliation ------------------------------------------------------------------------------------------ */

const PHYSICAL = ["category:physical", "type:bludgeoning", "type:piercing", "type:slashing"].map((end) => `item:damage:${end}`);

/** The highest resistance that the inventor already had against this damage. */
function knownResistance(actor, options) {
  const applies = ({ type }) => type === "physical" || options.includes(`item:damage:type:${type}`);
  return Math.max(0, ...actor.system.attributes.resistances.filter(applies).map(({ value }) => value));
}

const geobukseon = {
  prepare(ctx) {
    if (alreadyAnswered(ctx)) return false;
    const damage = openDamage(ctx);
    const physical = {
      name: "physical",
      type: "checkbox",
      label: t("Reactions.Physical"),
      hint: t("Reactions.PhysicalHint"),
      value: !!damage?.options.some((option) => PHYSICAL.includes(option)),
    };
    return {
      fields: [...damageChoice(ctx, damage), ...(damage ? [physical] : [])],
      preview: (spent) => [{ label: t("Reactions.Resistance"), value: spent }],
    };
  },
  async run(ctx) {
    const { actor, mode, dc, area, level, spent, bonusHeld, fields } = ctx;
    const damage = chosenDamage(ctx);
    await recordReaction(actor, damage?.id);
    // The new resistance counts for the damage that triggered the reaction. It does not add to an old one.
    const resisted = damage && fields.physical ? Math.max(0, spent - knownResistance(actor, damage.options)) : 0;
    const { body, buttons } = resisted ? await reduceDamage(ctx, damage, resisted) : { body: "", buttons: [] };
    const link = `<p>@UUID[${packUuid("effects", "effect-geobukseon-retaliation")}]</p>`;
    if (mode === MODES.full) await replaceEffect(actor, geobukseonEffect({ spent }));
    await postArea(cardOf(ctx), {
      mode,
      dc,
      formula: damageFormula("geobukseon-retaliation", { level, spent, held: bonusHeld }),
      template: `<p>@Template[${area.type}|distance:${area.distance}]</p>`,
      notes: (mode === MODES.full ? "" : link) + body,
      buttons,
    });
  },
};

/* Magical Sensors ------------------------------------------------------------------------------------------------- */

const isSpellCast = (message) => !!message.flags.pf2e?.origin?.rollOptions?.includes(CAST_SPELL);
const lastSpell = () => game.messages.contents.findLast((message) => message.visible && isSpellCast(message)) ?? null;

/** DC to recognize a spell, by its rank and rarity. */
function spellDC({ rank, rarity }) {
  return standardDC(2 * rank - 1, { pwol: game.pf2e.settings.variants.pwol.enabled }) + (RARITY_DC[rarity] ?? 0);
}

const magicalSensors = {
  prepare: (ctx) => (alreadyAnswered(ctx) ? false : {}),
  async run(ctx) {
    const { actor, entry, item, mode, trigger, event } = ctx;
    const message = trigger ? game.messages.get(trigger.messageId) : lastSpell();
    if (mode === MODES.full) {
      const spell = message?.item?.isOfType("spell") ? message.item : null;
      const roll = await actor.skills.crafting.roll({
        title: t("Reactions.RecognizeTitle", { name: entry.name }),
        // The check is secret, so the player sees neither the DC nor the result.
        dc: spell ? { value: spellDC(spell), visible: false } : null,
        item: item.actor === actor ? item : null,
        event,
        traits: ["secret"],
        extraRollOptions: ["secret", "action:recognize-spell", ...traitOptions(entry.traits)],
      });
      if (!roll) return false;
    } else {
      const check = "@Check[crafting|traits:secret|options:action:recognize-spell]";
      await postCard({ ...cardOf(ctx), body: `<p>${t("Reactions.Recognize")}</p><p>${check}</p>` });
    }
    await recordReaction(actor, message?.id);
  },
};

/* Buttons on the trigger ------------------------------------------------------------------------------------------ */

/** The inventors who may answer this message, each with the ids of their reactions. */
function answersTo(message) {
  const damage = readDamage(message);
  if (damage) {
    const actor = fromUuidSync(damage.uuid);
    return actor && lastDamage(actor)?.id === message.id ? [{ actor, ids: ["negate-damage", "geobukseon-retaliation"] }] : [];
  }
  if (!isSpellCast(message) || lastSpell()?.id !== message.id) return [];
  return game.actors
    .filter((actor) => actor.uuid !== message.actor?.uuid && activeCombatant(actor))
    .map((actor) => ({ actor, ids: ["magical-sensors"] }));
}

function isAvailable(actor, id) {
  const entry = getEntry(id);
  return automationMode(id) !== MODES.off && !!getItem(actor, entry) && !checkRequirements(actor, entry);
}

/** Shows the buttons only to the player of the inventor. */
function offerReactions(message, root) {
  for (const { actor, ids } of answersTo(message)) {
    const open = isInventor(actor) && playerOf(actor)?.id === game.user.id && reactionReady(actor);
    if (!open || answeredBy(actor).includes(message.id)) continue;
    const available = ids.filter((id) => isAvailable(actor, id)).map(getEntry);
    if (!available.length) continue;

    const section = document.createElement("div");
    section.className = "clankery clankery-card__buttons";
    section.innerHTML = html`${available.map(({ id, name, icon }) =>
      html`<button type="button" class="clankery-button" data-entry="${id}"><i class="${icon}" inert></i><span>${name}</span></button>`)}`;
    section.addEventListener("click", async (event) => {
      const id = event.target.closest("[data-entry]")?.dataset.entry;
      if (id && (await useAction(actor, id, { event, trigger: { messageId: message.id } }))) section.remove();
    });
    root.querySelector(".message-content")?.append(section);
  }
}

/* Electrify Armor ------------------------------------------------------------------------------------------------- */

const shockButton = () => ({ action: "electrify", label: t("Reactions.RollShock"), icon: "fa-solid fa-bolt" });
const armorEffect = (actor, spent, held) => electrifyEffect({ spent, dice: hasRevolutionary(actor) ? 2 : 1, bonus: ruledBonus(held) });
/** The effect while it lasts. It ends early when the armor innovation is taken off. */
const electrified = (actor) =>
  getInnovationItem(actor, "armor")?.isEquipped !== false && effectsOf(actor, "electrify-armor")[0];
const shockStat = (effect) => ({ label: t("Area.Damage"), value: readable(effect.flags[MODULE_ID].formula) });

const electrify = {
  prepare: (ctx) => ({ preview: (spent, state) => [shockStat(armorEffect(ctx.actor, spent, expectedHeld(ctx, spent, state)))] }),
  async run(ctx) {
    // The effect stores the damage, so the card and the hits need it at every automation level.
    const effect = armorEffect(ctx.actor, ctx.spent, ctx.bonusHeld);
    await replaceEffect(ctx.actor, effect);
    await postCard({ ...cardOf(ctx), stats: [shockStat(effect)], body: `<p>${t("Reactions.Electrified")}</p>`, buttons: [shockButton()] });
  },
};

/** @param {TokenDocument|null} [attacker] who touched or hit the armor, if known */
async function rollShock(actor, attacker = null) {
  const effect = electrified(actor);
  if (!effect) {
    ui.notifications.warn(t("Reactions.ElectrifyEnded"));
    return;
  }
  const entry = getEntry("electrify-armor");
  const item = await itemFor(actor, entry);
  const name = attacker?.playersCanSeeName ? attacker.name : t("Card.UnknownTarget");
  const rows = attacker && targetHelperActive() && buildTargetHelperFlags({ actor, item, targets: [attacker], traits: item.system.traits.value });
  await postDamage({
    actor,
    token: actor.getActiveTokens(true, true)[0],
    item,
    entry,
    formula: effect.flags[MODULE_ID].formula,
    options: ["damaging-effect"],
    note: attacker ? html`<p>${t("Reactions.Shocked", { name })}</p>` : "",
    flags: rows || {},
  });
}

/** One client answers each hit: full automation rolls, the other level posts a button. */
async function onAttack(message) {
  const { type, outcome, options = [], target, isReroll } = message.flags.pf2e?.context ?? {};
  if (type !== "attack-roll" || !isHit(outcome) || !electrifyTriggers(options)) return;
  const actor = fromUuidSync(target?.token ?? "")?.actor ?? fromUuidSync(target?.actor ?? "");
  const mode = automationMode("electrify-armor");
  if (!actor || mode === MODES.off || !isResponsible(actor) || !electrified(actor)) return;

  // The first roll of a reroll may have been a hit too, and then its damage is already in the chat.
  if (mode === MODES.full && !isReroll) {
    await rollShock(actor, message.token);
    return;
  }
  const entry = getEntry("electrify-armor");
  await postCard({ actor, item: await itemFor(actor, entry), entry, body: `<p>${t("Reactions.HitArmor")}</p>`, buttons: [shockButton()] });
}

export function register() {
  registerHandler("negate-damage", negateDamage);
  registerHandler("geobukseon-retaliation", geobukseon);
  registerHandler("magical-sensors", magicalSensors);
  registerHandler("electrify-armor", electrify);
  registerCardAction("give-back", onGiveBack);
  registerCardAction("electrify", ({ actor }) => (actor?.isOwner ? rollShock(actor) : null));
  Hooks.on("updateActor", onUpdateActor);
  Hooks.on("preCreateChatMessage", onPreCreateMessage);
  Hooks.on("createChatMessage", onAttack);
  Hooks.on("renderChatMessageHTML", offerReactions);
}
