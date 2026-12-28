/** Handlers for areas of damage, healing, repairs and single saving throws. */
import { MODES, MODULE_ID, OUTCOMES, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { searingImmunityEffect } from "../core/effects.js";
import { registerOp, runAsOwner } from "../core/gm.js";
import {
  chargeCost, consequences, damageFormula, explodeDice, leapDistance, REPAIR_DAMAGE, repairAmount, searingFormula, standardDC, unstableBonus,
} from "../core/rules.js";
import { setting } from "../core/settings.js";
import { getCharge } from "../core/state.js";
import { postCard, registerCardAction } from "../ui/card.js";
import { html } from "../ui/html.js";
import { link, postArea, postDamage, saveLink } from "./damage.js";
import { getCompanion, getInnovation, getInnovationItem, hasFeat, isUnstable } from "./requirements.js";
import { claim, consequenceList, currentTargets, traitOptions } from "./saves.js";
import { registerHandler } from "./use.js";

/** Charges after which the line of Gigavolt may end in a cone. */
const GIGAVOLT_CONE = 4;
/** Flat check against bleeding with the right kind of help. */
const BLEED_DC = 10;
const BLEED = "persistent-damage-bleed";

/* Shared parts ---------------------------------------------------------------------------------------------------- */

const paragraph = (content) => `<p>${content}</p>`;
/** "(6d6 + 10)[fire]" as "6d6 + 10 fire". */
const readable = (formula) =>
  formula
    .split(/,(?=[(\d])/)
    .map((part) => part.replace(/^\((.+)\)(?=\[)/, "$1").replace(/\[(.+)\]$/, " $1"))
    .join(" + ");

/** The item as if the performer owned it. Links and rolls of the card then start from the performer. */
function itemOf({ item, performer }) {
  return item.actor === performer ? item : new item.constructor(item.toObject(), { parent: performer });
}

/** What every card of this file has in common. */
const cardBase = (ctx, item) => ({
  actor: ctx.performer,
  token: ctx.performerToken,
  item,
  entry: ctx.entry,
  spent: ctx.spent,
  held: ctx.held,
});

const targetField = (options) => ({ name: "target", type: "select", label: t("Area.Target"), options, value: options[0].value });

/* Areas of damage ------------------------------------------------------------------------------------------------- */

/** Variable Core stores the damage type of Explode in a flag of the system. */
const formulaFor = ({ actor, entry, level }, spent, held) =>
  damageFormula(entry.id, { level, spent, held, type: actor.flags.pf2e.inventor?.explode });

/** The Charge that will count for the bonus with these choices of the dialog. use.js freezes the real number later. */
function expectedBonus({ entry, held }, spent, state) {
  if (!isUnstable(entry)) return 0;
  return setting("strictOrder") ? held - chargeCost(spent, state) : held;
}

const mayEndInCone = ({ actor, entry, held }) =>
  entry.id === "megavolt" && held >= GIGAVOLT_CONE && hasFeat(actor, "gigavolt");

/** What the table has to know or do besides the damage. Trusted HTML. */
function areaNotes({ actor, entry, spent, dc, area, fields }, item) {
  const notes = [consequenceList(entry.id, spent)];
  if (entry.id === "explode" && getInnovation(actor).has("mortar")) notes.push(paragraph(t("Area.MortarCentre")));
  if (entry.id === "megavolt" && hasFeat(actor, "gigavolt")) {
    notes.push(paragraph(t("Area.Gigavolt")));
    const distance = spent >= GIGAVOLT_CONE ? Math.min(fields.cone ?? 0, area.distance) : 0;
    if (distance > 0) notes.push(paragraph(`${t("Area.GigavoltCone")} ${link("Template", `cone|distance:${distance}`, item)}`));
  }
  if (entry.id === "celestial-cacophony") {
    const save = saveLink({ statistic: "reflex", basic: false }, dc, item);
    notes.push(paragraph(`${t("Area.GroundFire")} ${save}`), consequenceList("celestial-cacophony-ground", spent));
  }
  return notes.join("");
}

const areaDamage = {
  prepare(ctx) {
    const cone = {
      name: "cone",
      type: "number",
      label: t("Area.ConeLength"),
      hint: t("Area.ConeLengthHint", { charge: GIGAVOLT_CONE }),
      value: 0,
      min: 0,
    };
    return {
      fields: mayEndInCone(ctx) ? [cone] : [],
      preview: (spent, state) => [{ label: t("Area.Damage"), value: readable(formulaFor(ctx, spent, expectedBonus(ctx, spent, state))) }],
    };
  },

  async run(ctx) {
    const { actor, mode, dc, spent, area } = ctx;
    const item = itemOf(ctx);
    const formula = formulaFor(ctx, spent, ctx.bonusHeld);
    const template = paragraph(link("Template", `${area.type}|distance:${area.distance}`, item));
    const notes = areaNotes(ctx, item);

    await postArea(cardBase(ctx, item), { mode, formula, dc, template, notes, inventor: actor });
  },
};

/* Explosive Leap -------------------------------------------------------------------------------------------------- */

const leapLine = (spent) => ({ label: t("Area.LeapDistance"), value: t("Area.Feet", { feet: leapDistance(spent) }) });

const explosiveLeap = {
  prepare: () => ({ preview: (spent) => [leapLine(spent)] }),
  async run(ctx) {
    await postCard({ ...cardBase(ctx, itemOf(ctx)), stats: [leapLine(ctx.spent)], body: paragraph(t("Area.LeapFall")) });
  },
};

/* One creature, one save ------------------------------------------------------------------------------------------ */

const grabbedTargets = () => currentTargets().filter((token) => token.actor.hasCondition("grabbed", "restrained"));
const visibleName = (token, actor = token.actor) =>
  actor.isOwner || token.playersCanSeeName ? token.name : t("Card.UnknownTarget");

/** By a table ruling the persistent damage of Oil Fire gets the unstable bonus. */
const oilBonus = (held) => (setting("oilFireBonus") ? unstableBonus(held) : 0);

/** Oil Fire: the fire of a failed save, for the preview. */
function failureLine(ctx, spent, state) {
  const data = { spent, bonus: oilBonus(expectedBonus(ctx, spent, state)) };
  const { formula, damageType } = consequences(ctx.entry.id, "failure", data).find(({ op }) => op === "persistent");
  return { label: t("PF2E.Check.Result.Degree.Check.failure"), value: t("Area.Persistent", { formula, type: damageType }) };
}

const saveEffect = {
  prepare(ctx) {
    const foes = ctx.mode === MODES.full ? grabbedTargets().map((token) => ({ value: token.uuid, label: visibleName(token) })) : [];
    return { fields: foes.length > 1 ? [targetField(foes)] : [], preview: (spent, state) => [failureLine(ctx, spent, state)] };
  },

  async run(ctx) {
    const { actor, entry, mode, dc, spent, bonusHeld, fields } = ctx;
    const item = itemOf(ctx);
    const bonus = oilBonus(bonusHeld);
    const list = consequenceList(entry.id, spent, bonus);
    if (mode === MODES.charge) {
      await postCard({ ...cardBase(ctx, item), body: paragraph(saveLink(entry.save, dc, item)) + list });
      return;
    }
    const target = fields.target ?? grabbedTargets()[0]?.uuid;
    const targets = target ? [target] : [];
    const saves = { ...entry.save, dc, entryId: entry.id, spent, bonus, targets, results: {}, sourceUuid: actor.uuid };
    await postCard({ ...cardBase(ctx, item), body: list, saves });
  },
};

/* Hit Points ------------------------------------------------------------------------------------------------------ */

const tokenOf = (actor) => actor.getActiveTokens(true, true)[0] ?? actor.prototypeToken;
const isImmune = (actor) =>
  actor.itemTypes.effect.some((effect) => effect.flags[MODULE_ID]?.effect === "searing-immunity" && !effect.remainingDuration.expired);

/**
 * The message of the inventor's last use of an action. The GM's client reads the facts there, because it does not trust
 * what a request says, and marks the message, so that one use changes Hit Points once.
 */
const lastUse = (source, entryId) =>
  game.messages.contents.findLast(({ flags }) => flags[MODULE_ID]?.entryId === entryId && flags[MODULE_ID].actorUuid === source.uuid);

/** @param {number} amount negative for damage */
async function changeHP(actor, entryId, amount, { final }) {
  const rollOptions = new Set(traitOptions(getEntry(entryId).traits));
  await actor.applyDamage({ damage: -amount, token: tokenOf(actor), rollOptions, final });
  return true;
}

/** Heals what the last use rolled. Works once every 10 minutes on a creature. */
async function heal({ sourceUuid }, { actor }) {
  const message = lastUse(fromUuidSync(sourceUuid), "searing-restoration");
  if (isImmune(actor) || !(await claim(message, "heal"))) return null;
  await actor.createEmbeddedDocuments("Item", [searingImmunityEffect()]);
  return changeHP(actor, "searing-restoration", message.rolls[0].total, { final: false });
}
function mayHeal(_data, { actor, source }) {
  const { rolls, flags } = lastUse(source, "searing-restoration") ?? {};
  if (flags?.[MODULE_ID].targetUuid !== actor.uuid) return false;
  const most = 10 * explodeDice(source.level) * Math.min(flags[MODULE_ID].spent, getCharge(source).max);
  return rolls[0].total > 0 && rolls[0].total <= most;
}

/** Changes the Hit Points of the construct companion. Repairs are not magic or medicine: nothing changes the amount. */
async function repairCompanion({ amount, sourceUuid }, { actor }) {
  const message = lastUse(fromUuidSync(sourceUuid), "haphazard-repair");
  return (await claim(message, "repair")) ? changeHP(actor, "haphazard-repair", amount, { final: true }) : null;
}
function mayRepair({ amount }, { actor, source }) {
  // The actor of a token has the same id as the companion it stands for.
  if (!lastUse(source, "haphazard-repair") || getCompanion(source)?.id !== actor.id || !Number.isInteger(amount)) return false;
  const repaired = ["success", "criticalSuccess"].map((outcome) => repairAmount(outcome, source.skills.crafting.rank));
  return repaired.includes(amount) || (amount < 0 && amount >= -REPAIR_DAMAGE.max);
}

/** Creatures that Searing Restoration can heal: targets first, then the inventor and adjacent allies. */
function healingTargets({ actor, token }) {
  const healers = [token, tokenOf(getCompanion(actor) ?? actor)].map((document) => document?.object).filter(Boolean);
  const near = (canvas.tokens?.placeables ?? []).filter(
    (other) => !other.document.hidden && other.actor?.isAllyOf(actor) && healers.some((healer) => healer.distanceTo(other) <= 5),
  );
  const names = new Map([
    ...currentTargets().map((document) => [document.actor, visibleName(document)]),
    [actor, actor.name],
    ...near.map((other) => [other.actor, other.name]),
  ]);
  return [...names]
    .filter(([creature]) => creature.isOfType("creature") && creature.modeOfBeing === "living" && !isImmune(creature))
    .map(([creature, label]) => ({ value: creature.uuid, label }));
}

const searingRestoration = {
  prepare(ctx) {
    const preview = (spent) => [{ label: t("Area.Healing"), value: readable(searingFormula({ level: ctx.level, spent })) }];
    if (ctx.mode === MODES.charge) return { preview };
    const targets = healingTargets(ctx);
    if (!targets.length) {
      ui.notifications.warn(t("Area.NoHealingTarget", { name: ctx.entry.name }));
      return false;
    }
    return { preview, fields: [targetField(targets)] };
  },

  async run(ctx) {
    const { actor, entry, mode, spent, fields, performer, performerToken } = ctx;
    const item = itemOf(ctx);
    const formula = searingFormula(ctx);
    const immunity = paragraph(t("Area.SearingImmunity"));
    if (mode === MODES.charge) {
      const bleed = paragraph(`${t("Area.BleedCheck")} @Check[flat|dc:${BLEED_DC}]`);
      await postCard({ ...cardBase(ctx, item), body: paragraph(link("Damage", formula, item)) + bleed + immunity });
      return;
    }

    const target = await fromUuid(fields.target);
    if (!target.isOwner && !game.users.activeGM) {
      ui.notifications.warn(t("GM.None"));
      return false;
    }
    const name = visibleName(tokenOf(target), target);
    const bleed = {
      action: "bleed-check",
      label: t("Area.RollBleed", { name }),
      icon: "fa-solid fa-droplet",
      data: { targetUuid: target.uuid, sourceUuid: actor.uuid },
    };
    await postCard({
      ...cardBase(ctx, item),
      stats: [{ label: t("Area.Target"), value: name }],
      body: immunity,
      buttons: target.getCondition(BLEED) ? [bleed] : [],
    });
    const note = String(html`<p>${t("Area.HealingApplied", { name })}</p>`);
    const flags = { [MODULE_ID]: { actorUuid: actor.uuid, entryId: entry.id, spent, targetUuid: target.uuid, done: [] } };
    await postDamage({ actor: performer, token: performerToken, item, entry, formula, kind: "healing", note, flags });
    await runAsOwner(target, "heal", { sourceUuid: actor.uuid });
  },
};

/** Only a creature that was just healed gets the easier flat check, and only once. */
async function rollBleed({ messageId }, { actor }) {
  if (!isImmune(actor) || !(await claim(game.messages.get(messageId), "bleed-check"))) return null;
  await actor.getCondition(BLEED)?.clone({ "system.persistent.dc": BLEED_DC }, { keepId: true }).rollRecovery();
  return true;
}

const mayRollBleed = ({ messageId }, { actor, source }) =>
  !!game.messages.get(messageId)?.flags[MODULE_ID]?.buttons?.some(({ action, data }) =>
    action === "bleed-check" && data.targetUuid === actor.uuid && data.sourceUuid === source.uuid);

async function bleedCheck({ message, data: { targetUuid, sourceUuid } }) {
  const target = await fromUuid(targetUuid);
  if (target) await runAsOwner(target, "bleed-check", { messageId: message.id, sourceUuid });
}

/* Haphazard Repair ------------------------------------------------------------------------------------------------ */

/**
 * Innovations that need a repair. One without Hit Points on its sheet is listed too: the table keeps count of those.
 * A destroyed item is not, because Repair cannot bring it back.
 */
function repairSubjects(actor) {
  const kinds = getInnovation(actor);
  const items = ["armor", "weapon"].map((kind) => kinds.has(kind) && getInnovationItem(actor, kind)).filter(Boolean);
  const companion = getCompanion(actor);
  // A token that is not linked to its actor has its own Hit Points.
  const body = companion?.getActiveTokens()[0]?.actor ?? companion;
  return [
    ...items
      .filter((item) => !item.system.hp?.max || item.system.hp.value > 0)
      .map((item) => ({ value: item.uuid, label: item.name, hp: item.system.hp, item })),
    ...(body ? [{ value: body.uuid, label: body.name, hp: body.system.attributes.hp, companion: body }] : []),
    ...(kinds.has("mortar") ? [{ value: "mortar", label: t("Innovation.mortar"), hp: null }] : []),
  ].filter(({ hp }) => !hp?.max || hp.value < hp.max);
}

/** @returns {Promise<number>} the damage of a critical failure, after hardness */
async function rollRepairDamage({ performer, performerToken }, { label, item }) {
  const roll = await new Roll(REPAIR_DAMAGE.formula).evaluate();
  await roll.toMessage({
    speaker: ChatMessage.getSpeaker({ actor: performer, token: performerToken }),
    flavor: String(html`${t("Area.RepairDamage", { name: label })}`),
  });
  return Math.max(0, roll.total - (item?.system.hardness ?? 0));
}

async function applyRepair({ actor }, { item, companion, hp }, amount) {
  if (!amount || !hp?.max) return;
  if (item) await item.update({ "system.hp.value": Math.min(Math.max(hp.value + amount, 0), hp.max) });
  if (companion) await runAsOwner(companion, "repair", { amount, sourceUuid: actor.uuid });
}

const haphazardRepair = {
  prepare({ actor, entry, mode, level }) {
    const subjects = mode === MODES.full ? repairSubjects(actor) : [];
    if (mode === MODES.full && !subjects.length) {
      ui.notifications.warn(t("Area.NothingToRepair", { name: entry.name }));
      return false;
    }
    const { rank } = actor.skills.crafting;
    const dc = {
      name: "dc",
      type: "number",
      label: t("Area.RepairDC"),
      hint: t("Area.RepairDCHint"),
      value: standardDC(level, { pwol: game.pf2e.settings.variants.pwol.enabled }),
      min: 0,
    };
    return {
      fields: [...(subjects.length > 1 ? [targetField(subjects.map(({ value, label }) => ({ value, label })))] : []), dc],
      preview: () =>
        ["success", "criticalSuccess"].map((outcome) => ({
          label: t(`PF2E.Check.Result.Degree.Check.${outcome}`),
          value: t("Area.HitPoints", { amount: repairAmount(outcome, rank) }),
        })),
    };
  },

  async run(ctx) {
    const { actor, entry, mode, fields, event } = ctx;
    const item = itemOf(ctx);
    const { crafting } = actor.skills;
    if (mode === MODES.charge) {
      const [success, crit] = ["success", "criticalSuccess"].map((outcome) => repairAmount(outcome, crafting.rank));
      const results = t("Area.RepairResults", { success, crit, damage: `@Damage[${REPAIR_DAMAGE.formula}]` });
      const check = link("Check", `crafting|dc:${fields.dc}`, item, ["action:repair"]);
      await postCard({ ...cardBase(ctx, item), body: paragraph(check) + paragraph(results) });
      return;
    }

    const subjects = repairSubjects(actor);
    const subject = subjects.find(({ value }) => value === fields.target) ?? subjects[0];
    const roll = await crafting.roll({
      title: t("Area.RepairTitle", { name: entry.name }),
      dc: { value: fields.dc, visible: true },
      item: item === ctx.item ? item : null,
      event,
      extraRollOptions: ["action:repair", ...traitOptions(entry.traits)],
    });
    if (!roll) return false;

    const outcome = OUTCOMES[roll.degreeOfSuccess];
    const amount = outcome === "criticalFailure" ? -(await rollRepairDamage(ctx, subject)) : repairAmount(outcome, crafting.rank);
    const result = amount > 0 ? "Area.Repaired" : amount < 0 ? "Area.RepairDamaged" : "Area.RepairNothing";
    await postCard({
      ...cardBase(ctx, item),
      body: String(html`<p>${t(result, { name: subject.label, amount: Math.abs(amount) })}</p>`),
    });
    // After the card, which is the proof of the use for the GM's client.
    await applyRepair(ctx, subject, amount);
  },
};

export function register() {
  registerHandler("area-damage", areaDamage);
  registerHandler("explosive-leap", explosiveLeap);
  registerHandler("save-effect", saveEffect);
  registerHandler("searing-restoration", searingRestoration);
  registerHandler("haphazard-repair", haphazardRepair);
  registerOp("heal", heal, { allow: mayHeal });
  registerOp("repair", repairCompanion, { allow: mayRepair });
  registerOp("bleed-check", rollBleed, { allow: mayRollBleed });
  registerCardAction("bleed-check", bleedCheck);
}
