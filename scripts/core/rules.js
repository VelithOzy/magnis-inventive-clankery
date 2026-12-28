/**
 * Pure rules of the Charge system. No Foundry globals: everything here is unit tested in Node.
 * H (`held`) = Charges held when an action is declared. n (`spent`) = Charges expended on it.
 */

/** Maximum Charge: 2, then 3 / 4 / 5 with Expert / Master / Legendary Overdrive (levels 3 / 7 / 15). */
export function maxCharge(level) {
  return 2 + (level >= 3) + (level >= 7) + (level >= 15);
}

/** The same thresholds as a PF2e rule element formula. */
export const MAX_CHARGE_FORMULA =
  "ternary(gte(@actor.level,15),5,ternary(gte(@actor.level,7),4,ternary(gte(@actor.level,3),3,2)))";

const DC_BY_LEVEL = [14, 15, 16, 18, 19, 20, 22, 23, 24, 26, 27, 28, 30, 31, 32, 34, 35, 36, 38, 39, 40, 42, 44, 46, 48, 50];

/** Standard DC for a level. `pwol` = Proficiency Without Level. */
export function standardDC(level, { pwol = false } = {}) {
  const lvl = Math.min(Math.max(Math.trunc(level) || 0, 0), 25);
  return DC_BY_LEVEL[lvl] - (pwol ? lvl : 0);
}

/** Dice per expended Charge for Explode and Searing Restoration. */
export const explodeDice = (level) => 1 + (level >= 5) + (level >= 9) + (level >= 17);
/** Dice per expended Charge for Megavolt. */
export const megavoltDice = (level) => 1 + (level >= 9) + (level >= 17);
/** Bludgeoning d4s of one sea mine: 3 at level 6, +1 at 8 and every 2 levels after. */
export const mineDice = (level) => Math.max(3, Math.floor(level / 2));
/** Dice of a light mortar: 2 at level 1, +1 at 5 and every 4 levels after. */
export const mortarDice = (level) => 2 + Math.floor((level - 1) / 4);
/** Radius of the mortar's burst in feet. */
export const MORTAR_BURST = 10;

/**
 * How many Overdrive actions fit in the current round.
 * One, one more with Legendary Overdrive, one more after a critical success. Endless Capacitors removes the limit.
 */
export function overdriveLimit({ legendary = false, crit = false, endless = false, hardCap = false } = {}) {
  if (endless) return Infinity;
  const limit = 1 + (legendary ? 1 : 0) + (crit ? 1 : 0);
  return hardCap ? Math.min(limit, 2) : limit;
}

/**
 * Result of an Overdrive check.
 * @param {string} outcome
 * @param {{focused?: boolean}} [options] `focused`: the check belongs to the Charge feat, which has its own result list
 * @returns {{gain: number, extraAction: boolean}}
 */
export function overdriveResult(outcome, { focused = false } = {}) {
  if (focused) {
    const gain = { criticalSuccess: 3, success: 2, failure: 1 }[outcome] ?? 0;
    return { gain, extraAction: false };
  }
  return {
    gain: outcome === "success" || outcome === "criticalSuccess" ? 1 : 0,
    extraAction: outcome === "criticalSuccess",
  };
}

/** Charges that really leave the counter. Unstable Redundancies turns any cost into 1. */
export function chargeCost(spent, { redundancies = false } = {}) {
  return redundancies && spent > 1 ? 1 : Math.max(0, spent);
}

export const clampCharge = (value, max) => Math.min(Math.max(Math.trunc(value) || 0, 0), max);

/**
 * Identifies "the inventor's current round": it starts on their turn and runs until their next turn.
 * Off-turn reactions therefore still count against the round that began on their last turn.
 * @param {{combatId: string, round: number, turn: number|null, index: number}} data `index` = position in the turn order
 */
export function roundKey({ combatId, round, turn, index }) {
  const current = (turn ?? -1) >= index ? round : round - 1;
  return `${combatId}:${current}`;
}

/** Bonus damage for Strikes and Launches: the Charges held. */
export const strikeBonus = (held) => Math.max(0, held);
/** Bonus for the rolls of Unstable actions: twice the Charges held, once per roll. */
export const unstableBonus = (held) => 2 * Math.max(0, held);

/** Electrify Armor die by expended Charges: d4, d6, d8, d10, d12. */
export const electrifyDie = (spent) => ["d4", "d6", "d8", "d10", "d12"][Math.min(Math.max(spent, 1), 5) - 1];

/** Circumstance bonus to the Overdrive check of a two-action Command. */
export function commandBonus({ actions = 1, tier = "prototype" } = {}) {
  if (actions < 2) return 0;
  return { prototype: 1, advanced: 2, incredible: 3, paragon: 4 }[tier] ?? 1;
}

/** Order-safe outcome comparison helpers. */
const RANK = { criticalFailure: 0, failure: 1, success: 2, criticalSuccess: 3 };
export const outcomeRank = (outcome) => RANK[outcome] ?? -1;
export const isHit = (outcome) => outcomeRank(outcome) >= 2;

function dice(count, faces) {
  return `${count}${faces}`;
}
const withFlat = (dicePart, flat, type) => (flat > 0 ? `(${dicePart} + ${flat})[${type}]` : `${dicePart}[${type}]`);

/**
 * Damage formula of an Unstable action that is not a Strike, in PF2e DamageRoll syntax.
 * Dice scale with the Charges spent, the flat bonus with the Charges held.
 * @returns {string|null}
 */
export function damageFormula(id, { level, spent: n, held, type = null }) {
  const flat = unstableBonus(held);
  switch (id) {
    case "explode":
      return withFlat(dice(n * explodeDice(level), "d6"), flat, type ?? "fire");
    case "megavolt":
      return withFlat(dice(n * megavoltDice(level), "d12"), flat, "electricity");
    case "guardian-lion-roar":
      return withFlat(dice(n * (n >= 3 ? 2 : 1), "d8"), flat, "sonic");
    case "deep-freeze":
      return withFlat(dice(2 * n, "d8"), flat, "cold");
    case "celestial-cacophony":
      return `${withFlat(dice(2 * n, "d6"), flat, "fire")},${2 * n}d6[sonic]`;
    case "geobukseon-retaliation":
      return `${withFlat(dice(n, "d4"), flat, "piercing")},${n}[persistent,fire]`;
    default:
      return null;
  }
}

/** Healing of Searing Restoration. */
export const searingFormula = ({ level, spent, bonus = 0 }) => withFlat(dice(spent * explodeDice(level), "d10"), bonus, "healing");
/** Damage of one sea mine. */
export const mineFormula = ({ level, bonus = 0 }) => `${withFlat(dice(mineDice(level), "d4"), bonus, "bludgeoning")},1d4[piercing]`;
/** Damage of one shock of Electrify Armor. */
export const electrifyFormula = ({ spent, dice: count = 1, bonus = 0 }) => withFlat(dice(count, electrifyDie(spent)), bonus, "electricity");

/** Damage of a light mortar Launch. `boost` is the damage type of Offensive Boost, which adds its own die. */
export function launchFormula({ level, held, boost = null }) {
  const base = withFlat(dice(mortarDice(level), "d6"), strikeBonus(held), "bludgeoning");
  return boost ? `${base},1d6[${boost}]` : base;
}

/** Hit Points that Haphazard Repair gives back, by rank in Crafting. A critical failure rolls REPAIR_DAMAGE instead. */
export const repairAmount = (outcome, rank) => ({ criticalSuccess: 10 + 10 * rank, success: 5 + 5 * rank })[outcome] ?? 0;
export const REPAIR_DAMAGE = Object.freeze({ formula: "2d6", max: 12 });
/** Damage that Negate Damage takes away. */
export const negatedDamage = (spent) => 10 * spent;

/** Explosive Leap distance in feet. */
export const leapDistance = (spent) => 15 * spent;
/** Duo Dragon Kick: feet added to the length and to the height of both leaps. */
export const duoLeap = (spent) => ({ far: 10 * spent, high: 5 * spent });
/** Recoiling Relocation distance in feet: half of the mortar's Speed of 20 for each Charge. */
export const relocationDistance = (spent) => 10 * spent;
/** Wukong Extension reach in feet: 20, +10 per Charge beyond two. */
export const wukongReach = (spent) => 20 + 10 * Math.max(0, spent - 2);
/** Silk Bracelet status penalty to Speeds in feet (positive number). */
export const silkPenalty = (spent) => 10 + 5 * Math.max(0, spent - 2);

/**
 * Selectable areas for an action.
 * @param {{level?: number, spent: number, breakthrough?: boolean, revolutionary?: boolean}} data
 * @returns {{type: "emanation"|"line"|"cone", distance: number}[]}
 */
export function areasFor(id, { spent: n, breakthrough = false, revolutionary = false }) {
  const tiers = 1 + (breakthrough || revolutionary ? 1 : 0) + (revolutionary ? 1 : 0);
  switch (id) {
    case "explode":
      return [5, 10, 15].slice(0, tiers).map((distance) => ({ type: "emanation", distance }));
    case "megavolt":
      return [60, 90, 120].slice(0, tiers).map((distance) => ({ type: "line", distance }));
    case "guardian-lion-roar":
      return [{ type: "line", distance: 10 * n }];
    case "deep-freeze":
      return [{ type: "cone", distance: 15 * n }];
    case "celestial-cacophony":
      return [{ type: "cone", distance: 10 * n }];
    case "geobukseon-retaliation":
    case "sea-mine":
      return [{ type: "emanation", distance: 5 }];
    default:
      return [];
  }
}

/**
 * What a save outcome does, as plain operations for core/ops.js.
 * Damage itself is not listed: it is rolled once and applied by the system's damage buttons.
 * @param {string} id
 * @param {string} outcome
 * @param {{spent: number, bonus?: number}} data `bonus`: flat damage added to persistent damage, by a table ruling
 * @returns {object[]}
 */
export function consequences(id, outcome, { spent: n, bonus = 0 }) {
  const rank = outcomeRank(outcome);
  if (rank < 0) return [];
  const burning = bonus > 0 ? `${n}d4 + ${bonus}` : `${n}d4`;
  switch (id) {
    case "oil-fire": {
      const ops = rank >= 2 ? [{ op: "end-grab" }] : [];
      const amount = [4 * n, 2 * n, n, 0][rank];
      if (amount) ops.push({ op: "persistent", formula: String(amount + bonus), damageType: "fire" });
      return ops;
    }
    case "silk-bracelet": {
      if (rank === 3) return [];
      const ops = [{ op: "speed-penalty", feet: silkPenalty(n), rounds: 1 }];
      if (rank <= 1) ops.push({ op: "persistent", formula: burning, damageType: "poison" });
      if (rank === 0) ops.push({ op: "condition", slug: "immobilized", until: "target-turn-end" });
      return ops;
    }
    case "guardian-lion-roar":
      return rank <= (n >= 3 ? 2 : 1) ? [{ op: "condition", slug: "off-guard", rounds: 1 }] : [];
    case "deep-freeze": {
      if (rank === 3) return [];
      const ops = [{ op: "speed-penalty", feet: [15, 10, 5][rank], rounds: 1 }];
      if (rank === 0) ops.push({ op: "condition", slug: "slowed", value: 1, rounds: 1 });
      return ops;
    }
    case "gigaton-strike": {
      const feet = [10 * n, 5 * n, 5, 0][rank];
      return feet ? [{ op: "push", feet }] : [];
    }
    case "celestial-cacophony-ground":
      return rank <= 1 ? [{ op: "persistent", formula: burning, damageType: "fire" }] : [];
    default:
      return [];
  }
}

/**
 * Legal amounts of Charge for an action, or an empty list if it cannot be used.
 * @param {object|null} spend the `spend` field of a catalog entry
 * @param {{held: number, max: number, freeMines?: number}} state
 * @returns {number[]}
 */
export function spendOptions(spend, { held, max, freeMines = 0 }) {
  if (!spend) return [0];
  const full = held >= max && max > 0;
  const upTo = (from, to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
  switch (spend.kind) {
    case "range":
      if (spend.full && !full) return [];
      return upTo(spend.min ?? 1, held);
    case "fixed":
      return held >= spend.amount ? [spend.amount] : [];
    case "full-up-to":
      return full ? [Math.min(held, spend.amount)] : [];
    case "none-or-all":
      return full ? [0, held] : [0];
    case "mines":
      return [...(freeMines > 0 ? [0] : []), ...upTo(1, held)];
    case "choices":
      return spend.amounts.filter((n) => n <= held);
    default:
      return [];
  }
}

/** True when a melee hit should trigger Electrify Armor: unarmed, or a weapon without reach. */
export function electrifyTriggers(options = []) {
  const set = new Set(options);
  if (!set.has("item:melee") && !set.has("melee")) return false;
  if (set.has("item:category:unarmed") || set.has("item:trait:unarmed") || set.has("unarmed")) return true;
  return ![...set].some((o) => /^item:trait:reach(-\d+)?$/.test(o) || /^reach(-\d+)?$/.test(o));
}
