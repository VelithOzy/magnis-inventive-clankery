import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, test } from "node:test";
import { MODULE_ID } from "../scripts/constants.js";
import { CATALOG } from "../scripts/core/catalog.js";
import * as effects from "../scripts/core/effects.js";
import { applyConsequences } from "../scripts/core/ops.js";
import { consequences } from "../scripts/core/rules.js";
import { installFoundry, makeActor } from "./helpers/foundry.js";

const ORIGIN = "Actor.inventor";
const flagsOf = (source) => source.flags[MODULE_ID];

const ALL = [
  effects.overdriveEffect({ value: 2, max: 3 }),
  effects.companionOverdriveEffect({ value: 2 }),
  effects.allyOverdriveEffect({ value: 3, originUuid: ORIGIN, loan: "a" }),
  effects.allyOverdriveEffect({ value: 3, shared: true, originUuid: ORIGIN, loan: "b" }),
  effects.megatonEffect({ spent: 2, cost: 2 }),
  effects.reachEffect({ feet: 30, itemId: "abc", cost: 3 }),
  effects.strikePrimerEffect({ cost: 1 }),
  effects.speedPenaltyEffect({ feet: 10, name: "Silk Bracelet", originUuid: ORIGIN }),
  effects.conditionEffect({ slug: "off-guard", name: "Guardian Lion Roar", originUuid: ORIGIN }),
  effects.quickenedEffect({ kind: "clockwork-celerity" }),
  effects.quickenedEffect({ kind: "siege-celerity" }),
  effects.electrifyEffect({ spent: 3 }),
  effects.geobukseonEffect({ spent: 4 }),
  effects.searingImmunityEffect(),
  effects.aidPreparedEffect({ allyName: "Ana", allyUuid: "Actor.ana", crit: true }),
];

describe("effect sources", () => {
  test("have the shape PF2e expects and a kind that lifecycle.js can find", () => {
    for (const source of ALL) {
      assert.equal(source.type, "effect");
      assert.match(source.system.slug, /^effect-[a-z-]+$/);
      assert.ok(source.name && /\.(webp|svg)$/.test(source.img), source.name);
      assert.ok(flagsOf(source).effect, source.name);
      const { value, unit, expiry } = source.system.duration;
      assert.ok(Number.isInteger(value) && ["rounds", "minutes", "unlimited"].includes(unit), source.name);
      assert.ok([null, "turn-start", "turn-end"].includes(expiry), source.name);
      assert.deepEqual(JSON.parse(JSON.stringify(source)), source, "plain data only");
    }
  });

  test("have a description in both languages", () => {
    for (const lang of ["en", "pt-BR"]) {
      const { CLANKERY } = JSON.parse(readFileSync(new URL(`../lang/parts/${lang}/core.json`, import.meta.url), "utf8"));
      for (const { name, system } of ALL) {
        const key = system.description.value.match(/@Localize\[CLANKERY\.Effect\.([a-z-]+)\]/)[1];
        assert.ok(CLANKERY.Effect[key], `${lang}: ${name}`);
      }
    }
  });

  test("Overdrive mirrors the Charge and turns on the official modifications", () => {
    const { badge, rules, slug } = effects.overdriveEffect({ value: 2, max: 3 }).system;
    assert.deepEqual(badge, { type: "counter", value: 2, min: 1, max: 3 });
    assert.equal(slug, "effect-overdrive");
    assert.deepEqual(rules, [{ key: "RollOption", option: "self:effect:overdrive-success" }]);
    const companion = effects.companionOverdriveEffect({ value: 2 }).system.rules[1];
    assert.deepEqual(companion, { key: "FlatModifier", selector: "strike-damage", slug: "overdrive", value: 2 });
  });

  test("Overdrive Ally belongs to a loan of the inventor", () => {
    const once = effects.allyOverdriveEffect({ value: 3, originUuid: ORIGIN, loan: "a" });
    assert.deepEqual(flagsOf(once), { effect: "ally-overdrive", until: "next-turn-end", originUuid: ORIGIN, shared: false, loan: "a" });
    const shared = effects.allyOverdriveEffect({ value: 3, shared: true, originUuid: ORIGIN, loan: "b" });
    assert.equal(shared.system.duration.unit, "unlimited");
    assert.equal(flagsOf(shared).shared, true);
  });

  test("Strike effects give back the Charge that was already paid", () => {
    const held = (source) => source.system.rules.find((rule) => rule.path === "flags.system.clankery.held")?.value;
    const megaton = effects.megatonEffect({ spent: 4, cost: 1, predicate: ["item:slug:fist"] });
    assert.equal(held(megaton), 1);
    assert.equal(flagsOf(megaton).cost, 1);
    const dice = megaton.system.rules.find((rule) => rule.key === "DamageDice");
    assert.deepEqual([dice.diceNumber, dice.predicate], [4, ["item:slug:fist"]]);
    const reach = effects.reachEffect({ feet: 30, itemId: "abc", cost: 3 });
    assert.equal(held(reach), 3);
    const adjustments = reach.system.rules.filter((rule) => rule.key === "AdjustStrike");
    assert.deepEqual(adjustments.map((r) => [r.mode, r.value]), [["remove", "reach"], ["add", "reach-30"]]);
  });

  test("Strike effects keep Overdrive on after the last Charge was paid", () => {
    const sources = [effects.megatonEffect({ spent: 1, cost: 1 }), effects.reachEffect({ feet: 20, itemId: "a", cost: 2 }), effects.strikePrimerEffect({ cost: 2 })];
    const options = sources.map(({ system }) => system.rules.filter((rule) => rule.key === "RollOption").map((rule) => rule.option));
    assert.deepEqual(options, Array(3).fill(["self:effect:overdrive-success"]));
  });

  test("durations of conditions", () => {
    const immobilized = effects.conditionEffect({ slug: "immobilized", until: "target-turn-end", name: "Silk Bracelet", originUuid: ORIGIN });
    assert.equal(flagsOf(immobilized).until, "next-turn-end");
    assert.equal(immobilized.system.context, undefined);
    const slowed = effects.conditionEffect({ slug: "slowed", value: 1, rounds: 1, name: "Deep Freeze", originUuid: ORIGIN });
    assert.equal(slowed.system.context.origin.actor, ORIGIN);
    assert.deepEqual(slowed.system.duration, { sustained: false, value: 1, unit: "rounds", expiry: "turn-start" });
    assert.deepEqual(slowed.system.rules[0].alterations, [{ mode: "override", property: "badge-value", value: 1 }]);
  });

  test("numbers of the other effects", () => {
    assert.equal(effects.speedPenaltyEffect({ feet: 10, name: "x" }).system.rules[0].value, -10);
    assert.equal(flagsOf(effects.electrifyEffect({ spent: 5, dice: 2 })).formula, "2d12[electricity]");
    assert.deepEqual(effects.geobukseonEffect({ spent: 4 }).system.rules.map((r) => r.value), [4, 4]);
  });
});

describe("applyConsequences", () => {
  let inventor, target;
  beforeEach(() => {
    installFoundry();
    inventor = makeActor({ id: "inventor", owner: "player" });
    target = makeActor({ id: "target", charge: null, class: null, items: ["grabbed", "restrained"].map((slug) => ({ type: "condition", slug })) });
  });
  const apply = (id, outcome, spent) =>
    applyConsequences(target, consequences(id, outcome, { spent }), { sourceActor: inventor, entry: CATALOG[id] });
  const names = () => target.items.map((item) => `${item.type}:${item.slug}`).sort();

  test("a fire ends the grab and burns", async () => {
    await apply("oil-fire", "success", 3);
    assert.deepEqual(names(), ["condition:persistent-damage"]);
    const [{ system }] = target.itemTypes.condition;
    assert.deepEqual(system.persistent, { formula: "3", damageType: "fire", dc: 15 });
  });

  test("a fire leaves the grab of someone else alone", async () => {
    for (const [slug, origin] of [["grabbed", inventor], ["restrained", makeActor({ id: "ally" })]]) target.getCondition(slug).origin = origin;
    await apply("oil-fire", "criticalSuccess", 3);
    assert.deepEqual(names(), ["condition:restrained"]);
  });

  test("a second use replaces the effects of the first", async () => {
    await apply("deep-freeze", "criticalFailure", 2);
    await apply("deep-freeze", "failure", 2);
    const penalties = target.itemTypes.effect.filter((effect) => effect.slug === "effect-deep-freeze");
    assert.equal(penalties.length, 1);
    assert.equal(penalties[0].system.rules[0].value, -10);
    assert.equal(penalties[0].system.context.origin.actor, inventor.uuid);
  });

  test("nothing to apply", async () => {
    await apply("oil-fire", undefined, 3);
    await apply("gigaton-strike", "failure", 3);
    assert.deepEqual(names(), ["condition:grabbed", "condition:restrained"]);
  });
});
