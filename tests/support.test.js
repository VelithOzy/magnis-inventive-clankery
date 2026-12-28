import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { MODULE_ID } from "../scripts/constants.js";
import { register as registerGM, runAsOwner } from "../scripts/core/gm.js";
import { register as registerLifecycle } from "../scripts/core/lifecycle.js";
import { getCharge, openLoan, openLoans, register as registerState, undo } from "../scripts/core/state.js";
import { installFoundry, makeActor, makeCombat, makeToken, settle, stubModules } from "./helpers/foundry.js";

const cards = [];
const actions = {};
const answers = [];
const asked = [];
stubModules({
  "scripts/ui/card.js": {
    registerCardAction: (name, handler) => (actions[name] = handler),
    postCard: async (data) => {
      const { actor, buttons = [] } = data;
      const message = await ChatMessage.create({ flags: { [MODULE_ID]: { card: true, actorUuid: actor.uuid, buttons, done: [] } } });
      cards.push({ ...data, message });
      return message;
    },
  },
  "scripts/ui/dialog.js": {
    promptSpend: async (ctx, config) => {
      const { options, fields } = config;
      // Like the real one: nothing is asked when there is nothing to choose.
      if (!options.at(-1) && !fields.length) return { spent: 0, fields: {} };
      asked.push({ id: ctx.entry.id, ...config });
      return answers.shift() ?? null;
    },
    promptChoice: async () => null,
  },
});
const { useAction } = await import("../scripts/flow/use.js");
const { effectsOf } = await import("../scripts/flow/reactions.js");
const { register } = await import("../scripts/flow/support.js");

const FEATS = [
  "fiddling-movement", "charge", "assistive-gadgets", "clockwork-celerity", "overdrive-ally", "shared-overdrive",
  "ubiquitous-overdrive", "weapon-innovation",
];
let world, inventor, allies;

function start({ settings = {}, userId = "player", charge = 3, feats = [], users } = {}) {
  world = installFoundry({ settings, userId, ...(users && { users }) });
  for (const list of [cards, answers, asked]) list.length = 0;
  registerState();
  registerGM();
  registerLifecycle();
  register();
  Hooks.callAll("init");
  const speeds = { land: { value: 25 }, fly: null, climb: { value: 10 } };
  inventor = makeActor({ level: 15, charge, owner: "player", feats: [...FEATS, ...feats], system: { movement: { speeds } } });
  const own = makeToken(inventor, { distance: 20 });
  allies = ["Amiri", "Ezren", "Kyra"].map((name) => makeActor({ id: name, name, charge: null, class: null }));
  const tokens = allies.map((actor) => makeToken(actor, { id: `${actor.name}-token` }));
  const foe = makeToken(makeActor({ name: "Ogre", type: "npc", charge: null, class: null, alliance: "opposition" }));
  canvas.tokens.placeables.push(own, ...tokens, foe);
  makeCombat([inventor, ...allies]);
}
beforeEach(() => start());

const charge = () => getCharge(inventor).value;
const warnings = () => world.notifications.map(({ message }) => message.split(" ")[0]);
const checks = () => inventor.skills.crafting.calls;
const answer = (spent, fields = {}) => answers.push({ spent, areaIndex: 0, fields });
/** The bonus that an actor has from each loan. */
const loans = (actor) => effectsOf(actor, "ally-overdrive").map(({ system }) => system.badge.value);
/** Puts the inventor this many feet from everyone. They start at 20. */
const near = (distance) => (inventor.tokens[0].distanceTo = () => distance);
const tokenUuid = (actor) => actor.tokens[0].document.uuid;

describe("Overdrive actions", () => {
  test("Fiddling Movement offers the Speeds of the inventor, then rolls the check", async () => {
    answer(0, { movement: "climb" });
    assert.equal(await useAction(inventor, "fiddling-movement"), true);
    assert.deepEqual(asked[0].fields[0].options.map(({ value }) => value), ["land", "climb"]);
    assert.match(cards[0].stats[0].value, /"feet":10/);
    assert.equal(checks().length, 1);
    assert.equal(charge(), 4);
  });

  test("they need an Overdrive action", async () => {
    await inventor.setFlag(MODULE_ID, "round", { key: `${game.combat.id}:1`, used: 1, crit: false });
    for (const id of ["fiddling-movement", "charge", "assistive-gadgets"]) assert.equal(await useAction(inventor, id), false);
    assert.deepEqual(new Set(warnings()), new Set(["CLANKERY.Console.NoCheckLeft"]));
    assert.equal(cards.length, 0);
  });

  test("Charge gains up to 3", async () => {
    start({ charge: 0 });
    inventor.skills.crafting.outcomes.push("criticalSuccess");
    await useAction(inventor, "charge");
    assert.deepEqual(cards[0].stats.map(({ value }) => value), ["+3", "+2", "+1", "+0"]);
    assert.equal(charge(), 3);
  });
});

describe("Assistive Gadgets", () => {
  const prepare = async (outcome = "success", ally = allies[0]) => {
    near(15);
    inventor.skills.crafting.outcomes.push(outcome);
    answer(0, { ally: tokenUuid(ally) });
    await useAction(inventor, "assistive-gadgets");
  };
  const rollAid = (results = [{}]) => {
    const used = [];
    const use = async (options) => (used.push(options), results);
    game.pf2e.actions = new Map([["aid", { use }]]);
    answer(0, { dc: 18 });
    const { message, buttons } = cards.at(-1);
    return actions.aid({ message, data: buttons[0].data, actor: inventor }).then(() => used[0]);
  };

  test("a critical success adds the Charge held when the Aid is rolled", async () => {
    await prepare("criticalSuccess");
    assert.equal(checks().length, 1, "one Overdrive check");
    assert.equal(charge(), 4);
    await inventor.updateResource("clankery-charge", 2);
    const { statistic, difficultyClass, modifiers } = await rollAid();
    assert.deepEqual([statistic, difficultyClass], ["crafting", 18]);
    assert.deepEqual(modifiers.map(({ modifier, type }) => [modifier, type]), [[2, "circumstance"]]);
    assert.equal(effectsOf(inventor, "aid-prepared").length, 0);
  });

  test("a normal success adds nothing, and a cancelled roll keeps the preparation", async () => {
    await prepare();
    assert.deepEqual((await rollAid([])).modifiers, []);
    assert.equal(effectsOf(inventor, "aid-prepared").length, 1);
    await rollAid();
    assert.equal(await rollAid(), undefined);
    assert.deepEqual(warnings(), ["CLANKERY.Support.AidOver"]);
  });

  test("warns when nobody is near enough", async () => {
    assert.equal(await useAction(inventor, "assistive-gadgets"), false);
    assert.deepEqual(warnings(), ["CLANKERY.Support.NoAlly"]);
  });
});

describe("Celerity", () => {
  const quickened = () => effectsOf(inventor, "quickened").length;

  test("the turn prompt offers it to an inventor with 2 Charges", async () => {
    answer(2);
    Hooks.callAll(`${MODULE_ID}.turnPrompt`, inventor);
    await settle();
    assert.deepEqual(asked.map(({ id }) => id), ["clockwork-celerity"]);
    assert.equal(quickened(), 1);
    assert.equal(charge(), 1);
    Hooks.callAll(`${MODULE_ID}.turnPrompt`, inventor);
    await settle();
    assert.equal(asked.length, 1, "1 Charge is not enough");
  });

  test("no prompt with Full Automation or when turned off", async () => {
    start({ feats: ["full-automation"] });
    Hooks.callAll(`${MODULE_ID}.turnPrompt`, inventor);
    start({ settings: { automation: { "clockwork-celerity": "off" } } });
    Hooks.callAll(`${MODULE_ID}.turnPrompt`, inventor);
    await settle();
    assert.equal(asked.length, 0);
  });

  test("works only on the inventor's turn", async () => {
    await game.combat.setTurn(1, 1);
    answer(2);
    assert.equal(await useAction(inventor, "clockwork-celerity"), false);
    assert.deepEqual(warnings(), ["CLANKERY.Support.OwnTurn"]);
    assert.equal(charge(), 3);
  });
});

describe("lending Overdrive", () => {
  /** The mock tells only the acting client that the inventor changed. The effects are the business of the GM's. */
  const tellGM = async () => {
    const { loans } = inventor.flags[MODULE_ID];
    world.onClientOf("gm", () => Hooks.callAll("updateActor", inventor, { flags: { [MODULE_ID]: { loans } } }, {}, "player"));
    await settle();
  };
  const lend = async (id, spent, fields) => {
    answer(spent, fields);
    const used = await useAction(inventor, id);
    if (game.users.activeGM) await tellGM();
    return used;
  };
  test("the player's loan reaches an ally through the GM and comes back less one", async () => {
    assert.equal(await lend("overdrive-ally", 3, { ally: tokenUuid(allies[0]) }), true);
    assert.deepEqual(loans(allies[0]), [3]);
    assert.equal(charge(), 0);
    world.asUser("gm");
    await effectsOf(allies[0], "ally-overdrive")[0].delete();
    await settle();
    assert.equal(charge(), 2);
  });

  test("only allies in range, targets first", async () => {
    game.user.targets.add(allies[1].tokens[0]);
    await lend("overdrive-ally", 1, { ally: tokenUuid(allies[1]) });
    assert.deepEqual(asked[0].fields[0].options.map(({ label }) => label), ["Ezren", "Amiri", "Kyra"]);
    near(35);
    assert.equal(await lend("overdrive-ally", 1), false);
    assert.deepEqual(warnings(), ["CLANKERY.Support.NoAlly"]);
  });

  test("without a GM nothing is spent", async () => {
    start({ users: [{ id: "player", name: "Player", active: true }] });
    assert.equal(await lend("overdrive-ally", 2, { ally: tokenUuid(allies[0]) }), false);
    assert.equal(charge(), 3);
    assert.deepEqual(warnings(), ["CLANKERY.GM.None"]);
  });

  test("a new Shared Overdrive ends the old one after it is paid for", async () => {
    await lend("shared-overdrive", 3, { ally: tokenUuid(allies[0]) });
    await inventor.updateResource("clankery-charge", 1);
    await lend("shared-overdrive", 1, { ally: tokenUuid(allies[1]) });
    assert.deepEqual(allies.map(loans), [[], [1], []]);
    assert.equal(charge(), 2, "1 paid, then 2 back from the first");
    await lend("overdrive-ally", 1, { ally: tokenUuid(allies[1]) });
    assert.deepEqual(loans(allies[1]), [1, 1], "Overdrive Ally does not end it");
  });

  test("a new Overdrive Ally replaces the one of that ally only", async () => {
    await lend("overdrive-ally", 1, { ally: tokenUuid(allies[0]) });
    await lend("overdrive-ally", 1, { ally: tokenUuid(allies[1]) });
    await inventor.updateResource("clankery-charge", 3);
    await lend("overdrive-ally", 2, { ally: tokenUuid(allies[0]) });
    assert.deepEqual(allies.map(loans), [[2], [1], []]);
    assert.equal(openLoans(inventor).length, 2);
  });

  test("an undo ends the loan and returns only what was paid", async () => {
    await lend("overdrive-ally", 3, { ally: tokenUuid(allies[0]) });
    await undo(inventor);
    await tellGM();
    assert.deepEqual([charge(), loans(allies[0]), openLoans(inventor)], [3, [], []]);
  });

  test("the inventor is not an ally of their own", async () => {
    start({ charge: 5 });
    canvas.tokens.placeables.splice(0, Infinity, inventor.tokens[0]);
    for (const id of ["overdrive-ally", "shared-overdrive", "ubiquitous-overdrive", "assistive-gadgets"]) {
      assert.equal(await useAction(inventor, id), false);
    }
    assert.deepEqual(warnings(), Array(4).fill("CLANKERY.Support.NoAlly"));
    assert.equal(asked.length, 0);
  });

  test("Ubiquitous Overdrive is paid once and refunded once", async () => {
    start({ charge: 5 });
    await inventor.setFlag(MODULE_ID, "allies", [allies[0].uuid, allies[2].uuid]);
    await lend("ubiquitous-overdrive", 4, { "Amiri-token": true, "Kyra-token": true });
    assert.deepEqual(asked[0].fields.map(({ label }) => label), ["Amiri", "Kyra"]);
    assert.deepEqual(allies.map(loans), [[4], [], [4]]);
    assert.equal(charge(), 1);
    world.asUser("gm");
    await game.combat.deleteCombatant(allies[0]);
    await settle();
    assert.deepEqual([charge(), loans(allies[2])], [1, [4]], "the loan goes on without the first ally");
    await game.combat.deleteCombatant(allies[2]);
    await settle();
    assert.equal(charge(), 4);
    world.asUser("player");
    await inventor.updateResource("clankery-charge", 5);
    assert.equal(await lend("ubiquitous-overdrive", 1, {}), false);
    assert.deepEqual(warnings(), ["CLANKERY.Support.ChooseAllies"]);
    assert.equal(charge(), 5);
  });

  test("the GM refuses a loan that the inventor could not give", async (context) => {
    context.mock.method(console, "warn", () => {});
    const ask = (loan, actor = allies[0]) => runAsOwner(actor, "lend-overdrive", { loan, sourceUuid: inventor.uuid });
    const open = async (id, data) => {
      await openLoan(inventor, { id, entryId: "overdrive-ally", spent: 2, ...data });
      return id;
    };
    assert.equal(await ask("unknown"), null);
    assert.equal(await ask(await open("much", { spent: 6 })), null);
    assert.equal(await ask(await open("none", { spent: 0 })), null);
    assert.equal(await ask(await open("other", { entryId: "explode" })), null);
    await open("legal");
    assert.equal(await ask("legal", makeActor({ charge: null, alliance: "opposition" })), null);
    assert.equal(await ask("legal"), true);
    assert.equal(await ask("legal"), null, "not twice");
    assert.equal(await ask("legal", allies[1]), null, "one ally only");
    assert.deepEqual(allies.map(loans), [[2], [], []]);
  });

  test("the middle automation level links the effect and gives the Charge back with one click", async () => {
    start({ settings: { automation: { "overdrive-ally": "charge" } } });
    await lend("overdrive-ally", 3);
    assert.deepEqual(allies.map(loans), [[], [], []]);
    const [{ message, body, buttons }] = cards;
    assert.match(body, /@UUID\[Compendium/);
    const click = () => actions["regain-loan"]({ message, data: buttons[0].data, actor: inventor });
    world.asUser("gm");
    await click();
    await click();
    assert.equal(charge(), 2);
  });

  test("at that level the click gives nothing back after an undo", async () => {
    start({ settings: { automation: { "overdrive-ally": "charge" } } });
    await lend("overdrive-ally", 3);
    await undo(inventor);
    const [{ message, buttons }] = cards;
    world.asUser("gm");
    await actions["regain-loan"]({ message, data: buttons[0].data, actor: inventor });
    assert.equal(charge(), 3);
  });
});
