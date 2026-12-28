/** What an inventor has, and what an action needs before it can be used. */
import { MODULE_ID, t } from "../constants.js";
import { entries, getEntry } from "../core/catalog.js";
import { spendOptions } from "../core/rules.js";
import { setting } from "../core/settings.js";
import { getCharge, getRound, hasFeat } from "../core/state.js";

export { hasFeat };

const INNOVATIONS = {
  "armor-innovation": "armor",
  "weapon-innovation": "weapon",
  "construct-innovation": "construct",
  "light-mortar-innovation": "mortar",
};

/** @returns {Set<"armor"|"weapon"|"construct"|"mortar">} */
export function getInnovation(actor) {
  return new Set(Object.keys(INNOVATIONS).filter((slug) => hasFeat(actor, slug)).map((slug) => INNOVATIONS[slug]));
}

/** The weapon or armor that is the innovation. PF2e stores its id when the innovation is granted. */
export function getInnovationItem(actor, kind) {
  const item = actor.items.get(actor.flags.pf2e?.innovationId);
  return item?.isOfType(kind) ? item : null;
}

export const hasBreakthrough = (actor) => hasFeat(actor, "breakthrough-innovation");
export const hasRevolutionary = (actor) => hasFeat(actor, "revolutionary-innovation");

const isConstructMinion = (actor) => ["construct", "minion"].every((trait) => actor.system.traits?.value.includes(trait));

/** The construct minions of a player who also owns the inventor. Empty without a construct innovation. */
export function companionCandidates(actor) {
  if (!getInnovation(actor).has("construct")) return [];
  const players = game.users.filter((user) => !user.isGM && actor.testUserPermission(user, "OWNER"));
  return game.actors.filter((other) => isConstructMinion(other) && players.some((user) => other.testUserPermission(user, "OWNER")));
}

/**
 * The construct companion. PF2e does not link it to the inventor, so it is the actor in `flags[MODULE_ID].companion`,
 * else the only candidate. flow/companion.js asks when there are several.
 */
export function getCompanion(actor) {
  if (!getInnovation(actor).has("construct")) return null;
  const linked = fromUuidSync(actor.getFlag(MODULE_ID, "companion") ?? "");
  if (linked) return linked;
  const candidates = companionCandidates(actor);
  return candidates.length === 1 ? candidates[0] : null;
}

/** Deep Freeze is unstable only by a table ruling, because its text does not print the trait. */
export const isUnstable = (entry) => entry.unstable && (entry.id !== "deep-freeze" || setting("deepFreezeUnstable"));

/** The catalog entry of an item: by our flag, else by slug. */
const entryOf = (item) => getEntry(item.flags[MODULE_ID]?.action) ?? getEntry(item.slug);

/** The actor's own item for an entry, or null. */
export function getItem(actor, entry) {
  const items = [...actor.itemTypes.feat, ...actor.itemTypes.action].filter((item) => entryOf(item) === entry);
  return items.find((item) => item.flags[MODULE_ID]?.action) ?? items[0] ?? null;
}

/** Catalog entries that the actor has, in catalog order. */
export function ownedEntries(actor) {
  const owned = new Set([...actor.itemTypes.feat, ...actor.itemTypes.action].map(entryOf));
  return entries().filter((entry) => owned.has(entry));
}

function companionReason(actor) {
  const companion = getCompanion(actor);
  if (!companion) return t("Requirements.NoCompanion");
  const [mine] = actor.getActiveTokens();
  const [theirs] = companion.getActiveTokens();
  return mine && theirs && mine.distanceTo(theirs) > 5 ? t("Requirements.CompanionAdjacent", { name: companion.name }) : null;
}

/** Expanded Kinetics grants the Overdrive action of another innovation as an item. */
function hasInnovationFor(actor, entry) {
  const known = getInnovation(actor);
  const expanded = entry.overdrive && hasFeat(actor, "expanded-kinetics") && !!getItem(actor, entry);
  return expanded || entry.innovation.some((kind) => known.has(kind));
}

/** Checks of the `needs` keys. Being underwater cannot be read from the scene, so the card reminds the table instead. */
const NEEDS = {
  "full-charge": (_actor, { held, max }) => (held < max ? t("Requirements.FullCharge", { held, max }) : null),
  "grabbed-foe": () =>
    [...game.user.targets].some((token) => token.actor?.hasCondition("grabbed", "restrained")) ? null : t("Requirements.GrabbedFoe"),
  "companion-adjacent": companionReason,
  "overdrive-left": (actor) => (getRound(actor).remaining > 0 ? null : t("Console.NoCheckLeft")),
  "offensive-boost": (actor) => (hasFeat(actor, "offensive-boost") ? null : t("Requirements.OffensiveBoost")),
  "wearing-innovation": (actor) =>
    getInnovationItem(actor, "armor")?.isEquipped === false ? t("Requirements.WearInnovation") : null,
};

/**
 * @param {Actor} actor
 * @param {object} entry catalog entry
 * @param {{virtual?: {held: number}|null}} [options]
 * @returns {string|null} a localized reason why the action cannot be used, or null
 */
export function checkRequirements(actor, entry, { virtual = null } = {}) {
  const charge = getCharge(actor);
  if (!charge) return t("Requirements.NoResource", { name: actor.name });
  if (virtual && !isUnstable(entry)) return t("Requirements.OnlyUnstable", { name: entry.name });
  const { max } = charge;
  const held = virtual?.held ?? charge.value;

  if (entry.innovation && !hasInnovationFor(actor, entry)) {
    const list = entry.innovation.map((kind) => t(`Innovation.${kind}`)).join(" / ");
    return t("Requirements.Innovation", { name: entry.name, list });
  }
  for (const need of entry.needs) {
    const reason = NEEDS[need]?.(actor, { held, max });
    if (reason) return reason;
  }
  // Mines can also come from the daily supply, which flow/mines.js counts.
  if (entry.spend?.kind !== "mines" && !spendOptions(entry.spend, { held, max }).length) {
    const min = entry.spend.min ?? entry.spend.amount;
    return t("Requirements.Charge", { name: entry.name, min, held });
  }
  return null;
}
