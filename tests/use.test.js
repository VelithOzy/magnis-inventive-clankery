import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { MODULE_ID } from "../scripts/constants.js";
import { getCharge, getRound, snapshot, undo } from "../scripts/core/state.js";
import { installFoundry, makeActor, makeCombat, makeToken, stubModules } from "./helpers/foundry.js";

/** What the windows would do. Each test sets its answers. */
const card = {};
const dialog = {};
const mines = {};
stubModules({ "scripts/ui/card.js": card, "scripts/ui/dialog.js": dialog, "scripts/flow/mines.js": mines });
Object.assign(card, { postCard: async () => {} });
Object.assign(dialog, { promptSpend: async () => null, promptChoice: async () => null });
Object.assign(mines, { freeMines: () => 0 });
const { registerHandler, useAction } = await import("../scripts/flow/use.js");

let world, cards, asked, runs;
beforeEach(() => {
  world = installFoundry();
  [cards, asked, runs] = [[], [], []];
  card.postCard = async (data) => cards.push(data);
  answer({ spent: 1 });
  mines.freeMines = () => 0;
  handle("area-damage", () => ({}));
});

/** The player's answer in the spending dialog. `null` closes it. */
function answer(choice) {
  dialog.promptSpend = async (ctx, config) => {
    asked.push(config);
    return choice;
  };
}
function handle(name, run, prepare) {
  const record = async (ctx) => {
    runs.push({ ...ctx });
    return run(ctx);
  };
  registerHandler(name, { run: record, ...(prepare && { prepare }) });
}
const charge = (actor) => getCharge(actor).value;
const flag = (actor, key) => actor.getFlag(MODULE_ID, key);
const messages = () => world.notifications.map(({ message }) => message.split(" ")[0]);
/** An inventor on their turn. */
function setup(data = {}) {
  const actor = makeActor({ level: 15, charge: 4, ...data });
  makeCombat([actor]);
  return actor;
}

describe("spending", () => {
  test("freezes the Charge held, then spends", async () => {
    const actor = setup();
    answer({ spent: 3, areaIndex: 0 });
    let during;
    handle("area-damage", () => void (during = charge(actor)));
    assert.equal(await useAction(actor, "explode"), true);
    assert.equal(during, 4, "spent after the effects");
    assert.equal(charge(actor), 1);
    const [ctx] = runs;
    assert.deepEqual([ctx.spent, ctx.cost, ctx.held, ctx.bonusHeld, ctx.max, ctx.level, ctx.dc], [3, 3, 4, 4, 5, 15, 20]);
    assert.deepEqual(ctx.area, { type: "emanation", distance: 5 });
    assert.deepEqual(asked[0].options, [1, 2, 3, 4]);
    const { entryId, spent, held } = flag(actor, "lastUse");
    assert.deepEqual([entryId, spent, held], ["explode", 3, 4]);
  });

  test("a handler may pay early, and pays only once", async () => {
    const actor = setup();
    answer({ spent: 2 });
    handle("area-damage", async (ctx) => {
      await ctx.commit();
      assert.equal(charge(actor), 2);
      await ctx.commit();
    });
    await useAction(actor, "explode");
    assert.equal(charge(actor), 2);
  });

  test("strict order counts only the Charge that is left", async () => {
    await game.settings.set(MODULE_ID, "strictOrder", true);
    answer({ spent: 3 });
    await useAction(setup(), "explode");
    assert.equal(runs[0].bonusHeld, 1);
  });

  test("strict order with Unstable Redundancies counts the Charge that stays", async () => {
    await game.settings.set(MODULE_ID, "strictOrder", true);
    answer({ spent: 5, redundancies: true });
    const actor = setup({ charge: 5, feats: ["unstable-redundancies"] });
    await useAction(actor, "explode");
    assert.deepEqual([runs[0].bonusHeld, charge(actor)], [4, 4]);
  });

  test("a Charge lost while the dialog was open is noticed", async () => {
    const actor = setup();
    dialog.promptSpend = async () => {
      await actor.updateResource("clankery-charge", 2);
      return { spent: 3 };
    };
    assert.equal(await useAction(actor, "explode"), false);
    assert.equal(charge(actor), 2);
    assert.deepEqual(messages(), ["CLANKERY.Use.NotEnough"]);
    assert.equal(runs.length, 0);
  });

  test("the snapshot allows an undo", async () => {
    const actor = setup();
    answer({ spent: 4 });
    await useAction(actor, "explode");
    assert.equal(flag(actor, "undo").label, "Explode");
    await undo(actor);
    assert.equal(charge(actor), 4);
  });

  test("an undo also restores what the handler counts", async () => {
    const actor = setup({ charge: 0 });
    answer({ spent: 0 });
    await actor.setFlag(MODULE_ID, "mortar", { loaded: false });
    handle("fiddling-movement", () => actor.setFlag(MODULE_ID, "mortar", { loaded: true }));
    await useAction(actor, "fiddling-movement");
    await undo(actor);
    assert.deepEqual(flag(actor, "mortar"), { loaded: false });
  });

  test("areas follow the innovation tier", async () => {
    const actor = setup({ feats: ["breakthrough-innovation", "megavolt"] });
    answer({ spent: 1, areaIndex: 1 });
    await useAction(actor, "megavolt");
    assert.deepEqual(asked[0].areas(1).map((area) => area.distance), [60, 90]);
    assert.equal(runs[0].area.distance, 90);
  });

  test("free mines cost nothing", async () => {
    const actor = setup({ charge: 0, feats: ["armor-innovation"] });
    handle("sea-mines", () => ({}));
    assert.equal(await useAction(actor, "xidao-sea-mine-drop"), false);
    assert.deepEqual(messages(), ["CLANKERY.Use.NotEnough"]);
    mines.freeMines = () => 2;
    answer({ spent: 0 });
    assert.equal(await useAction(actor, "xidao-sea-mine-drop"), true);
    assert.deepEqual(asked.at(-1).options, [0]);
    assert.ok(!flag(actor, "lastUse"), "nothing unstable was paid for");
    assert.equal(flag(actor, "undo").label, "Xidao Sea Mine Drop", "the mines can still be undone");
  });
});

describe("not used", () => {
  const same = async (actor, id, options) => {
    const before = [charge(actor), flag(actor, "undo")];
    assert.equal(await useAction(actor, id, options), false);
    assert.deepEqual([charge(actor), flag(actor, "undo")], before);
    assert.equal(flag(actor, "lastUse"), undefined);
  };

  test("closed dialog: silent, and the previous undo stays", async () => {
    const actor = setup();
    await snapshot(actor, "Earlier");
    answer(null);
    await same(actor, "explode");
    assert.deepEqual(messages(), []);
    assert.equal(runs.length, 0);
  });

  test("prepare or run returns false", async () => {
    const actor = setup();
    handle("area-damage", () => ({}), async () => false);
    await same(actor, "explode");
    assert.equal(asked.length, 0);
    handle("area-damage", () => false);
    await same(actor, "explode");
    assert.deepEqual(messages(), []);
  });

  test("run returns false after paying", async () => {
    const actor = setup();
    handle("area-damage", async (ctx) => {
      await ctx.commit();
      return false;
    });
    assert.equal(await useAction(actor, "explode"), false);
    assert.equal(charge(actor), 4);
    assert.equal(flag(actor, "undo"), null);

    await snapshot(actor, "Earlier");
    await useAction(actor, "explode");
    assert.equal(flag(actor, "undo").label, "Earlier");
  });

  test("an error gives the Charge back, even outside an encounter", async (t) => {
    const log = t.mock.method(console, "error", () => {});
    const actor = makeActor({ level: 15, charge: 4 });
    handle("area-damage", async (ctx) => {
      await ctx.commit();
      throw new Error("broken");
    });
    assert.equal(await useAction(actor, "explode"), false);
    assert.equal(charge(actor), 4);
    assert.equal(log.mock.callCount(), 1);
    assert.deepEqual(messages(), ["CLANKERY.Use.Failed"]);
  });

  test("a missing requirement says what is missing", async () => {
    handle("haphazard-repair", () => ({}));
    await same(setup({ charge: 0 }), "explode");
    await same(setup(), "haphazard-repair");
    assert.deepEqual(messages(), ["CLANKERY.Requirements.Charge", "CLANKERY.Requirements.FullCharge"]);
    assert.equal(asked.length + runs.length, 0);
  });

  test("a user who does not own the actor", async () => {
    const actor = setup();
    world.asUser("player");
    await same(actor, "explode");
    assert.deepEqual(messages(), ["CLANKERY.Use.NotOwner"]);
  });

  test("two actions at the same moment cannot spend the same Charge", async () => {
    const actor = setup();
    answer({ spent: 3 });
    const use = (...ids) => Promise.all(ids.map((id) => useAction(actor, id)));
    assert.deepEqual(await use("explode", "megavolt"), [true, false]);
    assert.deepEqual([charge(actor), runs.length], [1, 1]);
    assert.deepEqual(messages(), ["CLANKERY.Use.Busy"]);
    answer({ spent: 1 });
    assert.deepEqual(await use("megavolt"), [true], "free again");
  });

  test("an action that failed or already paid does not hold up the next one", async (t) => {
    t.mock.method(console, "error", () => {});
    const actor = setup();
    handle("area-damage", () => Promise.reject(new Error("broken")));
    await useAction(actor, "explode");
    handle("area-damage", async (ctx) => {
      if (ctx.entry.id !== "explode") return;
      await ctx.commit();
      await useAction(actor, "megavolt");
    });
    assert.equal(await useAction(actor, "explode"), true);
    assert.equal(charge(actor), 2);
  });

  test("a second click while the first is still open", async () => {
    const actor = setup();
    const results = await Promise.all([useAction(actor, "explode"), useAction(actor, "explode")]);
    assert.deepEqual(results, [true, false]);
    assert.equal(charge(actor), 3);
  });

  test("an unknown action is a programming error", () => assert.rejects(useAction(setup(), "nothing")));
});

describe("exploration use", () => {
  test("counts a pretended Charge and never touches the counter", async () => {
    const actor = makeActor({ level: 15, charge: 0, feats: ["unstable-redundancies"] });
    answer({ spent: 5, redundancies: true });
    assert.equal(await useAction(actor, "explode", { virtual: { held: 5 } }), true);
    const [ctx] = runs;
    assert.deepEqual([ctx.held, ctx.spent, ctx.cost, ctx.bonusHeld, ctx.redundancies], [5, 5, 0, 5, false]);
    assert.equal(asked[0].canRedundancies, false);
    assert.equal(charge(actor), 0);
    assert.ok(!flag(actor, "undo") && !flag(actor, "redundancies"));
  });

  test("the pretended Charge stops at the maximum", async () => {
    await useAction(makeActor({ level: 1 }), "explode", { virtual: { held: 9 } });
    assert.equal(runs[0].held, 2);
  });
});

describe("Unstable Redundancies", () => {
  test("pays 1 and works again after 10 minutes", async () => {
    const actor = setup({ charge: 5, feats: ["unstable-redundancies"] });
    game.time.worldTime = 1000;
    answer({ spent: 3, redundancies: true });
    await useAction(actor, "explode");
    assert.deepEqual([runs[0].spent, runs[0].cost, charge(actor)], [3, 1, 4]);
    assert.equal(flag(actor, "redundancies"), 1000);

    game.time.worldTime = 1599;
    await useAction(actor, "explode");
    assert.equal(asked.at(-1).canRedundancies, false);
    assert.equal(charge(actor), 1, "the answer is ignored during the cooldown");
    game.time.worldTime = 1600;
    await actor.updateResource("clankery-charge", 5);
    await useAction(actor, "explode");
    assert.equal(asked.at(-1).canRedundancies, true);
  });

  test("is not offered without the feat, for one Charge or for actions that are not unstable", async () => {
    const offered = async (data, id) => {
      await useAction(setup(data), id);
      return asked.at(-1).canRedundancies;
    };
    handle("overdrive-ally", () => ({}));
    const feats = ["unstable-redundancies"];
    assert.equal(await offered({}, "explode"), false);
    assert.equal(await offered({ feats, charge: 1 }, "explode"), false);
    assert.equal(await offered({ feats }, "overdrive-ally"), false);
    assert.equal(await offered({ feats }, "deep-freeze"), true);
    await game.settings.set(MODULE_ID, "deepFreezeUnstable", false);
    assert.equal(await offered({ feats }, "deep-freeze"), false);
    assert.equal(runs.at(-1).bonusHeld, 0, "no unstable bonus either");
  });

  test("an undo makes it available again", async () => {
    const actor = setup({ feats: ["unstable-redundancies"] });
    answer({ spent: 3, redundancies: true });
    await useAction(actor, "explode");
    await undo(actor);
    assert.equal(flag(actor, "redundancies"), null);
    assert.equal(charge(actor), 4);
  });
});

describe("Overdrive actions", () => {
  const use = (actor, id = "fiddling-movement") => useAction(actor, id);

  test("roll the check afterwards, with the handler's modifiers", async () => {
    const actor = setup({ charge: 0 });
    answer({ spent: 0 });
    handle("fiddling-movement", () => ({ modifiers: [{ slug: "tools", modifier: 1 }] }));
    assert.equal(await use(actor), true);
    assert.equal(charge(actor), 1);
    assert.equal(getRound(actor).used, 1);
    assert.equal(actor.skills.crafting.calls[0].modifiers[0].modifier, 1);
    await undo(actor);
    assert.deepEqual([charge(actor), getRound(actor).used], [0, 0]);
  });

  test("without a check left, only the actions that do something else still work", async () => {
    const actor = setup({ charge: 0, feats: ["armor-innovation"] });
    answer({ spent: 0 });
    handle("fiddling-movement", () => ({}));
    handle("kinetic-maneuver", () => ({}));
    await use(actor);
    assert.equal(await use(actor), false);
    assert.deepEqual(messages(), ["CLANKERY.Console.NoCheckLeft"]);
    assert.equal(await useAction(actor, "kinetic-maneuver"), true);
    assert.equal(actor.skills.crafting.calls.length, 1);
  });

  test("a handler can roll the check later", async () => {
    const actor = setup({ charge: 0 });
    answer({ spent: 0 });
    handle("fiddling-movement", () => ({ deferCheck: true }));
    await use(actor);
    assert.equal(actor.skills.crafting.calls.length, 0);
  });

  test("Dual-Form Kinetics is unstable when it spends, and an Overdrive action otherwise", async () => {
    const actor = setup({ feats: ["weapon-innovation"] });
    handle("dual-form-kinetics", () => ({}));
    answer({ spent: 2 });
    await use(actor, "dual-form-kinetics");
    assert.equal(actor.skills.crafting.calls.length, 0);
    assert.equal(flag(actor, "lastUse").spent, 2);
    answer({ spent: 0 });
    await use(actor, "dual-form-kinetics");
    assert.equal(actor.skills.crafting.calls.length, 1);
    assert.equal(charge(actor), 3);
  });
});

describe("other paths", () => {
  test("automation off, or no handler, only posts the card", async () => {
    const actor = setup({ items: [{ type: "action", slug: "explode", id: "mine", system: { description: { value: "<p>Boom</p>" } } }] });
    await game.settings.set(MODULE_ID, "automation", { explode: "off" });
    assert.equal(await useAction(actor, "explode"), true);
    assert.equal(await useAction(actor, "gigavolt"), true);
    assert.deepEqual(cards.map((data) => [data.entry.id, data.body]), [["explode", "<p>Boom</p>"], ["gigavolt", ""]]);
    assert.equal(cards[0].item.id, "mine");
    assert.equal(charge(actor), 4);
    assert.equal(asked.length + runs.length, 0);
  });

  test("the construct companion can carry out the action", async () => {
    const actor = setup({ feats: ["construct-innovation"], owner: "player" });
    const traits = { value: ["construct", "minion"] };
    const companion = makeActor({ name: "Construct", charge: null, class: null, owner: "player", system: { traits } });
    const token = makeToken(companion);
    answer({ spent: 1, performerIndex: 1 });
    await useAction(actor, "explode");
    assert.deepEqual(asked[0].performers.map((p) => p.name), ["Inventor", "Construct"]);
    assert.equal(runs[0].performer, companion);
    assert.equal(runs[0].performerToken, token.document);
    assert.equal(charge(actor), 3, "the inventor pays");
  });

  test("several constructs: asks once which one is the companion", async () => {
    const actor = setup({ feats: ["construct-innovation"], owner: "player" });
    const system = { traits: { value: ["construct", "minion"] } };
    const [, second] = ["Rust", "Gear"].map((name) => makeActor({ name, charge: null, class: null, owner: "player", system }));
    const questions = [];
    dialog.promptChoice = async ({ options }) => {
      questions.push(options.map(({ label }) => label));
      return second.uuid;
    };
    await useAction(actor, "explode");
    await useAction(actor, "explode");
    assert.deepEqual(questions, [["Rust", "Gear"]]);
    assert.equal(flag(actor, "companion"), second.uuid);
    assert.deepEqual(asked.map(({ performers }) => performers.map((p) => p.name)), Array(2).fill(["Inventor", "Gear"]));
  });

  test("the handler's own choices reach the dialog and come back", async () => {
    const actor = setup();
    const fields = [{ name: "damageType" }];
    const areas = () => [{ type: "burst", distance: 20 }];
    handle("area-damage", () => ({}), async () => ({ fields, areas }));
    answer({ spent: 1, areaIndex: 0, fields: { damageType: "cold" } });
    const trigger = { message: "x" };
    await useAction(actor, "explode", { trigger });
    assert.equal(asked[0].fields, fields);
    const [ctx] = runs;
    assert.deepEqual([ctx.fields.damageType, ctx.area.type, ctx.trigger, ctx.mode], ["cold", "burst", trigger, "full"]);
  });
});
