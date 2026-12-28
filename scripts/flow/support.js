/** Overdrive actions without an attack, turn start free actions, and Charge lent to allies. */
import { HOOKS, MODES, MODULE_ID, OUTCOMES, t } from "../constants.js";
import { aidPreparedEffect, allyOverdriveEffect, quickenedEffect } from "../core/effects.js";
import { registerOp, runAsOwner } from "../core/gm.js";
import { packUuid } from "../core/ids.js";
import { overdriveResult } from "../core/rules.js";
import { automationMode } from "../core/settings.js";
import { activeCombatant, endLoan, getCharge, loanEffects, openLoan, openLoans } from "../core/state.js";
import { postCard, registerCardAction } from "../ui/card.js";
import { promptSpend } from "../ui/dialog.js";
import { cardOf } from "./damage.js";
import { rollOverdriveCheck } from "./overdrive.js";
import { effectsOf, recordReaction, replaceEffect } from "./reactions.js";
import { checkRequirements, hasFeat, ownedEntries } from "./requirements.js";
import { claim } from "./saves.js";
import { registerHandler, useAction } from "./use.js";

const AID_FEET = 15;
const AID_DC = 15;
const LOAN_FEET = 30;
const MAX_ALLIES = 6;

const paragraph = (key, data) => `<p>${t(key, data)}</p>`;
const effectLink = (id) => `<p>@UUID[${packUuid("effects", `effect-${id}`)}]</p>`;
const feet = (amount) => t("Area.Feet", { feet: amount });

function refuse(key, data) {
  ui.notifications.warn(t(key, data));
  return false;
}

/** Tokens of allies within a distance of the inventor, targets first. Without a token of the inventor, all allies. */
function alliesWithin({ actor, token }, distance) {
  const { targets } = game.user;
  return (canvas.tokens?.placeables ?? [])
    .filter((other) => other.actor?.isOfType("creature") && other.actor.isAllyOf(actor) && !other.document.hidden)
    .filter((other) => !token?.object || token.object.distanceTo(other) <= distance)
    .sort((a, b) => targets.has(b) - targets.has(a))
    .map((other) => other.document);
}

/** A field to choose one ally, or a warning when nobody is near enough. */
function allyField(ctx, distance) {
  const options = alliesWithin(ctx, distance).map((token) => ({ value: token.uuid, label: token.name }));
  if (!options.length) return refuse("Support.NoAlly", { feet: distance });
  return { name: "ally", type: "select", label: t("Support.Ally"), options, value: options[0].value };
}

/* Overdrive actions ----------------------------------------------------------------------------------------------- */

const MOVEMENTS = ["land", "burrow", "climb", "fly", "swim"];
const movementLabel = (type) => t(`PF2E.Actor.Speed.Type.${type[0].toUpperCase()}${type.slice(1)}`);
const speedOf = (actor, type) => actor.system.movement.speeds[type]?.value ?? 0;
const movementsOf = (actor) => MOVEMENTS.filter((type) => speedOf(actor, type) > 0);

const fiddlingMovement = {
  prepare({ actor }) {
    const options = movementsOf(actor).map((type) => ({ value: type, label: movementLabel(type) }));
    const movement = { name: "movement", type: "select", label: t("Support.Movement"), options, value: options[0]?.value };
    return { fields: options.length > 1 ? [movement] : [] };
  },
  async run(ctx) {
    const type = ctx.fields.movement ?? movementsOf(ctx.actor)[0] ?? "land";
    const stats = [{ label: movementLabel(type), value: feet(speedOf(ctx.actor, type)) }];
    await postCard({ ...cardOf(ctx), stats, body: paragraph("Support.Fiddling") });
  },
};

const charge = {
  async run(ctx) {
    const stats = OUTCOMES.toReversed().map((outcome) => ({
      label: t(`PF2E.Check.Result.Degree.Check.${outcome}`),
      value: `+${overdriveResult(outcome, { focused: true }).gain}`,
    }));
    await postCard({ ...cardOf(ctx), stats, body: paragraph("Support.Charging") });
  },
};

/* Assistive Gadgets ----------------------------------------------------------------------------------------------- */

const preparedFor = (actor, allyUuid) =>
  effectsOf(actor, "aid-prepared").filter((effect) => effect.flags[MODULE_ID].allyUuid === allyUuid);

const assistiveGadgets = {
  prepare(ctx) {
    if (ctx.mode === MODES.charge) return {};
    const field = allyField(ctx, AID_FEET);
    return field && { fields: [field] };
  },
  async run(ctx) {
    const { actor, entry, item, event, mode, fields } = ctx;
    if (mode === MODES.charge) {
      const aid = `<p>@Check[crafting|dc:${AID_DC}|options:action:aid,action:aid:crafting]</p>`;
      await postCard({ ...cardOf(ctx), body: paragraph("Support.AidLater") + aid });
      return {};
    }
    const { name: allyName, actor: ally } = fromUuidSync(fields.ally);
    await postCard({
      ...cardOf(ctx),
      stats: [{ label: t("Support.Ally"), value: allyName }],
      body: paragraph("Support.AidLater"),
      buttons: [{ action: "aid", label: t("Support.Aid"), icon: "fa-solid fa-handshake-angle", data: { allyUuid: ally.uuid } }],
    });
    // The result decides the bonus to Aid, so the check is rolled here and not by use.js.
    const check = await rollOverdriveCheck(actor, { entry, item, event });
    const source = aidPreparedEffect({ allyName, allyUuid: ally.uuid, crit: !!check?.crit });
    await replaceEffect(actor, source, preparedFor(actor, ally.uuid));
    return { deferCheck: true };
  },
};

/** Rolls Crafting to Aid the prepared ally. */
async function aid({ data: { allyUuid }, message, actor, event }) {
  if (!actor?.isOwner) return;
  const [prepared] = preparedFor(actor, allyUuid);
  if (!prepared) {
    refuse("Support.AidOver");
    return;
  }
  const dc = { name: "dc", type: "number", label: t("Support.AidDC"), hint: t("Area.RepairDCHint"), value: AID_DC, min: 0 };
  const choice = await promptSpend({ held: 0, max: 0, item: message.item, entry: { name: t("Support.Aid") } }, { options: [0], fields: [dc] });
  if (!choice) return;

  // The bonus counts the Charge held now, not when the gadgets were prepared.
  const bonus = prepared.flags[MODULE_ID].crit ? getCharge(actor).value : 0;
  const label = prepared.name;
  const modifiers = bonus ? [new game.pf2e.Modifier({ slug: "assistive-gadgets", label, modifier: bonus, type: "circumstance" })] : [];
  const results = await game.pf2e.actions
    .get("aid")
    .use({ actors: [actor], statistic: "crafting", difficultyClass: choice.fields.dc, modifiers, event });
  if (!results.length) return;
  await actor.items.get(prepared.id)?.delete();
  await recordReaction(actor);
}

/* Clockwork Celerity and Siege Celerity --------------------------------------------------------------------------- */

const celerity = {
  prepare({ actor }) {
    const combatant = activeCombatant(actor);
    return combatant && combatant.parent.combatant?.id === combatant.id ? {} : refuse("Support.OwnTurn");
  },
  async run(ctx) {
    const { actor, entry, mode } = ctx;
    if (mode === MODES.full) await replaceEffect(actor, quickenedEffect({ kind: entry.id }));
    await postCard({ ...cardOf(ctx), body: paragraph(`Effect.${entry.id}`) + (mode === MODES.full ? "" : effectLink(entry.id)) });
  },
};

/** Offers the free actions when the turn starts. The spending dialog is the prompt. */
async function offerCelerity(actor) {
  for (const entry of ownedEntries(actor)) {
    // Full Automation already gives this extra action.
    const redundant = entry.id === "clockwork-celerity" && hasFeat(actor, "full-automation");
    if (entry.handler !== "celerity" || redundant || automationMode(entry.id) === MODES.off) continue;
    if (!checkRequirements(actor, entry) && (await useAction(actor, entry.id))) return;
  }
}

/* Overdrive Ally, Shared Overdrive and Ubiquitous Overdrive ------------------------------------------------------- */

/** How many allies one use of each action can help. */
const HELPS = { "overdrive-ally": 1, "shared-overdrive": 1, "ubiquitous-overdrive": MAX_ALLIES };
const isShared = ({ entryId }) => entryId !== "overdrive-ally";
const loanOf = (effect) => effect.flags[MODULE_ID].loan;

async function openLoanFor({ actor, entry, spent }) {
  const loan = { id: foundry.utils.randomID(), entryId: entry.id, spent };
  await openLoan(actor, loan);
  return loan;
}

/** Gives an ally the bonus of an open loan. The amount comes from the inventor, not from the request. */
async function lendOverdrive({ loan: id, sourceUuid }, { actor }) {
  const loan = openLoans(fromUuidSync(sourceUuid)).find((other) => other.id === id);
  const source = allyOverdriveEffect({ value: loan.spent, shared: isShared(loan), originUuid: sourceUuid, loan: id });
  await actor.createEmbeddedDocuments("Item", [source]);
  return true;
}

function mayLend({ loan: id }, { actor, source }) {
  const loan = openLoans(source).find((other) => other.id === id);
  if (!loan || !actor.isAllyOf(source)) return false;
  const { spent, entryId } = loan;
  const helped = loanEffects(source).filter((effect) => loanOf(effect) === id).map((effect) => effect.actor);
  const legalAmount = Number.isInteger(spent) && spent >= 1 && spent <= getCharge(source).max;
  return legalAmount && helped.length < (HELPS[entryId] ?? 0) && !helped.includes(actor);
}

/** The open loans that a new one takes the place of: every shared one, or what the same ally has from Overdrive Ally. */
function replacedLoans({ actor, entry }, [{ actor: ally }]) {
  if (isShared({ entryId: entry.id })) return openLoans(actor).filter(isShared);
  const carried = loanEffects(actor).filter((effect) => effect.actor === ally).map(loanOf);
  return openLoans(actor).filter((loan) => !isShared(loan) && carried.includes(loan.id));
}

/** Lends the spent Charges to these tokens. The cost is paid once and comes back once, less one Charge. */
async function lend(ctx, tokens) {
  const { actor, commit } = ctx;
  const replaced = replacedLoans(ctx, tokens);
  await commit();
  const loan = await openLoanFor(ctx);
  const helped = [];
  for (const token of tokens) {
    if (await runAsOwner(token.actor, "lend-overdrive", { loan: loan.id, sourceUuid: actor.uuid })) helped.push(token.name);
  }
  if (!helped.length) return false;
  // These give their Charges back, so the new one was paid for first.
  for (const { id } of replaced) await endLoan(actor, id);
  await postLoan(ctx, { stats: [{ label: t("Support.Allies"), value: helped.join(", ") }] });
  return {};
}

async function postLoan(ctx, { stats = [], body = "", buttons = [] }) {
  const { entry, spent } = ctx;
  const ends = entry.id === "overdrive-ally" ? "Support.LoanTurn" : "Support.LoanEncounter";
  await postCard({
    ...cardOf(ctx),
    stats: [{ label: t("Support.StrikeDamage"), value: `+${spent}` }, ...stats],
    body: paragraph(ends) + (spent > 1 ? paragraph("Support.Refund", { amount: spent - 1 }) : "") + body,
    buttons,
  });
}

/** Without full automation the players drag the effect, and the inventor takes the Charges back with a button. */
async function postManualLoan(ctx) {
  const amount = ctx.spent - 1;
  const buttons = [];
  if (amount) {
    await ctx.commit();
    const { id } = await openLoanFor(ctx);
    buttons.push({ action: "regain-loan", label: t("Support.Regain", { amount }), icon: "fa-solid fa-rotate-left", data: { loan: id } });
  }
  const link = effectLink(ctx.entry.id === "overdrive-ally" ? "overdrive-ally" : "shared-overdrive");
  await postLoan(ctx, { body: link, buttons });
}

async function regainLoan({ message, data: { loan }, actor }) {
  if (actor?.isOwner && (await claim(message, "regain-loan"))) await endLoan(actor, loan);
}

const overdriveAlly = {
  prepare(ctx) {
    if (ctx.mode === MODES.charge) return {};
    const field = allyField(ctx, LOAN_FEET);
    return field && { fields: [field] };
  },
  run: (ctx) => (ctx.mode === MODES.charge ? postManualLoan(ctx) : lend(ctx, [fromUuidSync(ctx.fields.ally)])),
};

/** The allies chosen at daily preparations, or anyone in range if none were. */
function ubiquitousAllies(ctx) {
  const chosen = ctx.actor.getFlag(MODULE_ID, "allies") ?? [];
  return alliesWithin(ctx, LOAN_FEET).filter(({ actor }) => !chosen.length || chosen.includes(actor.uuid));
}

const ubiquitousOverdrive = {
  prepare(ctx) {
    if (ctx.mode === MODES.charge) return {};
    const allies = ubiquitousAllies(ctx);
    if (!allies.length) return refuse("Support.NoAlly", { feet: LOAN_FEET });
    return { fields: allies.map(({ id, name }, i) => ({ name: id, type: "checkbox", label: name, value: i < MAX_ALLIES })) };
  },
  run(ctx) {
    if (ctx.mode === MODES.charge) return postManualLoan(ctx);
    const chosen = ubiquitousAllies(ctx).filter(({ id }) => ctx.fields[id]);
    if (!chosen.length || chosen.length > MAX_ALLIES) return refuse("Support.ChooseAllies", { max: MAX_ALLIES });
    return lend(ctx, chosen);
  },
};

export function register() {
  registerHandler("fiddling-movement", fiddlingMovement);
  registerHandler("charge", charge);
  registerHandler("assistive-gadgets", assistiveGadgets);
  registerHandler("celerity", celerity);
  registerHandler("overdrive-ally", overdriveAlly);
  registerHandler("ubiquitous-overdrive", ubiquitousOverdrive);
  registerOp("lend-overdrive", lendOverdrive, { allow: mayLend });
  registerCardAction("aid", aid);
  registerCardAction("regain-loan", regainLoan);
  Hooks.on(HOOKS.turnPrompt, offerCelerity);
}
