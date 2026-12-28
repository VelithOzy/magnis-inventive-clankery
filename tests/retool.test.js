import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { getEntry } from "../scripts/core/catalog.js";
import { allyOverdriveEffect, companionOverdriveEffect } from "../scripts/core/effects.js";
import { entryUuid, officialUuid, packUuid } from "../scripts/core/ids.js";
import { register as registerLifecycle } from "../scripts/core/lifecycle.js";
import { installFoundry, makeActor, MODULE_ID, settle } from "./helpers/foundry.js";
import { canRetool, isRetooled, register, restore, retool } from "../scripts/flow/retool.js";

const CLASS = "Compendium.pf2e.classes.Item.30qVs46dVNflgQNx";
const OUR_CLASS = packUuid("features", "inventor");
const OVERDRIVE_ACTION = "Compendium.pf2e.actionspf2e.Item.3D9kGfwg4LUZBR9A";
const OVERDRIVE_EFFECT = "Compendium.pf2e.feat-effects.Item.1XlJ9xLzL19GHoOL";
const official = (id) => officialUuid(getEntry(id));
const ours = (id) => entryUuid(getEntry(id));

/** Our compendiums as they are in packs-src, and a stand-in for every PF2e item. */
const compendium = new Map(
  ["features", "feats", "actions"].flatMap((folder) =>
    readdirSync(`packs-src/${folder}`).map((file) => {
      const source = JSON.parse(readFileSync(`packs-src/${folder}/${file}`, "utf8"));
      return [source._stats.compendiumSource, source];
    })));
const pf2eItem = (uuid) => ({
  _id: uuid.split(".").at(-1), type: "feat", name: `Official ${uuid}`, img: "official.webp", flags: {},
  system: { slug: "x", rules: [], location: null, level: { value: 1 }, ...(uuid === CLASS && { keyAbility: { value: ["int"], selected: null } }) },
});

let world;
let answer;
let dialogs;
beforeEach(() => {
  world = installFoundry({ settings: { autoRetool: true } });
  answer = true;
  dialogs = [];
  globalThis.fromUuid = async (uuid) => {
    const source = compendium.get(uuid) ?? (uuid.startsWith("Compendium.pf2e.") ? pf2eItem(uuid) : null);
    return source && { toObject: () => structuredClone(source) };
  };
  foundry.applications.api.DialogV2 = { wait: async (config) => (dialogs.push(config), answer) };
});

const item = (id, type, uuid, { system = {}, ...data } = {}) => ({
  _id: id, type, name: id, img: "old.webp", _stats: { compendiumSource: uuid, coreVersion: "14.371" }, system: { rules: [], ...system }, ...data,
});

const officialInventor = (options = {}) => makeActor({
  class: null, charge: null, owner: "player", level: 5,
  items: [
    item("class", "class", CLASS, { system: { slug: "inventor", keyAbility: { value: ["int"], selected: "int" } } }),
    item("innovation", "feat", "Compendium.pf2e.classfeatures.Item.innovation", {
      system: { location: "class" }, flags: { pf2e: { rulesSelections: { innovation: "armor" } } },
    }),
    item("overdrive", "feat", official("overdrive"), {
      sort: 300, system: { slug: "overdrive", location: "class", level: { value: 1 } },
      flags: { pf2e: { itemGrants: { overdrive: { id: "action", onDelete: "detach" } } } },
    }),
    item("action", "action", OVERDRIVE_ACTION, { flags: { pf2e: { grantedBy: { id: "overdrive", onDelete: "cascade" } } } }),
    item("explodeFeat", "feat", official("explode-feature"), {
      system: { location: "class" }, flags: { pf2e: { itemGrants: { explode: { id: "explode", onDelete: "detach" } } } },
    }),
    item("explode", "action", official("explode"), { flags: { pf2e: { grantedBy: { id: "explodeFeat", onDelete: "cascade" } } } }),
    item("megaton", "feat", official("megaton-strike"), { system: { slug: "megaton-strike", location: "class-4", level: { value: 4, taken: 4 } } }),
    item("effect", "effect", OVERDRIVE_EFFECT),
    item("other", "feat", "Compendium.pf2e.feats-srd.Item.other"),
  ],
  ...options,
});

const sources = (actor) => Object.fromEntries(actor.items.contents.map((i) => [i.id, i.sourceId]));

test("changes the official items in place and keeps everything else", async () => {
  const actor = officialInventor();
  assert.equal(canRetool(actor), true);
  assert.equal(isRetooled(actor), false);
  assert.equal(await retool(actor), true);

  assert.deepEqual(sources(actor), {
    class: OUR_CLASS,
    innovation: "Compendium.pf2e.classfeatures.Item.innovation",
    overdrive: ours("overdrive"),
    explodeFeat: ours("explode-feature"),
    explode: ours("explode"),
    megaton: ours("megaton-strike"),
    other: "Compendium.pf2e.feats-srd.Item.other",
  });
  const get = (id) => actor.items.get(id);
  assert.equal(get("class").system.keyAbility.selected, "int");
  assert.equal(get("class").name, "Inventor (Retooled)");
  assert.equal(get("overdrive").system.location, "class");
  assert.equal(get("overdrive").sort, 300);
  assert.deepEqual(get("megaton").system.level, { value: 4, taken: 4 });
  assert.equal(get("megaton").system.location, "class-4");
  assert.equal(get("megaton").flags[MODULE_ID].action, "megaton-strike");
  assert.deepEqual(get("innovation").flags.pf2e.rulesSelections, { innovation: "armor" });
  // The link between the feature and the action it granted survives, so PF2e does not grant a second Explode.
  assert.equal(get("explodeFeat").flags.pf2e.itemGrants.explode.id, "explode");
  assert.equal(get("explode").flags.pf2e.grantedBy.id, "explodeFeat");

  assert.equal(isRetooled(actor), true);
  assert.equal(canRetool(actor), false);
  assert.equal(world.fired("updateActor") > 0, true, "PF2e adds granted actions on an actor update");
  assert.deepEqual(world.notifications.map((n) => n.type), ["info"]);
});

test("the backup is written before any item changes", async () => {
  const actor = officialInventor();
  const update = actor.updateEmbeddedDocuments.bind(actor);
  let saved;
  actor.updateEmbeddedDocuments = (...args) => {
    assert.deepEqual(args[2], { diff: false, recursive: false }, "old data must not stay in the replaced fields");
    saved ??= actor.getFlag(MODULE_ID, "retool").items.map((source) => source._id);
    return update(...args);
  };
  await retool(actor);
  assert.deepEqual(saved.sort(), ["action", "class", "effect", "explode", "explodeFeat", "megaton", "overdrive"]);
});

test("asks first, and a closed dialog changes nothing", async () => {
  const actor = officialInventor();
  const before = sources(actor);
  for (answer of [false, null]) assert.equal(await retool(actor), false);
  assert.deepEqual(sources(actor), before);
  assert.equal(actor.getFlag(MODULE_ID, "retool"), undefined);
  assert.equal(world.notifications.length, 0);
  assert.match(dialogs[0].content, /<li>megaton<\/li>/);
  assert.doesNotMatch(dialogs[0].content, /<li>innovation<\/li>/);
});

for (const step of ["updateEmbeddedDocuments", "deleteEmbeddedDocuments", "update"]) {
  test(`gives the items back when ${step} fails`, async (context) => {
    context.mock.method(console, "error", () => {});
    const actor = officialInventor();
    const before = actor.items.contents.map((i) => i.toObject()).sort((a, b) => (a._id < b._id ? -1 : 1));
    const original = actor[step].bind(actor);
    let failed = false;
    actor[step] = (...args) => {
      const final = step !== "update" || Object.keys(args[0]).length === 0;
      if (failed || !final) return original(...args);
      failed = true;
      return Promise.reject(new Error("Connection lost"));
    };
    assert.equal(await retool(actor), false);
    assert.equal(failed, true);
    assert.deepEqual(actor.items.contents.map((i) => i.toObject()).sort((a, b) => (a._id < b._id ? -1 : 1)), before);
    assert.deepEqual(world.notifications.map((n) => n.type), ["error"]);
    assert.equal(await retool(actor), true, "it works the next time");
  });
}

test("a missing compendium item stops the change before it starts", async (context) => {
  context.mock.method(console, "error", () => {});
  const actor = officialInventor();
  const before = sources(actor);
  globalThis.fromUuid = async () => null;
  assert.equal(await retool(actor), false);
  assert.deepEqual(sources(actor), before);
});

test("restore brings back the saved items and removes what only exists with Charge", async () => {
  const actor = officialInventor();
  actor.items.get("megaton").name = "My Megaton";
  await retool(actor);
  await actor.createEmbeddedDocuments("Item", [
    item("fiddling", "action", ours("fiddling-movement"), { flags: { [MODULE_ID]: { action: "fiddling-movement" } } }),
    item("gadgets", "feat", ours("assistive-gadgets"), { flags: { [MODULE_ID]: { action: "assistive-gadgets" } } }),
  ], { keepId: true });

  assert.equal(await restore(actor), true);
  const result = sources(actor);
  const action = Object.keys(result).find((id) => result[id] === OVERDRIVE_ACTION);
  assert.ok(action);
  assert.equal(result.class, CLASS);
  assert.equal(result.explode, official("explode"));
  assert.equal(actor.items.get("megaton").name, "My Megaton");
  assert.equal(actor.items.get("megaton").flags[MODULE_ID], undefined);
  assert.equal(actor.items.get("overdrive").flags.pf2e.itemGrants.overdrive.id, action);
  assert.equal(actor.items.get(action).flags.pf2e.grantedBy.id, "overdrive");
  assert.equal("fiddling" in result, false);
  assert.equal("gadgets" in result, true, "a feat the player chose is not deleted");
  assert.match(world.notifications.at(-1).message, /gadgets/);
  assert.equal(actor.getFlag(MODULE_ID, "retool"), undefined);
  assert.equal(isRetooled(actor), false);
  assert.equal(canRetool(actor), true);
});

test("restore keeps an action that a feat which stays has granted", async () => {
  const actor = officialInventor();
  await retool(actor);
  await actor.createEmbeddedDocuments("Item", [
    item("kinetics", "feat", ours("expanded-kinetics"), { flags: { [MODULE_ID]: { action: "expanded-kinetics" } } }),
    item("command", "action", ours("command-construct"), {
      flags: { [MODULE_ID]: { action: "command-construct" }, pf2e: { grantedBy: { id: "kinetics", onDelete: "cascade" } } },
    }),
  ], { keepId: true });
  assert.equal(await restore(actor), true);
  assert.deepEqual(["kinetics", "command"].map((id) => actor.items.has(id)), [true, true]);
});

test("restore ends the Overdrive of the construct companion and of allies", async () => {
  registerLifecycle();
  const actor = officialInventor({ feats: ["construct-innovation"] });
  await retool(actor);
  const system = { traits: { value: ["construct", "minion"] } };
  const [companion, ally] = [{ name: "Gear", system }, { name: "Amiri" }].map((data) =>
    makeActor({ type: "npc", class: null, charge: null, owner: "player", ...data }));
  await companion.createEmbeddedDocuments("Item", [companionOverdriveEffect({ value: 2 })]);
  await actor.setFlag(MODULE_ID, "loans", [{ id: "loan", entryId: "overdrive-ally", spent: 2 }]);
  await ally.createEmbeddedDocuments("Item", [allyOverdriveEffect({ value: 2, originUuid: actor.uuid, loan: "loan" })]);
  assert.equal(await restore(actor), true);
  await settle();
  assert.deepEqual([companion, ally].map(({ itemTypes }) => itemTypes.effect.length), [0, 0]);
});

test("restore works for a character who never had the official items", async () => {
  const actor = makeActor({
    class: null, charge: null, owner: "player",
    items: [item("class", "class", OUR_CLASS, { system: { keyAbility: { value: ["int"], selected: "int" } } }), item("overdrive", "feat", ours("overdrive"))],
  });
  assert.equal(await restore(actor), true);
  assert.deepEqual(Object.values(sources(actor)).sort(), [CLASS, official("overdrive"), OVERDRIVE_ACTION].sort());
  assert.equal(actor.items.get("class").system.keyAbility.selected, "int");
});

test("only the owner of an inventor may convert", async () => {
  const actor = officialInventor({ owner: [] });
  world.asUser("player");
  assert.equal(canRetool(actor), false);
  world.asUser("gm");
  assert.equal(canRetool(actor), true);
  const fighter = makeActor({ class: "fighter", charge: null, items: [item("feat", "feat", official("megaton-strike"))] });
  assert.equal(canRetool(fighter), false);
  assert.equal(await retool(fighter), false);
  assert.deepEqual(world.notifications.map((n) => n.type), ["warn"]);
});

const wait = () => new Promise((resolve) => setTimeout(resolve, 300)).then(settle);
const megavolt = () => item("megavolt", "feat", official("megavolt"));

test("an official feat gained later is changed without asking, once, on the client that added it", async () => {
  register();
  const actor = officialInventor();
  await retool(actor, { notify: false });
  dialogs.length = 0;
  await actor.createEmbeddedDocuments("Item", [megavolt()], { keepId: true });
  await wait();
  assert.equal(actor.items.get("megavolt").sourceId, ours("megavolt"));
  assert.equal(dialogs.length, 0);

  Hooks.callAll("createItem", Object.assign(Object.create(actor.items.get("megavolt")), { _stats: { compendiumSource: official("megavolt") } }), {}, "player");
  await wait();
  assert.equal(world.notifications.length, 1, "another client's item is ignored");
});

test("a new official inventor gets the dialog, unless the setting is off", async () => {
  register();
  const actor = officialInventor();
  answer = false;
  Hooks.callAll("createActor", actor, {}, "gm");
  Hooks.callAll("createItem", actor.items.get("class"), {}, "gm");
  await wait();
  assert.equal(dialogs.length, 1);
  await actor.createEmbeddedDocuments("Item", [megavolt()], { keepId: true });
  await wait();
  assert.equal(dialogs.length, 1, "a player who said no is not asked again for every feat");

  await game.settings.set(MODULE_ID, "autoRetool", false);
  Hooks.callAll("createActor", actor, {}, "gm");
  await wait();
  assert.equal(dialogs.length, 1);
});
