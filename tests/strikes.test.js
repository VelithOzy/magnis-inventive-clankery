import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, test } from "node:test";
import { MODULE_ID } from "../scripts/constants.js";
import { register as registerLifecycle } from "../scripts/core/lifecycle.js";
import { getCharge, undo } from "../scripts/core/state.js";
import { installFoundry, makeActor, makeCombat, makeToken, postCheck, settle, stubModules } from "./helpers/foundry.js";

/** What the windows would do. Each test sets the answers. */
const dialog = {};
const cardActions = {};
let world, cards, asked, choices, log, answers;
stubModules({
  "scripts/ui/card.js": {
    postCard: async (data) => cards.push(data),
    registerCardAction: (name, handler) => (cardActions[name] = handler),
  },
  "scripts/ui/dialog.js": dialog,
  "scripts/flow/mines.js": { freeMines: () => 0 },
});
Object.assign(dialog, {
  /** Answers like a player who changes only what the test sets in `answers`. */
  promptSpend: async (ctx, config) => {
    asked.push(config);
    const defaults = Object.fromEntries((config.fields ?? []).map(({ name, value }) => [name, value]));
    const { spent = config.options[0], redundancies = false, ...fields } = answers;
    return { spent, redundancies, fields: { ...defaults, ...fields } };
  },
  promptChoice: async () => choices.shift() ?? null,
});
const { useAction } = await import("../scripts/flow/use.js");
const { register } = await import("../scripts/flow/strikes.js");

/** One damage instance per type, like the rolls of the system. */
class DamageRoll {
  constructor(formula) {
    this.formula = formula;
  }
  async evaluate() {
    return this;
  }
  toMessage(data) {
    log.push({ type: "combined", formula: this.formula, ...data });
  }
}

function install(options = {}) {
  world = installFoundry({ userId: "player", ...options });
  [cards, asked, choices, log, answers] = [[], [], [], [], {}];
  CONFIG.Dice.rolls = [DamageRoll];
  CONFIG.PF2E.conditionTypes = { immobilized: "Immobilized" };
  register();
}
beforeEach(() => install());

const charge = (actor) => getCharge(actor).value;
const strikeEffects = (actor) => actor.itemTypes.effect.filter((effect) => effect.flags[MODULE_ID]?.effect === "strike");
const last = (type) => log.findLast((entry) => entry.type === type);
const types = () => log.map((entry) => entry.type);
/** What Strikes of unstable actions add to that bonus. */
const extraBonus = (actor) =>
  strikeEffects(actor).flatMap(({ system }) => system.rules).filter(({ slug }) => slug === "unstable-strike").reduce((sum, { value }) => sum + value, 0);
/** The bonus that Overdrive gives to a Strike now. */
const overdriveBonus = (actor) =>
  (getCharge(actor)?.value ?? actor.itemTypes.effect.find((e) => e.flags[MODULE_ID]?.effect === "companion-overdrive")?.badge.value ?? 0) +
  (getCharge(actor) ? strikeEffects(actor).reduce((sum, effect) => sum + effect.flags[MODULE_ID].cost, 0) : 0);

/** A Strike of the system. `outcomes` and `damages` are scripted; null means that the player closed the window. */
function strike(actor, data) {
  const { id, name = id, category = "martial", altUsageType = null, melee = altUsageType !== "thrown" } = data;
  const { ready = true, versatile = [], itemBonus = 1, instances } = data;
  const item = { id, category, isMelee: melee, altUsageType };
  item.system = { traits: { toggles: { update: async (change) => void log.push({ type: "toggle", ...change }) } } };
  const self = { type: "strike", slug: id, label: name, item, ready, totalModifier: 12, altUsages: [], outcomes: [], damages: [] };
  self.versatileOptions = versatile.map((value, i) => ({ value, label: value, selected: i === 0 }));
  const speaker = { actor: actor.id };
  const origin = { type: "weapon", uuid: `${actor.uuid}.Item.${id}` };
  self.variants = [0, 1, 2].map((penalty) => ({
    roll: async ({ target, altUsage }) => {
      const outcome = self.outcomes.length ? self.outcomes.shift() : "success";
      log.push({ type: "attack", id, penalty, target, altUsage, charge: getCharge(actor)?.value, effects: strikeEffects(actor) });
      if (!outcome) return null;
      const context = { type: "attack-roll", outcome: target ? outcome : null, identifier: `${id}.melee`, traits: ["attack"] };
      const modifiers = [
        { type: "item", modifier: itemBonus, enabled: true },
        { type: "item", modifier: 9, enabled: false },
        { type: "status", modifier: 5, enabled: true },
      ];
      await ChatMessage.create({ speaker, flags: { pf2e: { context, origin, modifiers } } });
      return {};
    },
  }));
  const damage = (outcome) => async ({ target, mapIncreases, checkContext }) => {
    log.push({ type: "damage", id, outcome, target, mapIncreases, checkContext, bonus: overdriveBonus(actor), extra: extraBonus(actor), effects: strikeEffects(actor) });
    if (self.damages.shift() === null) return null;
    const context = { type: "damage-roll", sourceType: "attack", outcome, traits: ["attack"], options: [`from:${id}`] };
    await ChatMessage.create({ speaker, rolls: [{ instances }], flags: { pf2e: { context, origin } } });
    return {};
  };
  return Object.assign(self, { damage: damage("success"), critical: damage("criticalSuccess") });
}

const withStrikes = (actor, ...sources) => {
  actor.system.actions = sources.map((source) => strike(actor, source));
  return actor;
};
const [HAMMER, FIST] = [{ id: "hammer", name: "Hammer" }, { id: "fist", name: "Fist", category: "unarmed" }];

/** An inventor in the first turn of an encounter with a target. */
function inventor({ kind = "weapon", action, feats = [], strikes = [HAMMER, FIST], target = true, combat = true, ...data } = {}) {
  const items = [...(kind === "weapon" ? [{ id: "hammer", type: "weapon", slug: "hammer" }] : []), ...(data.items ?? [])];
  const actor = makeActor({
    level: 15, charge: 3, owner: "player", ...data, items,
    feats: [`${kind}-innovation`, action, ...feats].filter(Boolean),
    flags: { pf2e: { innovationId: "hammer" } },
  });
  makeToken(actor);
  withStrikes(actor, ...strikes);
  const foe = makeActor({ name: "Foe", type: "npc", charge: null, class: null, alliance: "opposition" });
  if (target) game.user.targets.add(makeToken(foe));
  if (combat) makeCombat([actor, foe]);
  return actor;
}
function companion(...strikes) {
  const actor = makeActor({ name: "Gear", charge: null, class: null, owner: "player", system: { traits: { value: ["construct", "minion"] } } });
  makeToken(actor);
  return withStrikes(actor, ...(strikes.length ? strikes : [{ id: "claw", name: "Claw", category: "unarmed" }]));
}
const charged = (id) => ({ settings: { automation: { [id]: "charge" } } });
const checksOf = (actor) => actor.skills.crafting.calls;
const reroll = (actor, id, outcome) =>
  ChatMessage.create({
    speaker: { actor: actor.id },
    flags: { pf2e: { context: { type: "attack-roll", isReroll: true, outcome, identifier: `${id}.melee`, traits: ["attack"] }, modifiers: [] } },
  });

describe("Kinetic Strike", () => {
  const use = (actor) => useAction(actor, "kinetic-strike");

  test("rolls the damage before the Overdrive check", async () => {
    const actor = inventor();
    assert.equal(await use(actor), true);
    assert.deepEqual(types(), ["attack", "damage"]);
    assert.equal(last("damage").bonus, 3, "the new Charge does not count");
    assert.equal(last("damage").checkContext.type, "attack-roll");
    assert.equal(checksOf(actor).length, 1);
    assert.equal(charge(actor), 4);
  });

  test("offers only the innovation", async () => {
    await use(inventor());
    assert.deepEqual(asked[0].fields.map(({ name }) => name), ["penalty"]);
  });

  test("a critical hit passes on the item bonus of the attack", async () => {
    const actor = inventor({ strikes: [{ ...HAMMER, itemBonus: 2 }] });
    actor.system.actions[0].outcomes.push("criticalSuccess");
    await use(actor);
    assert.equal(last("damage").outcome, "criticalSuccess");
    const [{ slug, type, modifier }] = checksOf(actor)[0].modifiers;
    assert.deepEqual([slug, type, modifier], ["kinetic-item-bonus", "item", 2]);
  });

  test("a miss goes straight to the check", async () => {
    const actor = inventor();
    actor.system.actions[0].outcomes.push("failure");
    assert.equal(await use(actor), true);
    assert.deepEqual(types(), ["attack"]);
    assert.deepEqual(checksOf(actor).map(({ modifiers }) => modifiers), [[]]);
  });

  test("a Hero Point after a miss brings damage but no second check", async () => {
    const actor = inventor({ feats: ["legendary-overdrive"] });
    actor.system.actions[0].outcomes.push("failure");
    await use(actor);
    assert.equal(charge(actor), 4);
    await reroll(actor, "hammer", "success");
    await settle();
    assert.equal(last("damage").bonus, 3, "the Charge gained in between does not count");
    assert.equal(checksOf(actor).length, 1);
  });

  test("closing the attack roll cancels the action", async () => {
    const actor = inventor();
    actor.system.actions[0].outcomes.push(null);
    assert.equal(await use(actor), false);
    assert.equal(checksOf(actor).length, 0);
    assert.equal(charge(actor), 3);
    assert.deepEqual(world.notifications, []);
  });

  test("in charge mode the check waits for the damage from the attack card", async () => {
    install(charged("kinetic-strike"));
    const actor = inventor();
    await use(actor);
    assert.deepEqual([types(), checksOf(actor).length], [["attack"], 0]);
    await actor.system.actions[1].damage({});
    await settle();
    assert.equal(checksOf(actor).length, 0, "damage of another weapon");
    await actor.system.actions[0].damage({});
    await settle();
    assert.equal(checksOf(actor).length, 1);
    await actor.system.actions[0].damage({});
    await settle();
    assert.equal(checksOf(actor).length, 1, "only once");
  });

  test("without a damage roll the check comes at the end of the turn", async () => {
    const actor = inventor();
    actor.system.actions[0].damages.push(null);
    await use(actor);
    assert.equal(checksOf(actor).length, 0);
    await game.combat.setTurn(1, 1);
    await settle();
    assert.equal(checksOf(actor).length, 1);
  });

  test("the end of the encounter drops the check", async () => {
    install(charged("kinetic-strike"));
    const actor = inventor();
    await use(actor);
    await game.combat.delete();
    await actor.system.actions[0].damage({});
    await settle();
    assert.equal(checksOf(actor).length, 0);
  });

  test("without a target it asks for the result", async () => {
    const actor = inventor({ target: false });
    choices.push("criticalSuccess");
    await use(actor);
    assert.equal(last("damage").outcome, "criticalSuccess");
    choices.push("failure");
    log.length = 0;
    await use(actor);
    assert.deepEqual(types(), ["attack"]);
  });

  test("Expanded Kinetics lets the inventor choose any weapon", async () => {
    const actor = inventor({ kind: "armor", feats: ["expanded-kinetics"], items: [{ type: "action", slug: "kinetic-strike" }] });
    answers = { attack: 1 };
    await use(actor);
    assert.equal(last("attack").id, "fist");
  });

  test("warns when the weapon is not ready", async () => {
    const actor = inventor({ strikes: [{ ...HAMMER, ready: false }, FIST] });
    assert.equal(await use(actor), false);
    assert.match(world.notifications[0].message, /Strikes\.NoAttack/);
  });
});

describe("choosing the attack", () => {
  test("lists usages and damage types, the current type first", async () => {
    const actor = inventor({ strikes: [{ ...HAMMER, versatile: ["bludgeoning", "piercing"] }] });
    const [hammer] = actor.system.actions;
    hammer.altUsages.push(strike(actor, { ...HAMMER, altUsageType: "thrown" }));
    hammer.versatileOptions.forEach((option, i) => (option.selected = i === 1));
    answers = { attack: 1 };
    await useAction(actor, "kinetic-strike");
    assert.deepEqual(asked[0].fields[0].options.map(({ label }) => label), [
      "Hammer +12 (CLANKERY.Strikes.Usage.melee, piercing)",
      "Hammer +12 (CLANKERY.Strikes.Usage.melee, bludgeoning)",
      "Hammer +12 (CLANKERY.Strikes.Usage.thrown)",
    ]);
    assert.deepEqual([last("toggle").trait, last("toggle").selected], ["versatile", null], "null is the weapon's own type");

    answers = { attack: 2 };
    await useAction(actor, "kinetic-strike");
    assert.equal(last("attack").altUsage, "thrown");
  });

  test("suggests the penalty from the attacks of the turn", async () => {
    const actor = inventor({ level: 1, charge: 0 });
    const suggested = async () => {
      await useAction(actor, "kinetic-strike");
      return asked.at(-1).fields.at(-1).value;
    };
    assert.deepEqual([await suggested(), await suggested(), await suggested(), await suggested()], [0, 1, 2, 2]);
    assert.deepEqual([last("attack").penalty, last("damage").mapIncreases], [2, 2]);
    await game.combat.setTurn(1, 1);
    assert.equal(await suggested(), 0, "a new turn");
    assert.equal(await suggested(), 0, "attacks in the turn of another do not count");
  });
});

describe("Kinetic Maneuver", () => {
  let result, used;
  beforeEach(() => {
    used = [];
    result = { outcome: "criticalSuccess" };
    game.pf2e.actions = {
      get: (slug) => ({
        name: `PF2E.Actions.${slug}`,
        use: async (options) => {
          used.push({ slug, ...options });
          const message = { flags: { pf2e: { modifiers: [{ type: "item", modifier: 2, enabled: true }] } } };
          return result ? [{ ...result, message }] : [];
        },
      }),
    };
  });
  const use = async (fields) => {
    const actor = inventor({ kind: "armor" });
    answers = fields;
    return { actor, done: await useAction(actor, "kinetic-maneuver") };
  };
  const bonuses = (actor) => checksOf(actor)[0].modifiers.map(({ type, modifier }) => [type, modifier]);

  test("a critical success passes on the item bonus", async () => {
    const { actor } = await use({ maneuver: "trip", penalty: 1 });
    assert.deepEqual([used[0].slug, used[0].multipleAttackPenalty, used[0].actors], ["trip", 1, [actor]]);
    assert.deepEqual(bonuses(actor), [["item", 2]]);
  });
  test("other results give no bonus", async () => {
    result.outcome = "success";
    assert.deepEqual(bonuses((await use({ maneuver: "shove" })).actor), []);
  });
  test("Hide and Sneak always give the same bonus and ignore the penalty", async () => {
    result.outcome = "failure";
    const { actor } = await use({ maneuver: "sneak", penalty: 2 });
    assert.equal(used[0].multipleAttackPenalty, 0);
    assert.deepEqual(bonuses(actor), [["circumstance", 1]]);
  });
  test("closing the roll cancels the action", async () => {
    result = null;
    const { actor, done } = await use({ maneuver: "grapple" });
    assert.deepEqual([done, checksOf(actor).length], [false, 0]);
  });
});

describe("Command Construct", () => {
  const modifiers = (actor) => checksOf(actor).at(-1).modifiers.map(({ type, modifier }) => [type, modifier]);

  test("two actions give a bonus by the tier of the construct", async () => {
    const actor = inventor({ kind: "construct", feats: ["advanced-construct-companion", "incredible-construct-companion"] });
    const gear = companion();
    answers = { actions: 2 };
    assert.equal(await useAction(actor, "command-construct"), true);
    assert.deepEqual(modifiers(actor), [["circumstance", 3]]);
    assert.match(cards[0].stats[0].value, /"actions":3/);
    assert.equal(cards[0].buttons[0].data.uuid, gear.uuid);
    let opened = false;
    gear.sheet = { render: () => (opened = true) };
    cardActions["open-companion"]({ data: cards[0].buttons[0].data });
    assert.ok(opened);
  });
  test("one action gives none, and the construct is optional", async () => {
    const actor = inventor({ kind: "construct" });
    await useAction(actor, "command-construct");
    assert.deepEqual(modifiers(actor), []);
    assert.deepEqual(cards[0].buttons, []);
    assert.match(asked[0].preview(0, { fields: { actions: 2 } })[1].value, /^\+1$/);
  });
});

describe("Unstable Strikes", () => {
  test("Megaton Strike pays first and still counts the Charge held", async () => {
    const actor = inventor({ action: "megaton-strike" });
    answers = { spent: 2 };
    assert.equal(await useAction(actor, "megaton-strike"), true);
    assert.equal(last("attack").charge, 1);
    const { bonus, extra, effects } = last("damage");
    assert.deepEqual([bonus, extra], [3, 3], "2 per Charge held");
    assert.equal(asked[0].preview(2).at(-1).value, "+6");
    const dice = effects[0].system.rules.find(({ key }) => key === "DamageDice");
    assert.deepEqual([dice.diceNumber, dice.predicate], [2, ["item:id:hammer"]]);
    assert.deepEqual([charge(actor), strikeEffects(actor).length, checksOf(actor).length], [1, 0, 0]);
    assert.deepEqual([cards.length, cards[0].spent, cards[0].held, cards[0].saves], [1, 2, 3, undefined]);
  });

  test("strict order counts what is left", async () => {
    install({ settings: { strictOrder: true } });
    const actor = inventor({ action: "megaton-strike" });
    answers = { spent: 2 };
    await useAction(actor, "megaton-strike");
    assert.deepEqual([last("damage").bonus, last("damage").extra], [1, 1]);
    assert.equal(asked[0].preview(2).at(-1).value, "+2");
  });

  test("the unstable bonus is only for the attack of the action", async () => {
    for (const [action, itemId] of [["megaton-strike", "hammer"], ["wukong-extension", "hammer"], ["silk-bracelet", "hammer"]]) {
      install(charged(action));
      const actor = inventor({ action });
      answers = { spent: 2 };
      choices.push("success");
      await useAction(actor, action);
      const rule = strikeEffects(actor)[0].system.rules.find(({ slug }) => slug === "unstable-strike");
      assert.deepEqual([rule.value, rule.predicate], [3, [`item:id:${itemId}`]], action);
    }
  });

  test("a table can keep the normal bonus for them", async () => {
    install({ settings: { unstableStrikes: false } });
    const actor = inventor({ action: "megaton-strike" });
    answers = { spent: 2 };
    await useAction(actor, "megaton-strike");
    assert.deepEqual([last("damage").bonus, last("damage").extra], [3, 0]);
    assert.equal(asked[0].preview(2).at(-1).value, "+3");
  });

  test("strict order with Unstable Redundancies: the Charge that stays still counts", async () => {
    install({ settings: { strictOrder: true } });
    const actor = inventor({ action: "megaton-strike", feats: ["unstable-redundancies"] });
    answers = { spent: 3, redundancies: true };
    await useAction(actor, "megaton-strike");
    assert.deepEqual([last("damage").bonus, last("damage").extra, charge(actor)], [2, 2, 2]);
    assert.equal(asked[0].preview(3, { redundancies: true }).at(-1).value, "+4");
  });

  test("used as if holding Charge, it counts that number and pays nothing", async () => {
    const actor = inventor({ action: "megaton-strike", charge: 0, combat: false });
    answers = { spent: 2 };
    await useAction(actor, "megaton-strike", { virtual: { held: 2 } });
    assert.deepEqual([last("damage").bonus, last("damage").extra, charge(actor), strikeEffects(actor).length], [2, 2, 0, 0]);
  });

  test("closing the attack roll gives the Charge back", async () => {
    const actor = inventor({ action: "megaton-strike" });
    actor.system.actions[0].outcomes.push(null);
    assert.equal(await useAction(actor, "megaton-strike"), false);
    assert.deepEqual([charge(actor), strikeEffects(actor).length, cards.length], [3, 0, 0]);
  });

  test("an error leaves neither the effect nor the cost", async (context) => {
    context.mock.method(console, "error", () => {});
    const actor = inventor({ action: "megaton-strike" });
    actor.system.actions[0].damage = async () => {
      throw new Error("broken");
    };
    assert.equal(await useAction(actor, "megaton-strike"), false);
    assert.deepEqual([charge(actor), strikeEffects(actor).length], [3, 0]);
  });

  test("a miss costs the Charge, and a Hero Point that hits brings the dice back", async () => {
    const actor = inventor({ action: "megaton-strike" });
    actor.system.actions[0].outcomes.push("failure");
    answers = { spent: 2 };
    await useAction(actor, "megaton-strike");
    assert.deepEqual([types(), charge(actor), strikeEffects(actor).length], [["attack"], 1, 0]);
    await reroll(actor, "hammer", "success");
    await settle();
    assert.deepEqual([last("damage").bonus, last("damage").effects.length], [3, 1]);
    assert.deepEqual([charge(actor), strikeEffects(actor).length], [1, 0]);
  });

  test("in charge mode the bonus stays until the damage is rolled", async () => {
    install(charged("megaton-strike"));
    const actor = inventor({ action: "megaton-strike", feats: ["gigaton-strike"] });
    await useAction(actor, "megaton-strike");
    assert.equal(strikeEffects(actor).length, 1);
    assert.equal(cards[0].saves, undefined);
    assert.match(cards[0].body, /@Check\[fortitude\|dc:20\]/);
    world.asUser("gm");
    await actor.system.actions[0].damage({});
    await settle();
    assert.equal(last("damage").bonus, 3);
    assert.equal(strikeEffects(actor).length, 0);
  });

  test("Gigaton Strike adds a save after a hit only", async () => {
    const actor = inventor({ action: "megaton-strike", feats: ["gigaton-strike"] });
    const [target] = game.user.targets;
    answers = { spent: 1 };
    await useAction(actor, "megaton-strike");
    assert.deepEqual(cards[0].saves, {
      statistic: "fortitude", basic: false, dc: 20, entryId: "gigaton-strike", spent: 1, bonus: 6, targets: [target.document.uuid], results: {},
    });
    actor.system.actions[0].outcomes.push("failure");
    await useAction(actor, "megaton-strike");
    assert.equal(cards[1].saves, undefined);
  });

  test("Megaton Strike of an armor innovation uses any melee attack", async () => {
    const actor = inventor({ kind: "armor", action: "megaton-strike", strikes: [HAMMER, FIST, { id: "bow", melee: false }] });
    await useAction(actor, "megaton-strike");
    assert.deepEqual(asked[0].fields[0].options.length, 2);
  });

  test("Wukong Extension gives the melee innovation its reach", async () => {
    const actor = inventor({ action: "wukong-extension" });
    actor.system.actions[0].altUsages.push(strike(actor, { ...HAMMER, altUsageType: "thrown" }));
    answers = { spent: 3 };
    await useAction(actor, "wukong-extension");
    assert.deepEqual(asked[0].fields.map(({ name }) => name), ["penalty"]);
    const [effect] = last("attack").effects;
    assert.ok(effect.system.rules.some(({ value }) => value === "reach-30"));
  });

  test("Silk Bracelet offers a save, also when the target comes later", async () => {
    const actor = inventor({ action: "silk-bracelet", target: false });
    choices.push("success");
    answers = { spent: 2 };
    await useAction(actor, "silk-bracelet");
    const [{ saves, buttons, body }] = cards;
    assert.deepEqual([saves.entryId, saves.targets, buttons[0].action], ["silk-bracelet", [], "use-targets"]);
    assert.match(body, /@Damage\[\(2d4 \+ 6\)\[persistent,poison\]\]/);
    assert.equal(saves.bonus, 6, "the save row applies the same poison");
  });

  test("Distracting Explosion is free, or spends everything", async () => {
    const data = { action: "distracting-explosion", feats: ["offensive-boost"], charge: 5 };
    const actor = inventor(data);
    await useAction(actor, "distracting-explosion");
    assert.deepEqual(asked[0].fields, [], "no attack penalty and one attack");
    assert.deepEqual([last("damage").bonus, last("damage").extra, last("damage").effects.length, charge(actor)], [5, 0, 0, 5]);
    answers = { spent: 5 };
    await useAction(actor, "distracting-explosion");
    assert.deepEqual([last("damage").bonus, last("damage").extra, last("damage").effects.length, charge(actor)], [5, 5, 1, 0]);
  });

  test("Distracting Explosion uses the reaction, unless the attack is cancelled", async () => {
    const actor = inventor({ action: "distracting-explosion", feats: ["offensive-boost"], charge: 5 });
    const reaction = () => actor.getFlag(MODULE_ID, "reaction") ?? null;
    actor.system.actions[0].outcomes.push(null);
    await useAction(actor, "distracting-explosion");
    assert.equal(reaction(), null);
    await useAction(actor, "distracting-explosion");
    assert.ok(reaction());
  });

  test("an undo drops a Strike that still waits for its damage", async () => {
    install(charged("megaton-strike"));
    const actor = inventor({ action: "megaton-strike" });
    await useAction(actor, "megaton-strike");
    assert.deepEqual([charge(actor), strikeEffects(actor).length], [2, 1]);
    await undo(actor);
    await settle();
    assert.deepEqual([charge(actor), strikeEffects(actor).length], [3, 0]);
    await reroll(actor, "hammer", "success");
    await settle();
    assert.equal(strikeEffects(actor).length, 0, "a Hero Point does not bring it back");
  });

  test("an undo also drops the Overdrive check that waits for the damage", async () => {
    install(charged("kinetic-strike"));
    const actor = inventor();
    await useAction(actor, "kinetic-strike");
    await undo(actor);
    await settle();
    await actor.system.actions[0].damage({});
    await settle();
    assert.equal(checksOf(actor).length, 0);
  });

  test("Distracting Explosion of an armor innovation needs a boosted attack", async () => {
    const effect = { type: "effect", slug: "effect-offensive-boost", flags: { pf2e: { rulesSelections: { weapon: "axe" } } } };
    const strikes = [HAMMER, { id: "axe" }, FIST];
    const actor = inventor({ kind: "armor", action: "distracting-explosion", feats: ["offensive-boost"], strikes, items: [effect] });
    await useAction(actor, "distracting-explosion");
    assert.deepEqual(asked[0].fields[0].options.map(({ label }) => label.split(" ")[0]), ["axe", "Fist"]);
  });

  test("the construct attacks with the bonus it had", async () => {
    install({ userId: "gm" });
    registerLifecycle();
    const actor = inventor({ kind: "construct", action: "megaton-strike" });
    const gear = companion();
    answers = { spent: 2 };
    await useAction(actor, "megaton-strike");
    assert.deepEqual([last("attack").id, last("damage").bonus, last("damage").extra, charge(actor)], ["claw", 3, 3, 1]);
    await settle();
    assert.deepEqual([strikeEffects(gear).length, overdriveBonus(gear)], [0, 1]);
  });

  test("a construct that does not share Overdrive gets no bonus from it", async () => {
    install({ settings: { shareWithConstruct: false } });
    const actor = inventor({ kind: "construct", action: "megaton-strike" });
    companion();
    await useAction(actor, "megaton-strike");
    assert.deepEqual([last("attack").id, last("damage").extra], ["claw", 0]);
    assert.equal(asked[0].preview(1).at(-1).value, "+0");
  });

  test("waits until the bonus of the construct is up to date", async () => {
    const actor = inventor({ kind: "construct", action: "megaton-strike" });
    const gear = companion();
    const flags = { [MODULE_ID]: { effect: "companion-overdrive" } };
    const [mirror] = await gear.createEmbeddedDocuments("Item", [{ type: "effect", name: "Overdrive", flags, system: { badge: { value: 2 } } }]);
    setTimeout(() => mirror.update({ "system.badge.value": 3 }), 20);
    await useAction(actor, "megaton-strike");
    assert.equal(last("damage").bonus, 3);
  });

  test("says that the construct is missing", async () => {
    const actor = inventor({ kind: "construct", action: "megaton-strike" });
    assert.equal(await useAction(actor, "megaton-strike"), false);
    assert.match(world.notifications[0].message, /NoCompanion/);
  });
});

describe("Duo Dragon Kick", () => {
  const settings = { shareWithConstruct: false };
  const instance = (type, total, extra) => ({ type, total, materials: new Set(), persistent: false, ...extra });
  const kick = [{ ...FIST, instances: [instance("bludgeoning", 9), instance("fire", 3)] }];
  const claw = {
    id: "claw", category: "unarmed",
    instances: [instance("bludgeoning", 6), instance("fire", 0, { persistent: true, head: { expression: "1d4" } })],
  };
  const setup = () => {
    const actor = inventor({ kind: "construct", action: "duo-dragon-kick", strikes: kick });
    return { actor, gear: companion(claw) };
  };

  test("combines the damage against one creature", async () => {
    install({ settings });
    const { actor } = setup();
    answers = { spent: 2 };
    assert.equal(await useAction(actor, "duo-dragon-kick"), true);
    assert.deepEqual(types(), ["attack", "damage", "attack", "damage", "combined"]);
    const { formula, flags } = last("combined");
    assert.equal(formula, "15[bludgeoning],3[fire],(1d4)[persistent,fire]");
    assert.equal(flags.pf2e.context.type, "damage-roll");
    assert.deepEqual([charge(actor), checksOf(actor).length, cards.length], [1, 0, 1]);
    assert.match(cards[0].stats[0].value, /\+20/);
  });

  test("each attacks its own target when there are two", async () => {
    install({ settings });
    const { actor } = setup();
    game.user.targets.add(makeToken(makeActor({ charge: null, class: null })));
    const [first, second] = game.user.targets;
    await useAction(actor, "duo-dragon-kick");
    assert.deepEqual(log.filter(({ type }) => type === "attack").map(({ target }) => target), [first, second]);
    assert.equal(last("combined"), undefined);
  });

  test("the first roll can cancel the action, the second keeps its bonus", async () => {
    install({ settings });
    const { actor, gear } = setup();
    actor.system.actions[0].outcomes.push(null);
    assert.equal(await useAction(actor, "duo-dragon-kick"), false);
    assert.equal(charge(actor), 3);

    gear.system.actions[0].outcomes.push(null);
    assert.equal(await useAction(actor, "duo-dragon-kick"), true);
    assert.deepEqual([charge(actor), strikeEffects(gear).length], [2, 1]);
    await gear.system.actions[0].damage({});
    await settle();
    assert.equal(strikeEffects(gear).length, 0);
    assert.ok(last("combined"));
  });

  test("the Charge of a critical hit does not change the bonus of the second Strike", async () => {
    install({ userId: "gm" });
    registerLifecycle();
    const { actor, gear } = setup();
    actor.system.actions[0].outcomes.push("criticalSuccess");
    // The client of the GM needs a moment to write the Charge.
    const { update } = actor;
    actor.update = async function (changes, ...rest) {
      if (Object.keys(changes).some((key) => key.endsWith("critHits"))) await new Promise((resolve) => setTimeout(resolve, 30));
      return update.call(this, changes, ...rest);
    };
    answers = { spent: 2 };
    const start = Date.now();
    await useAction(actor, "duo-dragon-kick");
    await settle();
    assert.deepEqual(log.filter(({ type }) => type === "damage").map(({ bonus, extra }) => [bonus, extra]), [[3, 3], [3, 3]]);
    assert.ok(Date.now() - start < 900, "no wait runs to its end");
    assert.deepEqual([charge(actor), strikeEffects(actor).length, strikeEffects(gear).length], [2, 0, 0]);
  });

  test("a table ruling adds the Overdrive check", async () => {
    install({ settings: { ...settings, duoDragonCheck: true } });
    const { actor } = setup();
    await useAction(actor, "duo-dragon-kick");
    assert.equal(checksOf(actor).length, 1);
  });
});

describe("Dual-Form Kinetics", () => {
  test("changing form without Charge gives a check, paying gives none", async () => {
    const actor = inventor({ action: "dual-form-kinetics" });
    await useAction(actor, "dual-form-kinetics");
    assert.deepEqual([checksOf(actor).length, charge(actor)], [1, 4]);
    answers = { spent: 4 };
    await useAction(actor, "dual-form-kinetics");
    assert.deepEqual([checksOf(actor).length, charge(actor)], [1, 0]);
    assert.match(cards[1].body, /Body\.4/);
  });
});

test("messages without a check are ignored", async () => {
  const actor = inventor();
  await ChatMessage.create({ speaker: {} });
  await postCheck(actor, { identifier: "x", outcome: "success" });
  await settle();
  assert.deepEqual(log, []);
});

describe("language files", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const flat = (value, path = "") =>
    typeof value === "string" ? [path] : Object.entries(value).flatMap(([key, child]) => flat(child, path ? `${path}.${key}` : key));
  const [en, pt] = ["en", "pt-BR"].map((lang) => flat(JSON.parse(read(`lang/parts/${lang}/strikes.json`)).CLANKERY));

  test("have the same keys", () => assert.deepEqual(en, pt));
  test("have every key that the code uses, and no more", () => {
    const used = [...read("scripts/flow/strikes.js").matchAll(/[`"](Strikes\.[\w.]+)(\$\{)?/g)].map(([, key, open]) => ({ key, open }));
    const matches = (key) => used.some((each) => (each.open ? key.startsWith(each.key) : key === each.key));
    assert.deepEqual(en.filter((key) => !matches(key)), []);
    assert.deepEqual(used.filter((each) => !en.some((key) => (each.open ? key.startsWith(each.key) : key === each.key))), []);
  });
});
