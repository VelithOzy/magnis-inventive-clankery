/**
 * Changes an official inventor to the Charge version, and back.
 *
 * Items are changed in place and keep their id. PF2e deletes a class together with its features when it is replaced by
 * another one, and that would lose the innovation and its modifications.
 */
import { MODULE_ID, t } from "../constants.js";
import { entries } from "../core/catalog.js";
import { entryUuid, officialUuid, packUuid } from "../core/ids.js";
import { setting } from "../core/settings.js";
import { createQueue, isInventor } from "../core/state.js";
import { html } from "../ui/html.js";
import { endSharedOverdrive } from "./companion.js";
import { getCompanion } from "./requirements.js";

const OFFICIAL_CLASS = "Compendium.pf2e.classes.Item.30qVs46dVNflgQNx";
/** The official Overdrive feature grants this action. Ours has none, because Overdrive is no longer an action. */
const OFFICIAL_OVERDRIVE = "Compendium.pf2e.actionspf2e.Item.3D9kGfwg4LUZBR9A";
const OFFICIAL_EFFECTS = [
  "Compendium.pf2e.feat-effects.Item.1XlJ9xLzL19GHoOL", // Effect: Overdrive
  "Compendium.pf2e.feat-effects.Item.olpkQDGDzmYZCvQH", // Unstable Check Failure
];
const OVERDRIVE_FEATURE = packUuid("features", "overdrive");

const PAIRS = [
  [OFFICIAL_CLASS, packUuid("features", "inventor")],
  ...entries().filter((entry) => entry.official).map((entry) => [officialUuid(entry), entryUuid(entry)]),
];
const TO_OURS = new Map(PAIRS);
const TO_OFFICIAL = new Map(PAIRS.map(([official, ours]) => [ours, official]));

const REPLACE = { diff: false, recursive: false };
/** Time for the class to bring all of its features before we look at them. */
const SETTLE_MS = 250;

const inOrder = createQueue();

/* What changes ---------------------------------------------------------------------------------------------------- */

const swappable = (actor, map) => actor.items.filter((item) => map.has(item.sourceId));
const leftOfOverdrive = (actor) => actor.items.filter((item) => [OFFICIAL_OVERDRIVE, ...OFFICIAL_EFFECTS].includes(item.sourceId));
/** True for an action from a feat that has no official version, such as Expanded Kinetics: both stay. */
const grantStays = (actor, item) => {
  const source = actor.items.get(item.flags.pf2e?.grantedBy?.id);
  return !!source && !TO_OFFICIAL.has(source.sourceId);
};
/** Our actions and effects without an official version. They come from our features, so they go with them. */
const onlyOurs = (actor) =>
  actor.items.filter((item) =>
    item.flags[MODULE_ID] && ["action", "effect"].includes(item.type) && !TO_OFFICIAL.has(item.sourceId) && !grantStays(actor, item));

const editable = (actor) => !!actor?.isOwner && !actor.pack && actor.isOfType("character");

/** True if the actor owns one of our items that has an official version to go back to. */
export const isRetooled = (actor) => !!actor?.items.some((item) => TO_OFFICIAL.has(item.sourceId));

/** True if the user may change this character, who is an inventor with something official left to change. */
export function canRetool(actor) {
  if (!editable(actor)) return false;
  const items = swappable(actor, TO_OURS);
  const inventor = items.some((item) => [OFFICIAL_CLASS, TO_OFFICIAL.get(OVERDRIVE_FEATURE)].includes(item.sourceId));
  return inventor || (isInventor(actor) && items.length + leftOfOverdrive(actor).length > 0);
}

/* Changing items -------------------------------------------------------------------------------------------------- */

const savedItems = (actor) => actor.getFlag(MODULE_ID, "retool")?.items ?? [];

async function load(uuid) {
  const item = await fromUuid(uuid);
  if (!item) throw new Error(`Item not found: ${uuid}`);
  return item.toObject();
}

/** Update that turns `item` into `source` and keeps its place on the sheet, its grants and the player's choices. */
function replacement(item, source, uuid) {
  const current = item.toObject();
  const { name, img, system, flags } = foundry.utils.deepClone(source);
  if ("location" in current.system) system.location = current.system.location;
  if (current.system.level?.taken) system.level.taken = current.system.level.taken;
  if (current.system.keyAbility) system.keyAbility.selected = current.system.keyAbility.selected;
  const { [MODULE_ID]: _replaced, ...kept } = current.flags;
  const ours = flags?.[MODULE_ID];
  return {
    _id: item.id,
    name,
    img,
    system,
    flags: ours ? { ...kept, [MODULE_ID]: ours } : kept,
    _stats: { ...current._stats, compendiumSource: uuid, duplicateSource: null },
  };
}

const pickData = ({ _id, name, img, system, flags, _stats }) => ({ _id, name, img, system, flags, _stats });

/** Changes, removes and adds items. If any step fails, the actor gets back the items it had. */
async function exchange(actor, { updates, remove, create = [] }) {
  const before = new Map(actor.items.map((item) => [item.id, item.toObject()]));
  try {
    await actor.updateEmbeddedDocuments("Item", updates, REPLACE);
    if (remove.length) await actor.deleteEmbeddedDocuments("Item", remove.map((item) => item.id));
    if (create.length) await actor.createEmbeddedDocuments("Item", create, { keepId: true });
    // PF2e adds the actions that our features grant when the actor itself is updated, but does not redraw the sheet.
    await actor.update({});
    actor.render();
  } catch (error) {
    const added = actor.items.filter((item) => !before.has(item.id)).map((item) => item.id);
    if (added.length) await actor.deleteEmbeddedDocuments("Item", added);
    await actor.updateEmbeddedDocuments("Item", updates.map(({ _id }) => pickData(before.get(_id))), REPLACE);
    const lost = [...before.values()].filter((source) => !actor.items.has(source._id));
    if (lost.length) await actor.createEmbeddedDocuments("Item", lost, { keepId: true });
    throw error;
  }
}

async function toOurs(actor) {
  const items = swappable(actor, TO_OURS);
  const remove = leftOfOverdrive(actor);
  const updates = await Promise.all(items.map(async (item) => {
    const uuid = TO_OURS.get(item.sourceId);
    return replacement(item, await load(uuid), uuid);
  }));
  const saved = [...items, ...remove].map((item) => item.toObject());
  const older = savedItems(actor).filter((source) => !saved.some(({ _id }) => _id === source._id));
  await actor.setFlag(MODULE_ID, "retool", { items: [...older, ...saved] });
  await exchange(actor, { updates, remove });
}

async function toOfficial(actor) {
  const backup = savedItems(actor);
  const items = swappable(actor, TO_OFFICIAL);
  const updates = await Promise.all(items.map(async (item) => {
    const uuid = TO_OFFICIAL.get(item.sourceId);
    return replacement(item, backup.find((source) => source._id === item.id) ?? (await load(uuid)), uuid);
  }));

  const create = [];
  const feature = items.find((item) => item.sourceId === OVERDRIVE_FEATURE);
  if (feature) {
    // The action, its source and the links, as PF2e makes them when a feature grants an item.
    const action = { ...(await load(OFFICIAL_OVERDRIVE)), _id: foundry.utils.randomID() };
    action._stats = { ...action._stats, compendiumSource: OFFICIAL_OVERDRIVE };
    action.flags = { ...action.flags, pf2e: { grantedBy: { id: feature.id, onDelete: "cascade" } } };
    const { flags } = updates.find((update) => update._id === feature.id);
    const grants = { ...flags.pf2e?.itemGrants, overdrive: { id: action._id, onDelete: "detach" } };
    flags.pf2e = { ...flags.pf2e, itemGrants: grants };
    create.push(action);
  }
  await exchange(actor, { updates, remove: onlyOurs(actor), create });
  await actor.unsetFlag(MODULE_ID, "retool");
  // Without Charge nothing updates the Overdrive of the companion and of allies any more.
  await endSharedOverdrive(getCompanion(actor));
  await actor.setFlag(MODULE_ID, "loans", null);
}

/* Commands -------------------------------------------------------------------------------------------------------- */

const list = (items) => html`<ul>${items.map((item) => html`<li>${item.name}</li>`)}</ul>`;

async function confirmed({ title, label, content }) {
  const answer = await foundry.applications.api.DialogV2.wait({
    classes: ["clankery", "clankery-dialog"],
    window: { title },
    position: { width: 420 },
    content: String(content),
    rejectClose: false,
    buttons: [
      { action: "confirm", label, default: true, callback: () => true },
      { action: "cancel", label: t("Retool.Cancel"), callback: () => false },
    ],
  });
  return answer === true;
}

/** Runs a change after the ones that are still going on. @returns {Promise<boolean>} */
async function run(actor, change) {
  try {
    await inOrder(actor, () => change(actor));
    return true;
  } catch (error) {
    console.error(`${MODULE_ID} |`, error);
    ui.notifications.error(t("Retool.Failed", { name: actor.name }));
    return false;
  }
}

/**
 * Changes the official inventor items of a character to the Charge version. A copy of each is kept on the actor.
 * @param {object} [options]
 * @param {boolean} [options.confirm] ask first, with the list of what changes
 * @param {boolean} [options.notify] say when it is done
 * @returns {Promise<boolean>} true if the items were changed
 */
export async function retool(actor, { confirm = true, notify = true } = {}) {
  if (!canRetool(actor)) {
    ui.notifications.warn(t("Retool.Nothing", { name: actor.name }));
    return false;
  }
  if (confirm) {
    const removed = leftOfOverdrive(actor);
    const accepted = await confirmed({
      title: t("Retool.Title", { name: actor.name }),
      label: t("Retool.Confirm"),
      content: html`<p>${t("Retool.Changes")}</p>${list(swappable(actor, TO_OURS))}
        ${removed.length > 0 && html`<p>${t("Retool.Removes")}</p>${list(removed)}`}
        <p>${t("Retool.Keeps")}</p>`,
    });
    if (!accepted) return false;
  }
  const done = await run(actor, toOurs);
  if (done && notify) ui.notifications.info(t("Retool.Done", { name: actor.name }));
  return done;
}

/**
 * Gives a character the official inventor items back, from the saved copies or from the PF2e compendiums. Feats that
 * exist only in this module stay, and the notice names them.
 * @returns {Promise<boolean>} true if the items were changed
 */
export async function restore(actor) {
  if (!editable(actor) || !isRetooled(actor)) {
    ui.notifications.warn(t("Retool.NotRetooled", { name: actor.name }));
    return false;
  }
  const accepted = await confirmed({
    title: t("Retool.RestoreTitle", { name: actor.name }),
    label: t("Retool.RestoreConfirm"),
    content: html`<p>${t("Retool.RestoreChanges")}</p>${list(swappable(actor, TO_OFFICIAL))}`,
  });
  if (!accepted || !(await run(actor, toOfficial))) return false;
  const stay = actor.items.filter((item) => item.type === "feat" && item.flags[MODULE_ID]).map((item) => item.name);
  ui.notifications.info(t("Retool.Restored", { name: actor.name }));
  if (stay.length) ui.notifications.warn(t("Retool.Stay", { feats: stay.join(", ") }));
  return true;
}

/* Automatic ------------------------------------------------------------------------------------------------------- */

const waiting = new Set();

/** Offers the change to a new inventor. A character who already uses Charge gets later feats changed without asking. */
function schedule(actor) {
  if (waiting.has(actor.uuid)) return;
  waiting.add(actor.uuid);
  setTimeout(() => {
    waiting.delete(actor.uuid);
    if (canRetool(actor)) retool(actor, { confirm: !isInventor(actor) });
  }, SETTLE_MS);
}

export function register() {
  Hooks.on("createItem", (item, _options, userId) => {
    if (userId !== game.user.id || !item.actor || !TO_OURS.has(item.sourceId) || !setting("autoRetool")) return;
    if (item.type === "class" || isInventor(item.actor)) schedule(item.actor);
  });
  Hooks.on("createActor", (actor, _options, userId) => {
    if (userId === game.user.id && setting("autoRetool")) schedule(actor);
  });
}
