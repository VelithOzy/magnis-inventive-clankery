import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { CHARGE_SLUG, HOOKS, MODULE_ID } from "../scripts/constants.js";
import { allyOverdriveEffect, conditionEffect, electrifyEffect, megatonEffect, quickenedEffect } from "../scripts/core/effects.js";
import { register } from "../scripts/core/lifecycle.js";
import { getCharge, getRound, modifyCharge, openLoan, openLoans, remember, setCharge, snapshot, undo, useOverdriveSlot } from "../scripts/core/state.js";
import { rollOverdriveCheck } from "../scripts/flow/overdrive.js";
import { installFoundry, makeActor, makeCombat, postCheck, settle } from "./helpers/foundry.js";

const TURN_PROMPT = `${MODULE_ID}.turnPrompt`;
let world;
function start(options) {
  world = installFoundry(options);
  register();
}
beforeEach(() => start());

const charge = (actor) => getCharge(actor).value;
const kinds = (actor) => actor.itemTypes.effect.map((effect) => effect.flags[MODULE_ID].effect).sort();
const overdrive = (actor) => actor.itemTypes.effect.find((effect) => effect.flags[MODULE_ID].effect === "overdrive");
const add = async (actor, ...sources) => {
  const items = await actor.createEmbeddedDocuments("Item", sources);
  await settle();
  return items;
};
/** What a use of Overdrive Ally or Shared Overdrive leaves: an open loan and one effect for each ally. */
const lend = async (actor, value, allies, { shared = false } = {}) => {
  const id = foundry.utils.randomID();
  await openLoan(actor, { id, entryId: shared ? "shared-overdrive" : "overdrive-ally", spent: value });
  const source = allyOverdriveEffect({ value, shared, originUuid: actor.uuid, loan: id });
  return Promise.all(allies.map(async (ally) => (await add(ally, source))[0]));
};
const bystander = (name = "Wolf") => makeActor({ name, charge: null, class: null });
const enemy = () => makeActor({ name: "Enemy", type: "npc", charge: null, class: null, alliance: "opposition" });
/** An encounter where the enemy acts first, then the inventor. */
async function fight(inventor, ...others) {
  const combat = makeCombat([enemy(), inventor, ...others], { round: 0 });
  await combat.setTurn(1, 0);
  await settle();
  return combat;
}

describe("encounters", () => {
  test("start at 0 Charge, only once", async () => {
    const actor = makeActor({ level: 5, charge: 2 });
    const combat = await fight(actor);
    assert.equal(charge(actor), 0);
    await modifyCharge(actor, 2);
    await combat.setTurn(2, 0);
    await settle();
    assert.equal(charge(actor), 2);
  });

  test("a reroll of a check from the encounter before changes nothing", async () => {
    const actor = makeActor({ level: 5 });
    const first = await fight(actor);
    actor.skills.crafting.outcomes.push("failure");
    await rollOverdriveCheck(actor);
    await first.delete();
    await settle();
    assert.equal(actor.getFlag(MODULE_ID, "lastCheck"), null);
  });

  test("a late joiner also starts at 0", async () => {
    const combat = await fight(makeActor());
    const late = makeActor({ charge: 2 });
    combat.addCombatant(late, 1);
    await settle();
    assert.equal(charge(late), 0);
  });

  test("joining before it starts changes nothing", async () => {
    const actor = makeActor({ charge: 2 });
    makeCombat([], { round: 0 }).addCombatant(actor, 1);
    await settle();
    assert.equal(charge(actor), 2);
  });

  test("the end clears Charge, flags and effects of the encounter", async () => {
    const actor = makeActor({ level: 5 });
    const ally = makeActor({ name: "Ally", charge: null });
    const combat = await fight(actor, ally);
    await modifyCharge(actor, 3);
    await useOverdriveSlot(actor);
    await add(actor, electrifyEffect({ spent: 1 }), quickenedEffect({ kind: "clockwork-celerity" }));
    await lend(actor, 3, [ally], { shared: true });
    await combat.delete();
    await settle();
    assert.equal(charge(actor), 0);
    assert.deepEqual(kinds(actor), ["electrify-armor"], "one minute may outlast the encounter");
    assert.deepEqual(kinds(ally), []);
    assert.equal(actor.getFlag(MODULE_ID, "combat"), null);
    assert.equal(actor.getFlag(MODULE_ID, "round"), null);
  });

  test("leaving it counts as its end, for that actor only", async () => {
    const [actor, other] = [makeActor(), makeActor()];
    const combat = await fight(actor, other);
    await modifyCharge(actor, 1);
    await modifyCharge(other, 1);
    await combat.deleteCombatant(actor);
    await settle();
    assert.deepEqual([charge(actor), charge(other)], [0, 1]);
  });

  test("with an older encounter still open, the new one starts at 0 and its end counts", async () => {
    const actor = makeActor({ level: 5 });
    const old = await fight(actor);
    await modifyCharge(actor, 1);
    const combat = await fight(actor);
    assert.equal(charge(actor), 0);
    await modifyCharge(actor, 2);
    await useOverdriveSlot(actor);
    await combat.setTurn(2, 1);
    await settle();
    assert.equal(getRound(actor).remaining, 1);
    await old.delete();
    await settle();
    assert.equal(charge(actor), 2, "the old one does not matter any more");

    const other = await fight(makeActor());
    other.addCombatant(actor, 1);
    await settle();
    await modifyCharge(actor, 2);
    await other.delete();
    await settle();
    assert.equal(charge(actor), 0, "although the encounter before it is still open");
  });

  test("two encounters that both advance do not reset the Charge again and again", async () => {
    const actor = makeActor({ level: 5 });
    const [first, second] = [await fight(actor), await fight(actor)];
    await modifyCharge(actor, 3);
    for (const [combat, round, turn] of [[first, 2, 0], [first, 2, 1], [second, 2, 0], [second, 2, 1], [first, 3, 1]]) {
      await combat.setTurn(round, turn);
      await settle();
      assert.equal(charge(actor), 3);
    }
    assert.equal(actor.getFlag(MODULE_ID, "combat"), second.id);
  });

  test("only the responsible client reacts", async () => {
    const actor = makeActor({ charge: 2, owner: "player" });
    world.asUser("player");
    await fight(actor);
    assert.equal(charge(actor), 2);
  });

  test("without a GM the player's client reacts", async () => {
    start({ users: [{ id: "gm", isGM: true, active: false }, { id: "player" }], userId: "player" });
    const actor = makeActor({ charge: 2, owner: "player" });
    await fight(actor);
    assert.equal(charge(actor), 0);
  });
});

describe("turn start", () => {
  test("asks the player once, on their client", async () => {
    const actor = makeActor({ owner: "player" });
    const combat = await fight(actor);
    assert.equal(world.fired(TURN_PROMPT), 0);
    await combat.setTurn(1, 1);
    await settle();
    assert.equal(world.fired(TURN_PROMPT), 0, "this is the GM's client");
    const { turn } = actor.flags[MODULE_ID];
    world.asUser("player");
    Hooks.callAll("updateActor", actor, { flags: { [MODULE_ID]: { turn } } }, {}, "gm");
    assert.equal(world.fired(TURN_PROMPT), 1);
  });

  test("asks the GM when no player owns the inventor, unless prompts are off", async () => {
    const actor = makeActor();
    const combat = await fight(actor);
    await combat.setTurn(1, 1);
    await settle();
    assert.equal(world.fired(TURN_PROMPT), 1);
    await combat.setTurn(1, 0);
    await combat.setTurn(1, 1);
    await settle();
    assert.equal(world.fired(TURN_PROMPT), 1, "going back and forth does not ask again");
    await game.settings.set(MODULE_ID, "turnPrompts", false);
    await combat.setTurn(2, 1);
    await settle();
    assert.equal(world.fired(TURN_PROMPT), 1);
  });

  test("the round counter starts again", async () => {
    const actor = makeActor();
    const combat = await fight(actor);
    await combat.setTurn(1, 1);
    await useOverdriveSlot(actor);
    await combat.setTurn(2, 0);
    assert.equal(getRound(actor).remaining, 0);
    await combat.setTurn(2, 1);
    assert.equal(getRound(actor).remaining, 1);
  });

  test("Charge arrives before the prompt: refund first, then the shared hit", async () => {
    const actor = makeActor({ level: 15 });
    const ally = makeActor({ name: "Ally", charge: null });
    const combat = await fight(actor, ally);
    const [loan] = await lend(actor, 3, [ally]);
    await actor.setFlag(MODULE_ID, "sharedHit", true);
    const seen = [];
    Hooks.on(TURN_PROMPT, () => seen.push(charge(actor)));

    loan.expired = true;
    await combat.setTurn(2, 1);
    await settle();
    assert.deepEqual(seen, [], "waits for the system to delete the expired effect");
    await loan.delete();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(seen, [3]);
    assert.equal(actor.getFlag(MODULE_ID, "sharedHit"), false);
  });
});

describe("Charge lent to allies", () => {
  test("comes back except one when the effect ends, up to the maximum", async () => {
    const actor = makeActor({ level: 3 });
    const ally = makeActor({ name: "Ally", charge: null });
    await fight(actor, ally);
    const [first] = await lend(actor, 3, [ally]);
    await first.delete();
    await settle();
    assert.equal(charge(actor), 2);
    const [second] = await lend(actor, 3, [ally]);
    await second.delete();
    await settle();
    assert.equal(charge(actor), 3);
  });

  test("nothing comes back after the encounter or from a single Charge", async () => {
    const actor = makeActor();
    const ally = makeActor({ name: "Ally", charge: null });
    const [loan] = await lend(actor, 2, [ally]);
    await loan.delete();
    await fight(actor, ally);
    const [single] = await lend(actor, 1, [ally]);
    await single.delete();
    await settle();
    assert.equal(charge(actor), 0);
  });

  test("the module ends expired loans when the system does not, also outside the initiative", async () => {
    const actor = makeActor({ level: 3 });
    const wolf = bystander();
    const combat = await fight(actor);
    const [loan] = await lend(actor, 3, [wolf]);
    loan.expired = true;
    await combat.setTurn(1, 1);
    await settle();
    assert.deepEqual(kinds(wolf), ["ally-overdrive"], "the system does it");
    game.pf2e.settings.automation.removeEffects = false;
    await combat.setTurn(2, 0);
    await settle();
    assert.deepEqual(kinds(wolf), []);
    assert.equal(charge(actor), 2);
  });

  test("one use for several allies comes back once, when the last of them loses it", async () => {
    const actor = makeActor({ level: 20 });
    const allies = ["Amiri", "Ezren", "Kyra"].map(bystander);
    const combat = await fight(actor, ...allies);
    const loans = await lend(actor, 5, allies, { shared: true });
    await combat.deleteCombatant(allies[0]);
    await loans[1].delete();
    await settle();
    assert.deepEqual([charge(actor), kinds(allies[2])], [0, ["ally-overdrive"]]);
    await loans[2].delete();
    await settle();
    assert.equal(charge(actor), 4);
  });

  for (const [event, end] of [
    ["the encounter", (combat) => combat.delete()],
    ["the inventor's part in it", (combat, actor) => combat.deleteCombatant(actor)],
    ["the day", (_combat, actor) => Hooks.callAll("pf2e.restForTheNight", actor)],
  ]) {
    test(`the end of ${event} ends it for allies outside the initiative too, without a refund`, async () => {
      const actor = makeActor({ level: 20 });
      const [wolf, eidolon] = [bystander(), bystander("Eidolon")];
      game.actors.delete(eidolon.id);
      canvas.tokens.placeables.push({ actor: eidolon });
      const combat = await fight(actor);
      await lend(actor, 3, [wolf, eidolon], { shared: true });
      const [other] = await lend(makeActor({ name: "Another inventor" }), 2, [wolf]);
      await end(combat, actor);
      await settle();
      assert.deepEqual([kinds(eidolon), wolf.itemTypes.effect], [[], [other]]);
      assert.deepEqual([charge(actor), openLoans(actor)], [0, []]);
    });
  }

  test("an undo ends the loan of the action, and nothing comes back twice", async () => {
    const actor = makeActor({ level: 7 });
    const [wolf, bear] = [bystander(), bystander("Bear")];
    await fight(actor);
    await setCharge(actor, 4);
    await lend(actor, 2, [bear]);
    await snapshot(actor, "Overdrive Ally");
    await modifyCharge(actor, -3);
    await lend(actor, 3, [wolf]);
    await undo(actor);
    await settle();
    assert.deepEqual([charge(actor), kinds(wolf), kinds(bear)], [4, [], ["ally-overdrive"]]);
  });

  test("without a GM each player ends the effects of their own characters", async () => {
    start({ users: [{ id: "player" }, { id: "friend" }], userId: "player" });
    const actor = makeActor({ level: 5, owner: "player" });
    const [mine, theirs] = ["player", "friend"].map((owner) => makeActor({ name: owner, charge: null, owner }));
    await fight(actor);
    const id = foundry.utils.randomID();
    await openLoan(actor, { id, entryId: "shared-overdrive", spent: 2 });
    const source = allyOverdriveEffect({ value: 2, shared: true, originUuid: actor.uuid, loan: id });
    await add(mine, source);
    await world.onClientOf("friend", () => add(theirs, source));
    await actor.setFlag(MODULE_ID, "loans", null);
    await settle();
    assert.deepEqual([kinds(mine), kinds(theirs)], [[], ["ally-overdrive"]]);
    world.onClientOf("friend", () => Hooks.callAll("updateActor", actor, { flags: { [MODULE_ID]: { loans: null } } }, {}, "player"));
    await settle();
    assert.deepEqual(kinds(theirs), []);
  });

  test("a boosted Strike of a sharing ally is remembered", async () => {
    const actor = makeActor();
    const ally = makeActor({ name: "Ally", charge: null });
    await fight(actor, ally);
    const damage = (sourceType) => {
      const context = { type: "damage-roll", sourceType };
      return ChatMessage.create({ speaker: { actor: ally.id }, flags: { pf2e: { context } } });
    };
    const [once] = await lend(actor, 1, [ally]);
    await damage("attack");
    assert.ok(!actor.getFlag(MODULE_ID, "sharedHit"), "only Shared Overdrive gives it");
    await once.delete();
    await lend(actor, 1, [ally], { shared: true });
    await damage("save");
    assert.ok(!actor.getFlag(MODULE_ID, "sharedHit"));
    await damage("attack");
    assert.equal(actor.getFlag(MODULE_ID, "sharedHit"), true);
  });
});

describe("Charge on critical hits", () => {
  const post = (actor, context, origin, data) =>
    ChatMessage.create({ speaker: { actor: actor.id }, ...data, flags: { pf2e: { context, ...(origin && { origin }) } } });
  const from = (weapon, type = "weapon") => ({ type, uuid: `Item.${weapon}` });
  const attack = (actor, outcome = "criticalSuccess", { weapon = "hammer", ...data } = {}) =>
    post(actor, { type: "attack-roll", outcome }, from(weapon), data);
  const damage = async (actor, { outcome = "criticalSuccess", type = "weapon", sourceType = "attack", weapon = "hammer" } = {}) => {
    await post(actor, { type: "damage-roll", sourceType, outcome }, type && from(weapon, type));
    await settle();
  };

  test("comes after the damage roll, once for each attack", async () => {
    const actor = makeActor({ level: 15 });
    await fight(actor);
    await attack(actor);
    await settle();
    assert.equal(charge(actor), 0, "not before the damage");
    await damage(actor);
    assert.equal(charge(actor), 1);
    await damage(actor);
    assert.equal(charge(actor), 1, "the same attack again");
    await attack(actor);
    await attack(actor, null);
    await damage(actor);
    await damage(actor);
    assert.equal(charge(actor), 3, "two attacks before their damage, one of them without a target");
  });

  test("needs a critical hit with a Strike", async () => {
    const actor = makeActor();
    await fight(actor);
    await attack(actor, "success");
    await damage(actor, { outcome: "success" });
    await attack(actor);
    for (const type of ["spell", "feat", null]) await damage(actor, { type });
    await damage(actor, { sourceType: "save" });
    assert.equal(charge(actor), 0);
    await damage(actor, { type: "melee" });
    assert.equal(charge(actor), 1);
  });

  test("rolling the damage again does not count an attack that came to nothing", async () => {
    const actor = makeActor({ level: 15 });
    await attack(actor, "criticalSuccess", { timestamp: 50 });
    const combat = await fight(actor);
    combat._stats = { createdTime: 100 };
    await attack(actor, "criticalSuccess", { timestamp: 150, weapon: "fist" });
    await attack(actor, null, { timestamp: 200 });
    await attack(actor, "criticalSuccess", { timestamp: 250 });
    await damage(actor);
    await damage(actor);
    await damage(actor);
    assert.equal(charge(actor), 1);
  });

  test("stays within the maximum, and is nothing outside an encounter or with the ruling off", async () => {
    const actor = makeActor();
    await attack(actor);
    await damage(actor);
    assert.equal(charge(actor), 0, "no encounter");
    await fight(actor);
    await modifyCharge(actor, 2);
    await attack(actor);
    await damage(actor);
    assert.equal(charge(actor), 2, "the maximum");
    await setCharge(actor, 0);
    await game.settings.set(MODULE_ID, "critCharge", false);
    await attack(actor);
    await damage(actor);
    assert.equal(charge(actor), 0);
  });

  test("counts the construct companion, and nobody else", async () => {
    const actor = makeActor({ feats: ["construct-innovation"], owner: "player" });
    const companion = makeActor({ name: "Construct", charge: null, class: null, owner: "player", system: { traits: { value: ["construct", "minion"] } } });
    const other = bystander();
    await fight(actor);
    for (const striker of [companion, other]) {
      await attack(striker);
      await damage(striker);
    }
    assert.equal(charge(actor), 1);
  });

  test("counts a companion whose token is not linked", async (context) => {
    const actor = makeActor({ feats: ["construct-innovation"], owner: "player" });
    const companion = makeActor({ name: "Construct", charge: null, class: null, owner: "player", system: { traits: { value: ["construct", "minion"] } } });
    await fight(actor);
    // The token has its own copy of the actor: the same id, but another uuid.
    const copy = { id: companion.id, uuid: `Scene.a.Token.b.Actor.${companion.id}`, itemTypes: { effect: [] }, getResource: () => null };
    context.mock.getter(ChatMessage.prototype, "actor", () => copy);
    await attack(companion);
    await damage(companion);
    assert.equal(charge(actor), 1);
  });

  test("is given by one client", async () => {
    const actor = makeActor({ owner: "player" });
    await fight(actor);
    world.asUser("player");
    await attack(actor);
    await damage(actor);
    assert.equal(charge(actor), 0, "the GM is connected");
  });
});

describe("Overdrive effect", () => {
  test("follows the Charge with one effect and without loops", async () => {
    const actor = makeActor({ level: 5 });
    await fight(actor);
    await modifyCharge(actor, 1);
    await settle();
    assert.equal(overdrive(actor).system.badge.value, 1);
    const { id } = overdrive(actor);
    const before = world.fired("updateItem");
    await modifyCharge(actor, 2);
    await settle();
    assert.equal(overdrive(actor).id, id);
    assert.equal(overdrive(actor).system.badge.value, 3);
    assert.equal(world.fired("updateItem") - before, 2, "one for the Charge, one for the counter");
    await setCharge(actor, 0);
    await settle();
    assert.equal(overdrive(actor), undefined);
  });

  test("quick changes leave a single effect with the last value", async () => {
    const actor = makeActor({ level: 15 });
    await fight(actor);
    await Promise.all([modifyCharge(actor, 1), modifyCharge(actor, 1), modifyCharge(actor, -1), modifyCharge(actor, 3)]);
    await settle();
    assert.deepEqual(kinds(actor), ["overdrive"]);
    assert.equal(overdrive(actor).system.badge.value, 4);
  });

  test("a click on its counter edits the Charge", async () => {
    const actor = makeActor({ level: 5, charge: 1 });
    await modifyCharge(actor, 1, { force: true });
    await settle();
    await overdrive(actor).update({ "system.badge": { value: 3 } });
    await settle();
    assert.equal(charge(actor), 3);
    await overdrive(actor).delete();
    await settle();
    assert.equal(charge(actor), 0);
    assert.deepEqual(kinds(actor), []);
  });

  describe("on the construct companion", () => {
    const pair = () => [
      makeActor({ level: 5, feats: ["construct-innovation"], owner: "player" }),
      makeActor({ name: "Construct", charge: null, class: null, owner: "player", system: { traits: { value: ["construct", "minion"] } } }),
    ];
    const bonus = (companion) => companion.itemTypes.effect.find((e) => e.flags[MODULE_ID].effect === "companion-overdrive")?.system;

    test("adds the same damage", async () => {
      const [actor, companion] = pair();
      await fight(actor);
      await modifyCharge(actor, 1);
      await modifyCharge(actor, 1);
      await settle();
      assert.equal(bonus(companion).badge.value, 2);
      assert.equal(bonus(companion).rules[1].value, 2);
      await setCharge(actor, 0);
      await settle();
      assert.equal(bonus(companion), undefined);
    });

    test("counts the Charge already paid for its Strike until the damage is rolled", async () => {
      const [actor, companion] = pair();
      await fight(actor);
      await modifyCharge(actor, 3);
      const [strike] = await add(companion, megatonEffect({ spent: 3, cost: 3 }));
      await modifyCharge(actor, -3);
      await settle();
      assert.equal(bonus(companion).badge.value, 3);
      await strike.delete();
      await settle();
      assert.equal(bonus(companion), undefined);
    });

    test("stops counting it when the Strike expires, also if the system keeps expired effects", async () => {
      game.pf2e.settings.automation.removeEffects = false;
      const [actor, companion] = pair();
      const combat = await fight(actor);
      await modifyCharge(actor, 1);
      const [strike] = await add(companion, megatonEffect({ spent: 1, cost: 1 }));
      await settle();
      assert.equal(bonus(companion).badge.value, 2);
      strike.expired = true;
      await combat.setTurn(2, 0);
      await settle();
      assert.equal(bonus(companion).badge.value, 1);
    });

    test("can be turned off", async () => {
      await game.settings.set(MODULE_ID, "shareWithConstruct", false);
      const [actor, companion] = pair();
      await fight(actor);
      await modifyCharge(actor, 1);
      await settle();
      assert.equal(bonus(companion), undefined);
    });
  });
});

describe("durations that depend on the turn order", () => {
  const source = () => conditionEffect({ slug: "immobilized", until: "target-turn-end", name: "Silk Bracelet", originUuid: "Actor.x" });
  const end = ({ system }) => [system.start.initiative, system.duration.value];

  test("until the end of the target's next turn", async () => {
    const actor = makeActor();
    const target = makeActor({ name: "Target", charge: null });
    const combat = await fight(actor, target);
    await combat.setTurn(1, 1);
    const [before] = await add(target, source());
    assert.deepEqual(end(before), [28, 0], "its turn is still to come");
    await combat.setTurn(1, 2);
    const [during] = await add(target, source());
    assert.deepEqual(end(during), [28, 1], "its current turn does not count");
  });

  test("until the end of the current turn, whoever acts", async () => {
    const actor = makeActor();
    const combat = await fight(actor);
    await combat.setTurn(1, 0);
    const [effect] = await add(actor, megatonEffect({ spent: 1, cost: 1 }));
    assert.deepEqual(end(effect), [30, 0]);
  });

  test("outside an encounter nothing is changed", async () => {
    const [effect] = await add(makeActor(), source());
    assert.equal(effect.system.start, undefined);
  });
});

test("rest clears everything", async () => {
  const actor = makeActor({ charge: 1, flags: { [MODULE_ID]: { redundancies: 50, undo: { charge: 1 } } } });
  await add(actor, electrifyEffect({ spent: 1 }));
  Hooks.callAll("pf2e.restForTheNight", actor);
  await settle();
  assert.equal(charge(actor), 0);
  assert.deepEqual(kinds(actor), []);
  assert.deepEqual([actor.getFlag(MODULE_ID, "redundancies"), actor.getFlag(MODULE_ID, "undo")], [null, null]);
});

describe("Overdrive checks rolled from the link in an item text", () => {
  const LINK = ["clankery:overdrive-check", "clankery:source:fiddling-movement"];
  /** Clicks the link: the system rolls its own check, with the roll options of the link and no identifier. */
  const click = async (actor, outcome, options = LINK) => {
    const message = await postCheck(actor, { identifier: null, outcome, options });
    await settle();
    return message;
  };
  /** The inventor's own turn. */
  const turn = async (data = {}) => {
    const actor = makeActor({ level: 5, ...data });
    const combat = await fight(actor);
    await combat.setTurn(1, 1);
    await settle();
    return actor;
  };
  const heroPoint = async (actor, outcome) => {
    const { identifier, options } = world.messages.contents.at(-1).flags.pf2e.context;
    await postCheck(actor, { identifier, options, outcome, isReroll: true });
    await settle();
  };
  const notices = () => world.notifications.map(({ message }) => message);

  for (const [outcome, gained, remaining] of [["criticalFailure", 0, 0], ["failure", 0, 0], ["success", 1, 0], ["criticalSuccess", 1, 1]]) {
    test(`${outcome}: ${gained} Charge, ${remaining} actions left`, async () => {
      const actor = await turn();
      await click(actor, outcome);
      assert.deepEqual([charge(actor), getRound(actor).used, getRound(actor).remaining], [gained, 1, remaining]);
      assert.deepEqual(notices(), []);
    });
  }

  test("the link of the Charge feat uses its own results", async () => {
    const actor = await turn();
    await click(actor, "success", ["clankery:overdrive-check", "clankery:source:charge"]);
    assert.equal(charge(actor), 2);
  });

  test("the hook tells the action and the Charge", async () => {
    const actor = await turn();
    await click(actor, "success");
    const calls = world.hookLog.filter(([hook]) => hook === HOOKS.overdriveCheck).map(([, , ...rest]) => rest);
    assert.deepEqual(calls, [["success", 1, "fiddling-movement", "gm"]]);
  });

  test("without an Overdrive action left it is an ordinary check, and the player is told", async () => {
    const actor = await turn();
    await click(actor, "success");
    await click(actor, "criticalSuccess");
    assert.deepEqual([charge(actor), getRound(actor).used, getRound(actor).remaining], [1, 1, 0]);
    assert.deepEqual(notices(), ["CLANKERY.Overdrive.NotCounted"]);
    assert.equal(world.fired(HOOKS.overdriveCheck), 1);
  });

  test("two clicks at the same moment count once", async () => {
    const actor = await turn();
    await Promise.all([click(actor, "success"), click(actor, "success")]);
    assert.deepEqual([charge(actor), getRound(actor).used], [1, 1]);
    assert.deepEqual([world.fired(HOOKS.overdriveCheck), notices()], [1, ["CLANKERY.Overdrive.NotCounted"]]);
  });

  /** Opens the roll window of the Use button. The function that this returns ends it with an outcome, or null to close it. */
  const openWindow = async (actor) => {
    const { crafting } = actor.skills;
    const roll = crafting.roll.bind(crafting);
    const closed = Promise.withResolvers();
    crafting.roll = async (args) => {
      crafting.outcomes.push(await closed.promise);
      return roll(args);
    };
    const result = rollOverdriveCheck(actor);
    await settle();
    return async (outcome) => {
      closed.resolve(outcome);
      const value = await result;
      await settle();
      return value;
    };
  };

  test("it does not wait for a roll window that is still open", async () => {
    const actor = await turn();
    const end = await openWindow(actor);
    await click(actor, "success");
    assert.deepEqual([charge(actor), getRound(actor).used], [1, 1]);
    assert.equal(await end(null), null);
    assert.deepEqual([charge(actor), getRound(actor).used, notices()], [1, 1, []]);
  });

  test("a roll window that ends after the last action was used gives nothing", async () => {
    const actor = await turn();
    const end = await openWindow(actor);
    await click(actor, "success");
    assert.deepEqual(await end("criticalSuccess"), { outcome: "criticalSuccess", gained: 0, crit: false });
    assert.deepEqual([charge(actor), getRound(actor).used, getRound(actor).crit], [1, 1, false]);
    assert.deepEqual(notices(), ["CLANKERY.Overdrive.NotCounted"]);
  });

  test("a Hero Point right after the roll replaces the result", async () => {
    const actor = await turn();
    const message = await postCheck(actor, { identifier: null, outcome: "success", options: LINK });
    const { identifier, options } = message.flags.pf2e.context;
    await postCheck(actor, { identifier, options, outcome: "failure", isReroll: true });
    await settle();
    assert.deepEqual([charge(actor), getRound(actor).used], [0, 1]);
  });

  test("a user who does not own the inventor rolls an ordinary check", async () => {
    const actor = await turn();
    world.asUser("player");
    const message = await click(actor, "success");
    assert.equal(message.flags.pf2e.context.identifier, null);
    assert.deepEqual([charge(actor), world.fired(HOOKS.overdriveCheck), notices()], [0, 0, []]);
  });

  test("a check of the module is counted once", async () => {
    const actor = await turn();
    await rollOverdriveCheck(actor);
    await settle();
    assert.deepEqual([charge(actor), getRound(actor).used], [1, 1]);
  });

  test("a Hero Point changes only the difference", async () => {
    const actor = await turn();
    await click(actor, "failure");
    await heroPoint(actor, "criticalSuccess");
    assert.deepEqual([charge(actor), getRound(actor).remaining], [1, 1]);
    await click(actor, "success");
    await heroPoint(actor, "failure");
    assert.deepEqual([charge(actor), getRound(actor).used], [1, 2]);
  });

  test("a Hero Point on a check that did not count gives nothing", async () => {
    const actor = await turn();
    await click(actor, "failure");
    await click(actor, "failure");
    await heroPoint(actor, "success");
    assert.equal(charge(actor), 0);
  });

  test("undo takes it back", async () => {
    const actor = await turn();
    await modifyCharge(actor, 1);
    await click(actor, "criticalSuccess");
    assert.equal(actor.getFlag(MODULE_ID, "undo").label, "Fiddling Movement");
    await undo(actor);
    assert.deepEqual([charge(actor), getRound(actor).used, getRound(actor).crit], [1, 0, false]);
  });

  test("undo also takes back the action that the check belongs to", async () => {
    const actor = await turn();
    const before = remember(actor);
    await actor.setFlag(MODULE_ID, "mortar", { loaded: true });
    await snapshot(actor, "Fiddling Movement", before);
    await click(actor, "success");
    await undo(actor);
    assert.deepEqual([charge(actor), getRound(actor).used, actor.getFlag(MODULE_ID, "mortar")], [0, 0, null]);
  });

  test("undo takes back only the last of two checks", async () => {
    const actor = await turn();
    await click(actor, "criticalSuccess");
    await click(actor, "success");
    await undo(actor);
    assert.deepEqual([charge(actor), getRound(actor).used], [1, 1]);
  });

  test("outside an encounter it gives nothing, and the player is told", async () => {
    const actor = makeActor({ level: 5 });
    await click(actor, "success");
    assert.equal(charge(actor), 0);
    assert.deepEqual(notices(), ["CLANKERY.Console.OutOfCombat"]);
    await click(actor, "failure");
    assert.equal(notices().length, 1);
  });

  test("other Crafting checks, other characters and actions without automation do not count", async () => {
    const actor = await turn();
    await click(actor, "success", ["action:repair"]);
    const fighter = makeActor({ charge: null });
    await click(fighter, "success");
    await click(actor, null);
    await game.settings.set(MODULE_ID, "automation", { "fiddling-movement": "off" });
    await click(actor, "success");
    assert.deepEqual([charge(actor), getRound(actor).used], [0, 0]);
    assert.deepEqual([notices(), world.fired(HOOKS.overdriveCheck)], [[], 0]);
  });

  test("only the client of the user who rolled adds the Charge", async () => {
    start({ userId: "gm" });
    const actor = await turn({ owner: "player", feats: ["legendary-overdrive"] });
    const message = await world.onClientOf("player", () => postCheck(actor, { identifier: null, outcome: "success", options: LINK }));
    await settle();
    assert.equal(charge(actor), 1);
    Hooks.callAll("createChatMessage", message, {}, "player");
    await settle();
    assert.equal(charge(actor), 1);
  });
});

describe("public hooks", () => {
  const args = (name) => world.hookLog.filter(([hook]) => hook === name).map(([, , ...rest]) => rest);

  test("Charge", async () => {
    const actor = makeActor({ level: 5, charge: 2 });
    Hooks.callAll("ready");
    await modifyCharge(actor, 1, { force: true });
    await modifyCharge(actor, -3);
    assert.deepEqual(args(HOOKS.chargeChanged), [
      [{ value: 3, previous: 2, max: 3, userId: "gm" }],
      [{ value: 0, previous: 3, max: 3, userId: "gm" }],
    ]);
    assert.deepEqual(args(HOOKS.chargeGained), [[1, 3, 3, "gm"]]);
    assert.deepEqual(args(HOOKS.chargeSpent), [[3, 0, 3, "gm"]]);
    assert.deepEqual(args(HOOKS.overdriveStarted), []);
    assert.deepEqual(args(HOOKS.overdriveEnded), [["gm"]]);
    await modifyCharge(actor, 1, { force: true });
    assert.deepEqual(args(HOOKS.overdriveStarted), [[1, 3, "gm"]]);
  });

  test("losing the feature ends Overdrive", async () => {
    const actor = makeActor({ charge: 2 });
    Hooks.callAll("ready");
    const feature = actor.items.find((item) => item.system.rules.some((rule) => rule.slug === CHARGE_SLUG));
    await feature.delete();
    assert.deepEqual(args(HOOKS.overdriveEnded), [["gm"]]);
  });

  test("a reroll reports the difference and changes the Charge once", async () => {
    const actor = makeActor();
    const combat = await fight(actor);
    await combat.setTurn(1, 1);
    await settle();
    actor.skills.crafting.outcomes.push("failure");
    await rollOverdriveCheck(actor);
    const { identifier, options } = world.messages.contents.at(-1).flags.pf2e.context;
    await postCheck(actor, { identifier, options, outcome: "criticalSuccess", isReroll: true });
    await settle();
    assert.deepEqual(args(HOOKS.overdriveCheck), [
      ["failure", 0, "overdrive", "gm"],
      ["criticalSuccess", 1, "overdrive", "gm"],
    ]);
    assert.equal(charge(actor), 1);
    assert.equal(getRound(actor).remaining, 1);
  });

  test("a reroll of another user is not applied here", async () => {
    const actor = makeActor({ owner: "player" });
    const combat = await fight(actor);
    await combat.setTurn(1, 1);
    await rollOverdriveCheck(actor);
    const { identifier, options } = world.messages.contents.at(-1).flags.pf2e.context;
    const context = { identifier, options, outcome: "failure", isReroll: true };
    const message = new ChatMessage({ speaker: { actor: actor.id }, flags: { pf2e: { context } } });
    Hooks.callAll("createChatMessage", message, {}, "player");
    await settle();
    assert.equal(charge(actor), 1);
  });

  test("unstable actions", async () => {
    const actor = makeActor();
    await actor.setFlag(MODULE_ID, "lastUse", { id: "x", entryId: "explode", spent: 2, held: 3 });
    await actor.setFlag(MODULE_ID, "combat", "other");
    assert.deepEqual(args(HOOKS.unstableUsed), [["explode", 2, 3, "gm"]]);
  });
});
