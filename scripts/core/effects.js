/**
 * Factories of PF2e effect sources. Pure: they only build plain objects.
 *
 * Every source carries `flags[MODULE_ID].effect`, its kind. Kinds whose end depends on the turn order also carry
 * `until`, and core/lifecycle.js sets the exact duration when the item is created:
 *   "turn"          the end of the turn in which it is created, whoever acts
 *   "next-turn-end" the end of the bearer's next turn
 */
import { MODULE_ID } from "../constants.js";
import { electrifyFormula } from "./rules.js";

const CONDITIONS = "Compendium.pf2e.conditionitems.Item";
/** Compendium ids of the conditions that our actions cause. */
const CONDITION_IDS = {
  "off-guard": "AJh5ex99aV6VTggg",
  slowed: "xYTAsEpcJE1Ccni3",
  immobilized: "eIcWbB5o3pP6OIMe",
  quickened: "nlCjDvLMf2EkV2dl",
};
/** Charges already spent on a Strike whose damage is still to be rolled. See docs/ARCHITECTURE.md. */
const HELD_PATH = "flags.system.clankery.held";

const slugify = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const rounds = (value, expiry = "turn-start") => ({ value, unit: "rounds", expiry });
const minutes = (value) => ({ value, unit: "minutes", expiry: "turn-start" });
const unlimited = { value: -1, unit: "unlimited", expiry: null };
const thisTurn = { duration: rounds(0, "turn-end"), until: "turn" };
const nextTurnEnd = { duration: rounds(1, "turn-end"), until: "next-turn-end" };

function effect({ kind, name, img, text = kind, slug = `effect-${slugify(name)}`, duration, until, rules = [], badge = null, originUuid, flags }) {
  return {
    type: "effect",
    name,
    img,
    system: {
      slug,
      description: { value: `<p>@Localize[CLANKERY.Effect.${text}]</p>` },
      rules,
      duration: { sustained: false, ...duration },
      tokenIcon: { show: true },
      badge,
      ...(originUuid ? { context: { origin: { actor: originUuid }, target: null, roll: null } } : {}),
    },
    flags: { [MODULE_ID]: { effect: kind, ...(until ? { until } : {}), ...flags } },
  };
}

/** Official armor and weapon modifications test this option. */
const inOverdrive = () => ({ key: "RollOption", option: "self:effect:overdrive-success" });
const strikeBonus = (slug, value) => ({ key: "FlatModifier", selector: "strike-damage", slug, value });
const grantCondition = (slug, value) => ({
  key: "GrantItem",
  uuid: `${CONDITIONS}.${CONDITION_IDS[slug]}`,
  inMemoryOnly: true,
  ...(value ? { alterations: [{ mode: "override", property: "badge-value", value }] } : {}),
});

/* Overdrive ------------------------------------------------------------------------------------------------------- */

const OVERDRIVE_IMG = "systems/pf2e/icons/features/feats/overdrive-critical-success.webp";

/** Shows that the inventor is in Overdrive. The counter mirrors the Charge; the damage comes from the class feature. */
export function overdriveEffect({ value, max }) {
  return effect({
    kind: "overdrive",
    name: "Overdrive",
    img: OVERDRIVE_IMG,
    duration: unlimited,
    badge: { type: "counter", value, min: 1, max },
    rules: [inOverdrive()],
  });
}

/** Shares the inventor's Strike bonus with the construct companion. */
export function companionOverdriveEffect({ value }) {
  return effect({
    kind: "companion-overdrive",
    name: "Overdrive",
    img: OVERDRIVE_IMG,
    duration: unlimited,
    badge: { type: "value", value },
    rules: [inOverdrive(), strikeBonus("overdrive", value)],
  });
}

/**
 * Overdrive Ally: a fixed bonus until the end of the ally's next turn, or `shared` until the encounter ends.
 * `loan` is the id of an entry in openLoans() of the inventor. Both end together.
 */
export function allyOverdriveEffect({ value, shared = false, originUuid, loan }) {
  return effect({
    kind: "ally-overdrive",
    name: shared ? "Shared Overdrive" : "Overdrive Ally",
    text: shared ? "shared-overdrive" : "ally-overdrive",
    img: shared ? "icons/commodities/tech/cog-large-steel-white.webp" : "icons/commodities/tech/cog-brass.webp",
    ...(shared ? { duration: unlimited } : nextTurnEnd),
    badge: { type: "value", value },
    rules: [strikeBonus("overdrive-ally", value)],
    flags: { originUuid, shared, loan },
  });
}

/* Strikes --------------------------------------------------------------------------------------------------------- */

/**
 * Keeps the bonus of the Charges already paid, and Overdrive itself if they were the last ones. `bonus` is more damage for
 * the attack that fits `predicate`, by the table ruling that Strikes of unstable actions get the unstable bonus.
 */
function strikeEffect({ name, img, cost, bonus = 0, predicate = [], rules = [] }) {
  return effect({
    kind: "strike",
    name,
    img,
    ...thisTurn,
    rules: [
      { key: "ActiveEffectLike", mode: "add", path: HELD_PATH, value: cost },
      inOverdrive(),
      ...(bonus ? [{ ...strikeBonus("unstable-strike", bonus), predicate }] : []),
      ...rules,
    ],
    flags: { cost },
  });
}

/** Megaton Strike: one more weapon damage die per Charge. `predicate` limits it to the chosen Strike. */
export function megatonEffect({ spent, cost, bonus, predicate = [] }) {
  return strikeEffect({
    name: "Megaton Strike",
    img: "icons/skills/melee/strike-hammer-destructive-orange.webp",
    cost,
    bonus,
    predicate,
    rules: [{ key: "DamageDice", selector: "strike-damage", slug: "megaton-strike", diceNumber: spent, predicate }],
  });
}

/** Wukong Extension: the total reach in feet of one melee weapon. */
export function reachEffect({ feet, itemId, cost, bonus, predicate }) {
  const adjust = (mode, value) => ({
    key: "AdjustStrike",
    mode,
    property: "weapon-traits",
    value,
    definition: [`item:id:${itemId}`, "item:melee"],
  });
  return strikeEffect({
    name: "Wukong Extension",
    img: "icons/weapons/polearms/spear-ornate-gold.webp",
    cost,
    bonus,
    predicate,
    // The system reads a plain "reach" trait before "reach-N".
    rules: [adjust("remove", "reach"), adjust("add", `reach-${feet}`)],
  });
}

/** Only what every Unstable Strike has: the bonus of the Charges already spent, and the unstable bonus. */
export function strikePrimerEffect({ cost, bonus, predicate }) {
  return strikeEffect({ name: "Unstable Strike", img: "icons/skills/melee/unarmed-punch-fist-yellow-red.webp", cost, bonus, predicate });
}

/* Consequences for targets ---------------------------------------------------------------------------------------- */

/** Status penalty to all Speeds. `rounds` are counted from the turn of `originUuid`. */
export function speedPenaltyEffect({ feet, rounds: length = 1, name, originUuid }) {
  return effect({
    kind: "speed-penalty",
    name,
    img: "systems/pf2e/icons/conditions/encumbered.webp",
    duration: rounds(length),
    rules: [{ key: "FlatModifier", selector: "all-speeds", type: "status", value: -feet }],
    originUuid,
  });
}

/**
 * A condition with a duration. `until: "target-turn-end"` lasts until the end of the target's next turn, otherwise it
 * lasts `rounds` counted from the turn of `originUuid`.
 */
export function conditionEffect({ slug, value = null, rounds: length = 1, until = null, name, originUuid }) {
  const targetTurn = until === "target-turn-end";
  return effect({
    kind: "condition",
    name,
    slug: `effect-${slugify(name)}-${slug}`,
    img: `systems/pf2e/icons/conditions/${slug}.webp`,
    ...(targetTurn ? nextTurnEnd : { duration: rounds(length), originUuid }),
    rules: [grantCondition(slug, value)],
  });
}

/* Effects on the inventor ----------------------------------------------------------------------------------------- */

/** @param {{kind: "clockwork-celerity"|"siege-celerity"}} data */
export function quickenedEffect({ kind }) {
  return effect({
    kind: "quickened",
    name: kind === "siege-celerity" ? "Siege Celerity" : "Clockwork Celerity",
    text: kind,
    img: "systems/pf2e/icons/conditions/quickened.webp",
    ...thisTurn,
    rules: [grantCondition("quickened")],
  });
}

/** Electrify Armor for 1 minute. `flags.formula` is the damage of one trigger. */
export function electrifyEffect({ spent, dice, bonus }) {
  return effect({
    kind: "electrify-armor",
    name: "Electrify Armor",
    img: "icons/magic/lightning/bolt-strike-sparks-blue.webp",
    duration: minutes(1),
    badge: { type: "value", value: spent },
    flags: { formula: electrifyFormula({ spent, dice, bonus }) },
  });
}

export function geobukseonEffect({ spent }) {
  return effect({
    kind: "geobukseon-retaliation",
    name: "Geobukseon Retaliation",
    img: "icons/equipment/shoulder/pauldron-spiked-bone.webp",
    ...nextTurnEnd,
    rules: [
      { key: "FlatModifier", selector: "ac", type: "circumstance", value: 4 },
      { key: "Resistance", type: "physical", value: spent },
    ],
  });
}

/** Marks a creature that cannot benefit from Searing Restoration again for 10 minutes. */
export function searingImmunityEffect() {
  return effect({
    kind: "searing-immunity",
    name: "Searing Restoration",
    slug: "effect-searing-restoration-immunity",
    img: "icons/magic/time/hourglass-tilted-gray.webp",
    duration: minutes(10),
  });
}

/** Assistive Gadgets: ready to Aid an ally until the start of the inventor's next turn. */
export function aidPreparedEffect({ allyName, allyUuid, crit }) {
  return effect({
    kind: "aid-prepared",
    name: `Assistive Gadgets: ${allyName}`,
    slug: "effect-assistive-gadgets",
    img: "icons/commodities/tech/cog-brass.webp",
    duration: rounds(1),
    flags: { allyUuid, crit },
  });
}
