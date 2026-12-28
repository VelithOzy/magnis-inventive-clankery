import assert from "node:assert/strict";
import { test } from "node:test";
import { CATALOG, entries, getEntry, usable } from "../scripts/core/catalog.js";
import { entryUuid, officialUuid, stableId } from "../scripts/core/ids.js";
import { areasFor, consequences, damageFormula, spendOptions } from "../scripts/core/rules.js";

const ids = (list) => list.map((entry) => entry.id).sort();
const where = (test) => ids(entries().filter(test));

test("ids and compendium uuids are unique, and entries cannot be changed", () => {
  assert.equal(new Set(ids(entries())).size, entries().length);
  assert.equal(new Set(entries().map(entryUuid)).size, entries().length);
  assert.equal(Object.keys(CATALOG).length, entries().length);
  assert.throws(() => (CATALOG.explode.name = "x"), TypeError);
});

test("every field has a legal value", () => {
  for (const entry of entries()) {
    const { id, pack, cost, level, innovation, needs, save, official, spend } = entry;
    assert.match(id, /^[a-z]+(-[a-z]+)*$/);
    assert.ok(["features", "feats", "actions"].includes(pack), id);
    assert.ok(["1", "2", "3", "free", "reaction", "passive"].includes(cost), id);
    assert.ok(level >= 1 && level <= 20, id);
    assert.ok((innovation ?? []).every((kind) => ["armor", "weapon", "construct", "mortar"].includes(kind)), id);
    const known = ["full-charge", "grabbed-foe", "companion-adjacent", "underwater", "offensive-boost", "wearing-innovation", "overdrive-left"];
    assert.ok(needs.every((need) => known.includes(need)), id);
    if (save) assert.ok(["fortitude", "reflex", "will"].includes(save.statistic) && typeof save.basic === "boolean", id);
    if (official) assert.match(official[1], /^[A-Za-z0-9]{16}$/, id);
    if (spend) assert.ok(spendOptions(spend, { held: 5, max: 5 }).length > 0, id);
  }
});

test("only unstable actions spend Charge, except the three that lend it", () => {
  assert.deepEqual(where((e) => e.unstable !== !!e.spend), ["overdrive-ally", "shared-overdrive", "ubiquitous-overdrive"]);
});

test("the overdrive and unstable traits match the flags", () => {
  // These get the trait only in some cases, so it is not printed on the item.
  assert.deepEqual(where((e) => e.overdrive !== e.traits.includes("overdrive")), ["dual-form-kinetics", "magical-sensors"]);
  assert.deepEqual(where((e) => e.unstable !== e.traits.includes("unstable")), ["distracting-explosion", "dual-form-kinetics"]);
});

test("actions that are only an Overdrive action need one that is left", () => {
  assert.deepEqual(where((e) => e.needs.includes("overdrive-left")), ["assistive-gadgets", "charge", "fiddling-movement"]);
});

/** Smallest and largest spend at 5 of 5 Charge, then at 1 of 5. */
const SPENDING = {
  explode: [1, 5, [1]],
  "explosive-leap": [1, 5, [1]],
  "haphazard-repair": [3, 3, []],
  "oil-fire": [1, 5, [1]],
  "searing-restoration": [1, 5, [1]],
  "wukong-extension": [2, 5, []],
  "duo-dragon-kick": [1, 5, [1]],
  "megaton-strike": [1, 5, [1]],
  "clockwork-celerity": [2, 2, []],
  "siege-celerity": [2, 2, []],
  megavolt: [1, 5, [1]],
  "silk-bracelet": [2, 5, []],
  "xidao-sea-mine-drop": [1, 5, [1]],
  "dual-form-kinetics": [0, 4, [0]],
  "guardian-lion-roar": [1, 5, [1]],
  "overdrive-ally": [1, 5, [1]],
  "recoiling-relocation": [1, 5, [1]],
  "distracting-explosion": [0, 5, [0]],
  "electrify-armor": [1, 5, [1]],
  "geobukseon-retaliation": [3, 5, []],
  "celestial-cacophony": [1, 5, [1]],
  "deep-freeze": [1, 5, [1]],
  "shared-overdrive": [1, 5, [1]],
  "negate-damage": [1, 5, [1]],
  "ubiquitous-overdrive": [1, 5, []],
};

test("Charge that each action may spend", () => {
  assert.deepEqual(where((e) => e.spend), Object.keys(SPENDING).sort());
  for (const [id, [min, max, low]] of Object.entries(SPENDING)) {
    const { spend } = getEntry(id);
    const full = spendOptions(spend, { held: 5, max: 5 });
    assert.deepEqual([full[0], full.at(-1)], [min, max], id);
    assert.deepEqual(spendOptions(spend, { held: 1, max: 5 }), low, id);
  }
});

test("actions with area damage have a formula, an area and a save", () => {
  for (const entry of entries().filter((e) => e.handler === "area-damage")) {
    const data = { level: 20, spent: 3, held: 5 };
    assert.ok(damageFormula(entry.id, data), entry.id);
    assert.ok(areasFor(entry.id, data).length, entry.id);
    assert.ok(entry.save, entry.id);
  }
  // Saves that are not basic always do something else instead.
  for (const { id } of entries().filter((e) => e.save?.basic === false)) assert.ok(consequences(id, "criticalFailure", { spent: 2 }).length, id);
});

test("lookups", () => {
  assert.equal(getEntry("explode").name, "Explode");
  assert.equal(getEntry("nothing"), null);
  assert.ok(usable().every((e) => e.handler) && usable().some((e) => e.id === "explode"));
});

test("document ids", () => {
  assert.match(stableId("clankery-feats:megavolt"), /^[A-Za-z0-9]{16}$/);
  assert.equal(stableId("a"), stableId("a"));
  assert.notEqual(stableId("a"), stableId("b"));
  assert.match(entryUuid(CATALOG.explode), /^Compendium\.magnis-inventive-clankery\.clankery-actions\.Item\.[A-Za-z0-9]{16}$/);
  assert.equal(officialUuid(CATALOG.explode), "Compendium.pf2e.actionspf2e.Item.naKVqd8POxcnGclz");
  assert.equal(officialUuid(CATALOG["kinetic-strike"]), null);
});
