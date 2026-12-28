import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { OUTCOMES } from "../scripts/constants.js";
import {
  areasFor, chargeCost, commandBonus, consequences, damageFormula, duoLeap, electrifyDie, electrifyFormula, electrifyTriggers, explodeDice, launchFormula,
  leapDistance, maxCharge, megavoltDice, mineDice, mineFormula, MORTAR_BURST, mortarDice, negatedDamage, overdriveLimit, overdriveResult,
  relocationDistance, REPAIR_DAMAGE, repairAmount, roundKey, searingFormula, silkPenalty, spendOptions, standardDC, wukongReach,
} from "../scripts/core/rules.js";

/** level, maximum Charge, DC, dice per Charge and damage when everything is spent */
const LEVELS = [
  [1, 2, 15, 1, "(2d6 + 4)[fire]"],
  [3, 3, 18, 1, "(3d6 + 6)[fire]"],
  [5, 3, 20, 2, "(6d6 + 6)[fire]"],
  [6, 3, 22, 2, "(6d6 + 6)[fire]", 1, "(3d12 + 6)[electricity]"],
  [7, 4, 23, 2, "(8d6 + 8)[fire]", 1, "(4d12 + 8)[electricity]"],
  [9, 4, 26, 3, "(12d6 + 8)[fire]", 2, "(8d12 + 8)[electricity]"],
  [12, 4, 30, 3, "(12d6 + 8)[fire]", 2, "(8d12 + 8)[electricity]"],
  [15, 5, 34, 3, "(15d6 + 10)[fire]", 2, "(10d12 + 10)[electricity]"],
  [17, 5, 36, 4, "(20d6 + 10)[fire]", 3, "(15d12 + 10)[electricity]"],
  [20, 5, 40, 4, "(20d6 + 10)[fire]", 3, "(15d12 + 10)[electricity]"],
];

for (const [level, max, dc, dice, explode, voltDice, megavolt] of LEVELS) {
  test(`level ${level}`, () => {
    assert.equal(maxCharge(level), max);
    assert.equal(standardDC(level), dc);
    assert.equal(standardDC(level, { pwol: true }), dc - level);
    assert.equal(explodeDice(level), dice);
    assert.equal(damageFormula("explode", { level, spent: max, held: max }), explode);
    if (!megavolt) return;
    assert.equal(megavoltDice(level), voltDice);
    assert.equal(damageFormula("megavolt", { level, spent: max, held: max }), megavolt);
  });
}

test("spending part of the Charge keeps the bonus of all of it", () => {
  assert.equal(damageFormula("explode", { level: 15, spent: 1, held: 5 }), "(3d6 + 10)[fire]");
  assert.equal(damageFormula("megavolt", { level: 9, spent: 2, held: 4 }), "(4d12 + 8)[electricity]");
});

test("other damage formulas", () => {
  assert.equal(damageFormula("explode", { level: 1, spent: 1, held: 1, type: "cold" }), "(1d6 + 2)[cold]");
  assert.equal(damageFormula("explode", { level: 1, spent: 1, held: 0 }), "1d6[fire]");
  assert.equal(damageFormula("guardian-lion-roar", { level: 8, spent: 2, held: 4 }), "(2d8 + 8)[sonic]");
  assert.equal(damageFormula("guardian-lion-roar", { level: 8, spent: 3, held: 4 }), "(6d8 + 8)[sonic]");
  assert.equal(damageFormula("deep-freeze", { level: 12, spent: 4, held: 4 }), "(8d8 + 8)[cold]");
  assert.equal(damageFormula("celestial-cacophony", { level: 12, spent: 3, held: 4 }), "(6d6 + 8)[fire],6d6[sonic]");
  assert.equal(damageFormula("geobukseon-retaliation", { level: 10, spent: 3, held: 4 }), "(3d4 + 8)[piercing],3[persistent,fire]");
  assert.equal(damageFormula("overdrive", { level: 1, spent: 1, held: 1 }), null);
  assert.equal(searingFormula({ level: 5, spent: 3 }), "6d10[healing]");
  assert.equal(searingFormula({ level: 5, spent: 3, bonus: 6 }), "(6d10 + 6)[healing]");
  assert.equal(mineFormula({ level: 10 }), "5d4[bludgeoning],1d4[piercing]");
  assert.equal(mineFormula({ level: 10, bonus: 8 }), "(5d4 + 8)[bludgeoning],1d4[piercing]");
  assert.equal(electrifyFormula({ spent: 3 }), "1d8[electricity]");
  assert.equal(electrifyFormula({ spent: 5, dice: 2, bonus: 10 }), "(2d12 + 10)[electricity]");
});

test("small tables", () => {
  assert.deepEqual([6, 7, 8, 10, 20].map(mineDice), [3, 3, 4, 5, 10]);
  assert.deepEqual([1, 2, 3, 4, 5].map(electrifyDie), ["d4", "d6", "d8", "d10", "d12"]);
  assert.deepEqual([2, 3, 4, 5].map(wukongReach), [20, 30, 40, 50]);
  assert.deepEqual([2, 3, 4, 5].map(silkPenalty), [10, 15, 20, 25]);
  assert.equal(commandBonus({ actions: 1, tier: "paragon" }), 0);
  assert.deepEqual(["prototype", "advanced", "incredible", "paragon"].map((tier) => commandBonus({ actions: 2, tier })), [1, 2, 3, 4]);
});

test("light mortar", () => {
  assert.deepEqual([1, 4, 5, 9, 13, 17, 20].map(mortarDice), [2, 2, 3, 4, 5, 6, 6]);
  assert.equal(MORTAR_BURST, 10);
  assert.equal(launchFormula({ level: 9, held: 3 }), "(4d6 + 3)[bludgeoning]");
  assert.equal(launchFormula({ level: 1, held: 0, boost: "fire" }), "2d6[bludgeoning],1d6[fire]");
  assert.deepEqual([1, 5].map(relocationDistance), [10, 50]);
});

test("distances and amounts by Charge spent", () => {
  assert.deepEqual([1, 5].map(leapDistance), [15, 75]);
  assert.deepEqual(duoLeap(3), { far: 30, high: 15 });
  assert.deepEqual([1, 4].map(negatedDamage), [10, 40]);
});

test("Haphazard Repair works like Repair", () => {
  const byRank = (outcome) => [1, 2, 3, 4].map((rank) => repairAmount(outcome, rank));
  assert.deepEqual(byRank("success"), [10, 15, 20, 25]);
  assert.deepEqual(byRank("criticalSuccess"), [20, 30, 40, 50]);
  assert.deepEqual([...byRank("failure"), ...byRank("criticalFailure")], Array(8).fill(0));
  assert.deepEqual(REPAIR_DAMAGE, { formula: "2d6", max: 12 });
});

describe("Overdrive check", () => {
  test("results of the normal check", () => {
    const gains = OUTCOMES.map((outcome) => overdriveResult(outcome));
    assert.deepEqual(gains.map((r) => r.gain), [0, 0, 1, 1]);
    assert.deepEqual(gains.map((r) => r.extraAction), [false, false, false, true]);
  });

  test("the Charge feat has its own results and never gives another action", () => {
    const gains = OUTCOMES.map((outcome) => overdriveResult(outcome, { focused: true }));
    assert.deepEqual(gains.map((r) => r.gain), [0, 1, 2, 3]);
    assert.ok(gains.every((r) => !r.extraAction));
  });

  test("limit per round", () => {
    assert.equal(overdriveLimit(), 1);
    assert.equal(overdriveLimit({ crit: true }), 2);
    assert.equal(overdriveLimit({ legendary: true }), 2);
    assert.equal(overdriveLimit({ legendary: true, crit: true }), 3);
    assert.equal(overdriveLimit({ legendary: true, crit: true, hardCap: true }), 2);
    assert.equal(overdriveLimit({ endless: true, hardCap: true }), Infinity);
  });

  test("a round lasts from the inventor's turn to their next one", () => {
    const key = (round, turn) => roundKey({ combatId: "c", round, turn, index: 2 });
    assert.equal(key(1, 0), "c:0");
    assert.equal(key(1, 2), "c:1");
    assert.equal(key(1, 3), "c:1");
    assert.equal(key(2, 1), "c:1");
    assert.equal(key(2, 2), "c:2");
  });
});

test("chargeCost", () => {
  assert.equal(chargeCost(0), 0);
  assert.equal(chargeCost(4), 4);
  assert.equal(chargeCost(4, { redundancies: true }), 1);
  assert.equal(chargeCost(1, { redundancies: true }), 1);
  assert.equal(chargeCost(0, { redundancies: true }), 0);
});

describe("spendOptions", () => {
  const options = (spend, held, max = 4, extra = {}) => spendOptions(spend, { held, max, ...extra });

  test("range", () => {
    assert.deepEqual(options({ kind: "range", min: 1 }, 3), [1, 2, 3]);
    assert.deepEqual(options({ kind: "range", min: 2 }, 1), []);
    assert.deepEqual(options({ kind: "range", min: 1, full: true }, 3), []);
    assert.deepEqual(options({ kind: "range", min: 1, full: true }, 4), [1, 2, 3, 4]);
  });
  test("fixed", () => {
    assert.deepEqual(options({ kind: "fixed", amount: 2 }, 3), [2]);
    assert.deepEqual(options({ kind: "fixed", amount: 2 }, 1), []);
  });
  test("full-up-to", () => {
    assert.deepEqual(options({ kind: "full-up-to", amount: 3 }, 2, 2), [2]);
    assert.deepEqual(options({ kind: "full-up-to", amount: 3 }, 5, 5), [3]);
    assert.deepEqual(options({ kind: "full-up-to", amount: 3 }, 4, 5), []);
  });
  test("none-or-all", () => {
    assert.deepEqual(options({ kind: "none-or-all" }, 4), [0, 4]);
    assert.deepEqual(options({ kind: "none-or-all" }, 3), [0]);
  });
  test("mines", () => {
    assert.deepEqual(options({ kind: "mines" }, 2), [1, 2]);
    assert.deepEqual(options({ kind: "mines" }, 0, 4, { freeMines: 2 }), [0]);
    assert.deepEqual(options({ kind: "mines" }, 0), []);
  });
  test("choices", () => assert.deepEqual(options({ kind: "choices", amounts: [0, 2, 4] }, 3), [0, 2]));
  test("nothing to spend", () => assert.deepEqual(options(null, 3), [0]));
});

describe("areasFor", () => {
  const distances = (id, data) => areasFor(id, data).map((area) => area.distance);

  test("the innovation tier adds choices", () => {
    assert.deepEqual(distances("explode", { spent: 1 }), [5]);
    assert.deepEqual(distances("explode", { spent: 1, breakthrough: true }), [5, 10]);
    assert.deepEqual(distances("explode", { spent: 1, breakthrough: true, revolutionary: true }), [5, 10, 15]);
    assert.deepEqual(distances("megavolt", { spent: 1, breakthrough: true, revolutionary: true }), [60, 90, 120]);
  });
  test("the Charge spent sets the size", () => {
    assert.deepEqual(areasFor("guardian-lion-roar", { spent: 3 }), [{ type: "line", distance: 30 }]);
    assert.deepEqual(areasFor("deep-freeze", { spent: 4 }), [{ type: "cone", distance: 60 }]);
    assert.deepEqual(areasFor("celestial-cacophony", { spent: 4 }), [{ type: "cone", distance: 40 }]);
    assert.deepEqual(areasFor("sea-mine", { spent: 0 }), [{ type: "emanation", distance: 5 }]);
  });
  test("no area", () => assert.deepEqual(areasFor("megaton-strike", { spent: 1 }), []));
});

describe("consequences", () => {
  const all = (id, spent) => OUTCOMES.map((outcome) => consequences(id, outcome, { spent }));
  const persistent = (formula, damageType) => ({ op: "persistent", formula, damageType });
  const offGuard = { op: "condition", slug: "off-guard", rounds: 1 };

  test("Oil Fire", () => {
    assert.deepEqual(all("oil-fire", 3), [
      [persistent("12", "fire")],
      [persistent("6", "fire")],
      [{ op: "end-grab" }, persistent("3", "fire")],
      [{ op: "end-grab" }],
    ]);
  });
  test("Oil Fire gets a bonus by table ruling only when it burns", () => {
    const formulas = OUTCOMES.map((outcome) =>
      consequences("oil-fire", outcome, { spent: 2, bonus: 6 }).filter(({ op }) => op === "persistent").map(({ formula }) => formula));
    assert.deepEqual(formulas, [["14"], ["10"], ["8"], []]);
  });

  test("Silk Bracelet", () => {
    const slow = { op: "speed-penalty", feet: 15, rounds: 1 };
    const poison = persistent("3d4", "poison");
    assert.deepEqual(all("silk-bracelet", 3), [
      [slow, poison, { op: "condition", slug: "immobilized", until: "target-turn-end" }],
      [slow, poison],
      [slow],
      [],
    ]);
  });
  test("Guardian Lion Roar reaches a success from 3 Charges", () => {
    assert.deepEqual(all("guardian-lion-roar", 2), [[offGuard], [offGuard], [], []]);
    assert.deepEqual(all("guardian-lion-roar", 3), [[offGuard], [offGuard], [offGuard], []]);
  });
  test("Deep Freeze", () => {
    const slow = (feet) => ({ op: "speed-penalty", feet, rounds: 1 });
    assert.deepEqual(all("deep-freeze", 1), [[slow(15), { op: "condition", slug: "slowed", value: 1, rounds: 1 }], [slow(10)], [slow(5)], []]);
  });
  test("Gigaton Strike", () => {
    assert.deepEqual(all("gigaton-strike", 4).map(([op]) => op?.feet ?? 0), [40, 20, 5, 0]);
  });
  test("ground of Celestial Cacophony is pass or fail", () => {
    const fire = persistent("2d4", "fire");
    assert.deepEqual(all("celestial-cacophony-ground", 2), [[fire], [fire], [], []]);
  });
  test("unknown outcome or action", () => {
    assert.deepEqual(consequences("oil-fire", null, { spent: 1 }), []);
    assert.deepEqual(consequences("explode", "failure", { spent: 1 }), []);
  });
});

test("electrifyTriggers", () => {
  assert.equal(electrifyTriggers(["item:melee", "item:category:unarmed", "item:trait:reach"]), true);
  assert.equal(electrifyTriggers(["item:melee", "item:trait:finesse"]), true);
  assert.equal(electrifyTriggers(["item:melee", "item:trait:reach"]), false);
  assert.equal(electrifyTriggers(["item:melee", "item:trait:reach-20"]), false);
  assert.equal(electrifyTriggers(["item:ranged"]), false);
});
