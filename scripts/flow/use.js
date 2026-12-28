/** The single entry point for using an action: checks, asks, runs the handler and spends the Charge. */
import { MODES, MODULE_ID, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { entryUuid } from "../core/ids.js";
import { areasFor, chargeCost, spendOptions } from "../core/rules.js";
import { automationMode, setting } from "../core/settings.js";
import { getCharge, modifyCharge, remember, snapshot, stillOpen } from "../core/state.js";
import { postCard } from "../ui/card.js";
import { promptSpend } from "../ui/dialog.js";
import { ensureCompanion } from "./companion.js";
import { freeMines } from "./mines.js";
import { rollOverdriveCheck } from "./overdrive.js";
import { checkRequirements, getCompanion, getItem, hasBreakthrough, hasFeat, hasRevolutionary, isUnstable } from "./requirements.js";

const REDUNDANCIES_COOLDOWN = 600;
const handlers = new Map();
const running = new Set();
/** The action of each actor whose Charge is counted but not paid yet, by actor uuid. */
const unpaid = new Map();

/**
 * @param {string} name the `handler` key of catalog entries
 * @param {{prepare?: (ctx: object) => Promise<false|object>, run: (ctx: object) => Promise<false|object|void>}} handler
 */
export function registerHandler(name, handler) {
  handlers.set(name, handler);
}

const tokenOf = (actor) => actor.getActiveTokens(true, true)[0] ?? null;

/** Unstable Redundancies works once every 10 minutes of world time. */
function redundanciesReady(actor) {
  const last = actor.getFlag(MODULE_ID, "redundancies");
  const elapsed = game.time.worldTime - last;
  return hasFeat(actor, "unstable-redundancies") && (last == null || elapsed >= REDUNDANCIES_COOLDOWN || elapsed < 0);
}

/** Who may carry out the action: the inventor, or the construct companion for some actions. */
function defaultPerformers(actor, entry) {
  const companion = entry.minion ? getCompanion(actor) : null;
  return companion ? [actor, companion].map((who) => ({ id: who.id, name: who.name, img: who.img, actor: who })) : [];
}

/** Adds the spending part to the context. Returns false if the player closed the dialog. */
async function ask(ctx, prepared) {
  const { actor, entry, virtual, held, max, level } = ctx;
  const tiers = { level, breakthrough: hasBreakthrough(actor), revolutionary: hasRevolutionary(actor) };
  const areas = prepared.areas ?? ((spent) => areasFor(entry.id, { ...tiers, spent }));
  const performers = prepared.performers ?? defaultPerformers(actor, entry);
  const options = spendOptions(entry.spend, { held, max, freeMines: !virtual && entry.spend?.kind === "mines" ? freeMines(actor) : 0 });
  if (!options.length) {
    ui.notifications.warn(t("Use.NotEnough", { name: entry.name, held }));
    return false;
  }
  const canRedundancies = !virtual && isUnstable(entry) && options.at(-1) > 1 && redundanciesReady(actor);
  const choice = await promptSpend(ctx, {
    options,
    areas,
    performers,
    fields: prepared.fields ?? [],
    preview: prepared.preview,
    canRedundancies,
  });
  if (!choice) return false;

  const { spent } = choice;
  const redundancies = canRedundancies && !!choice.redundancies && spent > 1;
  const performer = performers[choice.performerIndex]?.actor ?? actor;
  Object.assign(ctx, {
    spent,
    redundancies,
    cost: virtual ? 0 : chargeCost(spent, { redundancies }),
    area: areas(spent)[choice.areaIndex] ?? null,
    performer,
    performerToken: tokenOf(performer),
    fields: choice.fields ?? {},
  });
  return true;
}

/**
 * Freezes the Charges held at this moment: bonuses use this number even after the counter has changed. `before` is what
 * undo goes back to, read here because handlers change counters of their own. Until the payment no other action of the
 * actor may count on the same Charge.
 */
function freeze(ctx) {
  const { actor, entry, spent, virtual } = ctx;
  ctx.before = remember(actor);
  if (!virtual) ctx.held = getCharge(actor).value;
  if (spent > ctx.held) {
    ui.notifications.warn(t("Use.NotEnough", { name: entry.name, held: ctx.held }));
    return false;
  }
  if (spent > 0 && !virtual) {
    const other = unpaid.get(actor.uuid);
    if (other) {
      ui.notifications.warn(t("Use.Busy", { name: other.entry.name }));
      return false;
    }
    unpaid.set(actor.uuid, ctx);
  }
  ctx.bonusHeld = setting("strictOrder") ? ctx.held - chargeCost(spent, ctx) : ctx.held;
  if (entry.unstable && !isUnstable(entry)) ctx.bonusHeld = 0;
  return true;
}

function release(ctx) {
  if (unpaid.get(ctx.actor.uuid) === ctx) unpaid.delete(ctx.actor.uuid);
}

/** commit() and rollback() of a context. Both can be called more than once. */
function transaction(ctx) {
  const { actor, entry } = ctx;
  let paid = null;
  return {
    async commit() {
      if (paid || ctx.virtual) return;
      paid = { delta: 0, undo: foundry.utils.deepClone(actor.getFlag(MODULE_ID, "undo") ?? null) };
      await snapshot(actor, entry.name, ctx.before);
      ({ delta: paid.delta } = await modifyCharge(actor, -ctx.cost));
      release(ctx);
      if (ctx.redundancies) await actor.setFlag(MODULE_ID, "redundancies", game.time.worldTime);
    },
    async rollback() {
      if (!paid) return;
      const { delta, undo } = paid;
      paid = null;
      await modifyCharge(actor, -delta, { force: true });
      const flags = { undo, redundancies: ctx.before.redundancies, loans: stillOpen(actor, ctx.before) };
      await actor.update({ flags: { [MODULE_ID]: flags } });
    },
  };
}

async function carryOut(ctx, handler) {
  const { actor, entry } = ctx;
  const prepared = (await handler.prepare?.(ctx)) ?? {};
  if (prepared === false || !(await ask(ctx, prepared)) || !freeze(ctx)) return false;

  const result = await handler.run(ctx);
  if (result === false) {
    await ctx.rollback();
    return false;
  }
  await ctx.commit();
  // Spending on an action that can also gain Charge (Dual-Form Kinetics) makes it unstable instead.
  if (entry.overdrive && !ctx.spent && !result?.deferCheck) {
    await rollOverdriveCheck(actor, { entry, modifiers: result?.modifiers, item: ctx.item, event: ctx.event });
  }
  if (isUnstable(entry) && ctx.spent > 0) {
    // Every client sees this flag change, so lifecycle.js can fire the unstableUsed hook everywhere.
    const { spent, held } = ctx;
    await actor.setFlag(MODULE_ID, "lastUse", { id: foundry.utils.randomID(), entryId: entry.id, spent, held });
  }
  return true;
}

/**
 * Uses an action.
 * @param {Actor} actor the inventor
 * @param {string} entryId id from the catalog
 * @param {object} [options]
 * @param {Event} [options.event]
 * @param {Item} [options.item] the item that was clicked, else it is looked up
 * @param {{held: number}} [options.virtual] exploration use: pretend to hold this many Charges, change nothing
 * @param {object} [options.trigger] what a reaction or free action responds to, for the handler
 * @returns {Promise<boolean>} false if it was not used; then no Charge was spent
 */
export async function useAction(actor, entryId, { event = null, item = null, virtual = null, trigger = null } = {}) {
  const entry = getEntry(entryId);
  if (!entry) throw new Error(`${MODULE_ID} | unknown action "${entryId}"`);
  if (!actor.isOwner) {
    ui.notifications.warn(t("Use.NotOwner", { name: actor.name }));
    return false;
  }
  // A second click while the dialog or the roll of the first is open would pay twice.
  const key = `${actor.uuid}:${entryId}`;
  if (running.has(key)) return false;
  running.add(key);

  let ctx = null;
  try {
    item ??= getItem(actor, entry) ?? (await fromUuid(entryUuid(entry)));
    const token = tokenOf(actor);
    const mode = automationMode(entry.id);
    const handler = handlers.get(entry.handler);
    if (mode === MODES.off || !handler) {
      await postCard({ actor, token, item, entry, body: item?.system.description.value ?? "" });
      return true;
    }
    await ensureCompanion(actor);
    const reason = checkRequirements(actor, entry, { virtual });
    if (reason) {
      ui.notifications.warn(reason);
      return false;
    }
    const { value, max } = getCharge(actor);
    const dc = (actor.classDCs?.inventor ?? actor.classDC)?.dc.value ?? null;
    const held = virtual ? Math.min(virtual.held, max) : value;
    ctx = { actor, entry, item, token, mode, event, virtual, trigger, dc, held, max, level: actor.level };
    Object.assign(ctx, { spent: 0, cost: 0, redundancies: false, bonusHeld: held, area: null, fields: {} });
    Object.assign(ctx, { performer: actor, performerToken: token });
    Object.assign(ctx, transaction(ctx));
    return await carryOut(ctx, handler);
  } catch (error) {
    console.error(`${MODULE_ID} | ${entryId}`, error);
    ui.notifications.error(t("Use.Failed", { name: entry.name }));
    await ctx?.rollback();
    return false;
  } finally {
    running.delete(key);
    if (ctx) release(ctx);
  }
}
