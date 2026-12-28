import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { CATALOG } from "../scripts/core/catalog.js";
import { aidPreparedEffect } from "../scripts/core/effects.js";
import { getCharge, getRound, snapshot, undo } from "../scripts/core/state.js";
import { isOverdriveCheck, readCheck, reapplyReroll, rollOverdriveCheck } from "../scripts/flow/overdrive.js";
import { MODULE_ID, installFoundry, makeActor, makeCombat, postCheck } from "./helpers/foundry.js";

let world;
beforeEach(() => (world = installFoundry()));

/** An inventor whose turn it is, and the results of their next checks. */
function setup(outcomes, data = {}) {
  const actor = makeActor({ level: 5, ...data });
  makeCombat([actor]);
  actor.skills.crafting.outcomes.push(...outcomes);
  return actor;
}
const charge = (actor) => getCharge(actor).value;

describe("rollOverdriveCheck", () => {
  test("a success gains one Charge and uses the round's action", async () => {
    const actor = setup(["success"]);
    assert.deepEqual(await rollOverdriveCheck(actor), { outcome: "success", gained: 1, crit: false });
    assert.equal(charge(actor), 1);
    assert.equal(getRound(actor).remaining, 0);
    assert.equal(await rollOverdriveCheck(actor), null, "no action left");
    assert.equal(actor.skills.crafting.calls.length, 1);
  });

  test("checks at the same moment count the actions of the round one after another", async () => {
    const actor = setup(["success", "success"]);
    const both = await Promise.all([rollOverdriveCheck(actor), rollOverdriveCheck(actor, { entry: CATALOG.charge })]);
    assert.deepEqual(both.map((result) => result?.gained), [1, undefined]);
    assert.deepEqual([charge(actor), getRound(actor).used], [1, 1]);

    const lucky = setup(["criticalSuccess", "success"], { id: "lucky" });
    await Promise.all([rollOverdriveCheck(lucky), rollOverdriveCheck(lucky)]);
    assert.equal(getRound(lucky).used, 2);
  });

  test("a failure gains nothing but still uses the action", async () => {
    const actor = setup(["criticalFailure"]);
    assert.equal((await rollOverdriveCheck(actor)).gained, 0);
    assert.equal(getRound(actor).remaining, 0);
  });

  test("a closed dialog changes nothing", async () => {
    const actor = setup([null]);
    assert.equal(await rollOverdriveCheck(actor), null);
    assert.equal(getRound(actor).used, 0);
    assert.deepEqual(world.notifications, []);
  });

  test("a critical success gives one more action, only once per round", async () => {
    const actor = setup(["criticalSuccess", "criticalSuccess"]);
    assert.equal((await rollOverdriveCheck(actor)).crit, true);
    assert.equal(getRound(actor).remaining, 1);
    assert.equal(actor.getFlag(MODULE_ID, "lastCheck").crit, true);
    await rollOverdriveCheck(actor);
    assert.equal(getRound(actor).remaining, 0);
    assert.equal(actor.getFlag(MODULE_ID, "lastCheck").crit, false);
  });

  test("the Charge feat gains up to three and never gives another action", async () => {
    const actor = setup(["criticalSuccess"]);
    assert.equal((await rollOverdriveCheck(actor, { entry: CATALOG.charge })).gained, 3);
    assert.equal(getRound(actor).remaining, 0);
  });

  test("gains stop at the maximum", async () => {
    const actor = setup(["success"], { charge: 3 });
    assert.equal((await rollOverdriveCheck(actor)).gained, 0);
  });

  test("outside an encounter the check is rolled without gaining Charge", async () => {
    const actor = makeActor();
    assert.deepEqual(await rollOverdriveCheck(actor), { outcome: "success", gained: 0, crit: false });
    assert.equal(charge(actor), 0);
    assert.deepEqual(world.notifications, [{ type: "info", message: "CLANKERY.Console.OutOfCombat" }]);
  });

  test("the check uses the standard DC, the given modifiers and options for rule elements", async () => {
    const actor = setup(["success"], { items: [{ type: "action", slug: "kinetic-strike", id: "own" }] });
    const item = actor.items.get("own");
    await rollOverdriveCheck(actor, { entry: CATALOG["kinetic-strike"], modifiers: [{ slug: "tools", modifier: 1, type: "item" }], item });
    const [args] = actor.skills.crafting.calls;
    assert.equal(args.dc.value, 20);
    assert.equal(args.item, item);
    assert.ok(args.modifiers[0] instanceof game.pf2e.Modifier);
    assert.deepEqual(args.extraRollOptions, ["clankery:overdrive-check", "clankery:source:kinetic-strike"]);
  });

  test("an item of a compendium is not passed on, and Proficiency Without Level lowers the DC", async () => {
    world = installFoundry({ pwol: true });
    const actor = setup(["success"]);
    await rollOverdriveCheck(actor, { item: { actor: null } });
    const [args] = actor.skills.crafting.calls;
    assert.equal(args.item, null);
    assert.equal(args.dc.value, 15);
  });
});

describe("messages and rerolls", () => {
  /** Posts the message of a Hero Point for the last check, with a new outcome. */
  const reroll = (actor, outcome) => {
    const { identifier, options } = world.messages.contents.at(-1).flags.pf2e.context;
    return postCheck(actor, { identifier, options, outcome, isReroll: true });
  };

  test("other checks are ignored", async () => {
    const actor = setup([]);
    const message = await postCheck(actor, { identifier: "something", outcome: "success" });
    assert.equal(isOverdriveCheck(message), false);
    assert.equal(readCheck(message), null);
    await reapplyReroll(message);
    assert.equal(charge(actor), 0);
  });

  test("a check message tells its action and what it will gain", async () => {
    const actor = setup(["success"]);
    let read;
    Hooks.on("createChatMessage", (message) => (read = readCheck(message)));
    await rollOverdriveCheck(actor, { entry: CATALOG["fiddling-movement"] });
    assert.deepEqual(read, { actor, outcome: "success", gained: 1, sourceId: "fiddling-movement" });
  });

  for (const [first, second, final, remaining] of [
    ["failure", "success", 1, 0],
    ["failure", "criticalSuccess", 1, 1],
    ["success", "criticalSuccess", 1, 1],
    ["success", "failure", 0, 0],
    ["criticalSuccess", "success", 1, 0],
    ["success", "success", 1, 0],
  ]) {
    test(`reroll from ${first} to ${second}`, async () => {
      const actor = setup([first]);
      await rollOverdriveCheck(actor);
      const message = await reroll(actor, second);
      await reapplyReroll(message);
      assert.equal(charge(actor), final);
      assert.equal(getRound(actor).used, 1);
      assert.equal(getRound(actor).remaining, remaining);
      await reapplyReroll(message);
      assert.equal(charge(actor), final, "applied only once");
    });
  }

  test("a reroll of the Charge feat applies the difference", async () => {
    const actor = setup(["failure"]);
    await rollOverdriveCheck(actor, { entry: CATALOG.charge });
    const message = await reroll(actor, "criticalSuccess");
    assert.equal(readCheck(message).gained, 2);
    await reapplyReroll(message);
    assert.equal(charge(actor), 3);
    assert.equal(getRound(actor).crit, false);
  });

  test("a Charge that did not fit is not taken away", async () => {
    const actor = setup(["success"], { charge: 3 });
    await rollOverdriveCheck(actor);
    await reapplyReroll(await reroll(actor, "failure"));
    assert.equal(charge(actor), 3);
  });

  test("only the last check can be replaced", async () => {
    const actor = setup(["criticalSuccess", "success"], { feats: ["legendary-overdrive"] });
    await rollOverdriveCheck(actor);
    const old = await reroll(actor, "failure");
    await rollOverdriveCheck(actor);
    assert.equal(readCheck(old), null);
    await reapplyReroll(old);
    assert.equal(charge(actor), 2);
  });

  test("a late reroll gives no extra action to a later round", async () => {
    const actor = setup(["success"]);
    await rollOverdriveCheck(actor);
    await game.combat.setTurn(game.combat.round + 1, game.combat.turn);
    await reapplyReroll(await reroll(actor, "criticalSuccess"));
    assert.deepEqual([getRound(actor).crit, getRound(actor).remaining], [false, 1]);
  });

  test("a check that was undone cannot be replaced", async () => {
    const actor = setup(["success"], { charge: 1 });
    await snapshot(actor, "Fiddling Movement");
    await rollOverdriveCheck(actor);
    await undo(actor);
    await reapplyReroll(await reroll(actor, "failure"));
    assert.equal(charge(actor), 1);
  });

  test("a reroll updates the bonus of a prepared Aid", async () => {
    const actor = setup(["success"]);
    await rollOverdriveCheck(actor, { entry: CATALOG["assistive-gadgets"] });
    const [effect] = await actor.createEmbeddedDocuments("Item", [aidPreparedEffect({ allyName: "Ana", allyUuid: "Actor.ana", crit: false })]);
    await reapplyReroll(await reroll(actor, "criticalSuccess"));
    assert.equal(effect.getFlag(MODULE_ID, "crit"), true);
  });
});
