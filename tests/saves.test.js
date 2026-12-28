import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { MODULE_ID } from "../scripts/constants.js";
import { register as registerGM } from "../scripts/core/gm.js";
import { installFoundry, makeActor, makeToken, postCheck, settle, stubModules } from "./helpers/foundry.js";

const actions = {};
stubModules({ "scripts/ui/card.js": { registerCardAction: (name, handler) => (actions[name] = handler) } });
const { claim, consequenceList, register } = await import("../scripts/flow/saves.js");

const USERS = [
  { id: "gm", name: "GM", isGM: true, active: true },
  { id: "player", name: "Player", active: true },
  { id: "friend", name: "Friend", active: true },
];
const SHIFT = { shiftKey: true };
let world, inventor, contexts;

function start(options = {}) {
  world = installFoundry({ users: USERS, userId: "player", ...options });
  Object.assign(CONFIG.PF2E, {
    saves: { fortitude: "PF2E.SavesFortitude", reflex: "PF2E.SavesReflex" },
    conditionTypes: { "off-guard": "PF2E.ConditionTypeOffGuard", slowed: "PF2E.ConditionTypeSlowed" },
  });
  for (const user of game.users) user.settings = { showCheckDialogs: true };
  contexts = [];
  registerGM();
  register();
  Hooks.callAll("init");
  inventor = makeActor({ id: "inventor", owner: "player" });
}
beforeEach(() => start());

function makeTarget(id, { owner = [], alliance = "opposition", ...data } = {}) {
  const actor = makeActor({
    id, name: id, type: "npc", charge: null, class: null, alliance, owner, ...data,
    getContextualClone(options) {
      contexts.push(options);
      return { getSelfRollOptions: () => [`self:trait:${id}`], applyDamage: (args) => this.applyDamage(args) };
    },
  });
  return makeToken(actor, { id }).document;
}

/** A card with save rows, and the damage roll that belongs to it. */
async function makeCard(targets, { entryId = "explode", statistic = "reflex", basic = true, spent = 2, damage = basic } = {}) {
  const speaker = { actor: inventor.id };
  const saves = { statistic, basic, dc: 25, entryId, spent, targets: targets.map((token) => token.uuid), results: {}, sourceUuid: inventor.uuid };
  const card = await ChatMessage.create({
    speaker,
    flags: { [MODULE_ID]: { card: true, actorUuid: inventor.uuid, entryId, spent, held: 3, buttons: [], saves, done: [] } },
  });
  if (damage) {
    await ChatMessage.create({
      speaker,
      rolls: [{ total: 20, alter: (multiplier) => ({ total: 20 * multiplier }) }],
      flags: {
        pf2e: { context: { options: ["area-damage", "item:trait:fire", "self:trait:human", "target:trait:orc"] } },
        [MODULE_ID]: { cardId: card.id, actorUuid: inventor.uuid, entryId, spent },
      },
    });
  }
  return card;
}

const flags = (card) => card.flags[MODULE_ID];
const resultOf = (card, token) => foundry.utils.getProperty(flags(card).saves.results, token.uuid);
const click = (action, card, token, event = { shiftKey: false }) =>
  actions[action]({ message: card, data: { target: token?.uuid }, actor: inventor, event });
const warnings = () => world.notifications.map(({ message }) => message.split(" ")[0]);
/** The hook runs on every client. In the mock it only runs where the message was made. */
async function tellEveryone(message) {
  const sender = game.user;
  for (const { id } of USERS.filter(({ id }) => id !== sender.id)) {
    world.asUser(id);
    Hooks.callAll("createChatMessage", message);
    await settle();
  }
  world.asUser(sender.id);
}
async function setResult(card, token, outcome) {
  world.asUser("gm");
  await postCheck(token.actor, { identifier: `${MODULE_ID}.save.${card.id}.${token.uuid}`, outcome, rolls: [{ total: 17 }] });
  await settle();
}

describe("rolling", () => {
  test("rolls the right save with the options of the area", async () => {
    world.asUser("gm");
    const orc = makeTarget("orc");
    const card = await makeCard([orc]);
    orc.actor.saves.reflex.outcomes.push("failure");
    await click("roll-save", card, orc);
    await settle();
    const [args] = orc.actor.saves.reflex.calls;
    assert.equal(args.dc.value, 25);
    assert.equal(args.skipDialog, false);
    assert.equal(args.origin, inventor);
    for (const option of ["fire", "item:trait:unstable", "area-effect", "damaging-effect", "origin:action:slug:explode"]) {
      assert.ok(args.extraRollOptions.includes(option), option);
    }
    assert.deepEqual(resultOf(card, orc), { outcome: "failure", total: 20 });

    await click("roll-save", card, orc);
    assert.equal(orc.actor.saves.reflex.calls.length, 1, "one save per target");
  });

  test("Shift skips the dialog and a closed dialog records nothing", async () => {
    world.asUser("gm");
    const orc = makeTarget("orc");
    const card = await makeCard([orc]);
    orc.actor.saves.reflex.outcomes.push(null);
    await click("roll-save", card, orc, SHIFT);
    await settle();
    assert.equal(orc.actor.saves.reflex.calls[0].skipDialog, true);
    assert.equal(resultOf(card, orc), undefined);
  });

  test("only owners roll, and a target without that save gets a warning", async () => {
    const orc = makeTarget("orc");
    const card = await makeCard([orc]);
    await click("roll-save", card, orc);
    assert.equal(orc.actor.saves.reflex.calls.length, 0);
    world.asUser("gm");
    delete orc.actor.saves.reflex;
    await click("roll-save", card, orc);
    assert.deepEqual(warnings(), ["CLANKERY.Area.NoSave"]);
  });

  test("a save of another player is recorded once, by the GM", async () => {
    const ally = makeTarget("ally", { owner: "friend" });
    const card = await makeCard([ally]);
    world.asUser("friend");
    await click("roll-save", card, ally);
    await settle();
    assert.equal(resultOf(card, ally), undefined, "the friend may not write the card");
    await tellEveryone(game.messages.contents.at(-1));
    assert.equal(resultOf(card, ally).outcome, "success");
    const writes = world.hookLog.filter(([hook, document]) => hook === "updateChatMessage" && document === card);
    assert.equal(writes.length, 1);
  });

  test("without a GM the author of the card keeps the results", async () => {
    game.users.get("gm").active = false;
    const ally = makeTarget("ally", { owner: "player" });
    const card = await makeCard([ally]);
    await click("roll-save", card, ally);
    await settle();
    assert.equal(resultOf(card, ally).outcome, "success");
  });

  test("ignores results for targets that the roller does not own or that are not on the card", async () => {
    const [orc, goblin] = [makeTarget("orc"), makeTarget("goblin", { owner: "friend" })];
    const card = await makeCard([orc]);
    world.asUser("friend");
    for (const token of [orc, goblin]) {
      const identifier = `${MODULE_ID}.save.${card.id}.${token.uuid}`;
      await tellEveryone(await postCheck(token.actor, { identifier, outcome: "criticalSuccess", rolls: [{ total: 40 }] }));
    }
    assert.deepEqual(flags(card).saves.results, {});
  });

  test("a Hero Point replaces the result, another roll does not", async () => {
    world.asUser("gm");
    const orc = makeTarget("orc");
    const card = await makeCard([orc]);
    const identifier = `${MODULE_ID}.save.${card.id}.${orc.uuid}`;
    await setResult(card, orc, "failure");
    await setResult(card, orc, "criticalFailure");
    assert.equal(resultOf(card, orc).outcome, "failure");
    await postCheck(orc.actor, { identifier, outcome: "success", isReroll: true, rolls: [{ total: 30 }] });
    await settle();
    assert.deepEqual(resultOf(card, orc), { outcome: "success", total: 30 });
  });

  test("roll all leaves the player characters for a second click", async () => {
    world.asUser("gm");
    const [orc, goblin, ally] = [makeTarget("orc"), makeTarget("goblin"), makeTarget("ally", { owner: "friend" })];
    const card = await makeCard([orc, goblin, ally]);
    const rolled = () => [orc, goblin, ally].map((token) => token.actor.saves.reflex.calls.length);
    await actions["roll-all-saves"]({ message: card });
    await settle();
    assert.deepEqual(rolled(), [1, 1, 0]);
    assert.equal(orc.actor.saves.reflex.calls[0].skipDialog, true);
    await actions["roll-all-saves"]({ message: card });
    assert.deepEqual(rolled(), [1, 1, 1]);
  });
});

describe("applying", () => {
  for (const [outcome, total] of [["success", 10], ["failure", 20], ["criticalFailure", 40]]) {
    test(`basic save: ${outcome}`, async () => {
      const orc = makeTarget("orc");
      const card = await makeCard([orc]);
      await setResult(card, orc, outcome);
      await click("apply-damage", card, orc);
      const [args] = orc.actor.damageApplied;
      assert.equal(args.damage.total, total);
      assert.equal(args.token, orc);
      assert.deepEqual([...args.rollOptions].sort(), ["area-damage", "item:trait:fire", "origin:enemy", "origin:trait:human", "self:trait:orc"]);
      assert.deepEqual(contexts, [["origin:trait:human", "origin:enemy"]]);
      assert.deepEqual(flags(card).done, [`apply-damage:${orc.uuid}`]);
    });
  }

  test("a critical success takes nothing and still counts as applied", async () => {
    const orc = makeTarget("orc");
    const card = await makeCard([orc]);
    await setResult(card, orc, "criticalSuccess");
    await click("apply-damage", card, orc);
    assert.equal(orc.actor.damageApplied.length, 0);
    assert.equal(flags(card).done.length, 1);
  });

  test("two clicks at the same moment apply once", async () => {
    const ally = makeTarget("ally", { owner: "friend" });
    const card = await makeCard([ally]);
    await setResult(card, ally, "failure");
    const clicks = ["gm", "friend"].map((id) => world.onClientOf(id, () => click("apply-damage", card, ally)));
    await Promise.all(clicks);
    await click("apply-damage", card, ally);
    assert.equal(ally.actor.damageApplied.length, 1);
  });

  test("needs a result, the damage roll and the ownership of the target", async () => {
    world.asUser("gm");
    const orc = makeTarget("orc");
    const card = await makeCard([orc], { damage: false });
    await click("apply-damage", card, orc);
    assert.deepEqual(warnings(), []);
    await setResult(card, orc, "failure");
    await click("apply-damage", card, orc);
    assert.deepEqual(warnings(), ["CLANKERY.Area.NoDamageRoll"]);
    world.asUser("friend");
    await click("apply-damage", card, orc);
    assert.deepEqual(flags(card).done, []);
    assert.equal(orc.actor.damageApplied.length, 0);
  });

  test("Oil Fire: persistent fire and the end of the grab, no damage roll", async () => {
    const orc = makeTarget("orc", { items: [{ type: "condition", slug: "grabbed" }] });
    const card = await makeCard([orc], { entryId: "oil-fire", basic: false });
    await setResult(card, orc, "success");
    await click("apply-damage", card, orc);
    assert.equal(orc.actor.hasCondition("grabbed"), false);
    const { formula, damageType } = orc.actor.getCondition("persistent-damage").system.persistent;
    assert.deepEqual([formula, damageType], ["2", "fire"]);
    assert.equal(orc.actor.damageApplied.length, 0);
  });

  test("Deep Freeze leaves its riders", async () => {
    const orc = makeTarget("orc");
    const card = await makeCard([orc], { entryId: "deep-freeze" });
    await setResult(card, orc, "criticalFailure");
    await click("apply-damage", card, orc);
    assert.deepEqual(orc.actor.itemTypes.effect.map((effect) => effect.flags[MODULE_ID].effect), ["speed-penalty", "condition"]);
  });
});

describe("claims", () => {
  test("only the owner of the card may claim a step of it", async () => {
    const card = await makeCard([]);
    world.asUser("friend");
    assert.equal(await claim(card, "bleed-check"), false);
    world.asUser("player");
    assert.equal(await claim(card, "bleed-check"), true);
    assert.equal(await claim(card, "bleed-check"), false);
  });

  test("warns when nobody can record it", async () => {
    const card = await makeCard([]);
    for (const id of ["gm", "player"]) game.users.get(id).active = false;
    world.asUser("friend");
    assert.equal(await claim(card, "bleed-check"), false);
    assert.deepEqual(warnings(), ["CLANKERY.GM.None"]);
  });
});

describe("targets", () => {
  test("adds the present targets to the card", async () => {
    const [orc, goblin] = [makeTarget("orc"), makeTarget("goblin")];
    const card = await makeCard([orc]);
    await click("use-targets", card);
    assert.deepEqual(warnings(), ["CLANKERY.Area.NoTargets"]);
    game.user.targets = new Set([orc.object, goblin.object]);
    await click("use-targets", card);
    assert.deepEqual(flags(card).saves.targets, [orc.uuid, goblin.uuid]);
  });

  test("someone who does not own the inventor cannot add any", async () => {
    const orc = makeTarget("orc");
    const card = await makeCard([]);
    world.asUser("friend");
    game.user.targets = new Set([orc.object]);
    await click("use-targets", card);
    assert.deepEqual(flags(card).saves.targets, []);
  });
});

describe("Toolbelt", () => {
  test("applies the riders and replaces them after a reroll", async () => {
    world.asUser("gm");
    const orc = makeTarget("orc");
    await makeCard([], { entryId: "deep-freeze" });
    const message = game.messages.contents.at(-1);
    const names = () => orc.actor.itemTypes.effect.map((effect) => effect.flags[MODULE_ID].effect);
    const save = (hook, success) => {
      Hooks.callAll(`pf2e-toolbelt.${hook}`, { message, target: orc, data: { success, value: 12 } });
      return settle();
    };
    await save("rollSave", "criticalFailure");
    assert.deepEqual(names(), ["speed-penalty", "condition"]);
    await save("rerollSave", "failure");
    assert.deepEqual(names(), ["speed-penalty"]);
    await save("rerollSave", "criticalSuccess");
    assert.deepEqual(names(), []);
    assert.equal(orc.actor.damageApplied.length, 0);
  });
});

test("consequenceList describes each degree of success", () => {
  assert.equal(consequenceList("explode", 3), "");
  const oil = consequenceList("oil-fire", 2);
  assert.match(oil, /criticalSuccess:<\/strong> CLANKERY\.Area\.EndGrab<\/li>/);
  assert.match(oil, /@Damage\[\(8\)\[persistent,fire\]\]/);
  assert.match(consequenceList("deep-freeze", 1), /ConditionRound {"name":"PF2E.ConditionTypeSlowed 1"}/);
});
