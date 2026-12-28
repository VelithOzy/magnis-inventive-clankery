import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { MODULE_ID } from "../scripts/constants.js";
import { getCharge } from "../scripts/core/state.js";
import { installFoundry, makeActor, makeCombat, makeToken, stubModules } from "./helpers/foundry.js";

const cards = [];
const actions = {};
const answers = [];
const asked = [];
stubModules({
  "scripts/ui/card.js": {
    registerCardAction: (name, handler) => (actions[name] = handler),
    postCard: async (data) => {
      cards.push(data);
      return ChatMessage.create({ flags: { [MODULE_ID]: { card: true, actorUuid: data.actor.uuid, done: [] } } });
    },
  },
  "scripts/ui/dialog.js": {
    promptSpend: async (ctx, config) => {
      asked.push({ id: ctx.entry.id, ...config });
      return answers.shift() ?? null;
    },
    promptChoice: async () => null,
  },
});
const { useAction } = await import("../scripts/flow/use.js");
const { freeMines, register } = await import("../scripts/flow/mines.js");
const { mortarFormula, register: registerMortar } = await import("../scripts/flow/mortar.js");

let world, inventor, target;
function start(settings = {}) {
  world = installFoundry({ settings });
  for (const list of [cards, answers, asked]) list.length = 0;
  CONFIG.Dice.rolls = [
    class DamageRoll {
      constructor(formula) {
        this.formula = formula;
      }
      async evaluate() {
        return this;
      }
      toMessage = (data) => ChatMessage.create({ ...data, rolls: [this] });
    },
  ];
  register();
  registerMortar();
  const items = ["xidao-sea-mine-drop", "load-light-mortar", "launch-light-mortar"].map((slug) => ({ type: "feat", slug, getRollOptions: () => [] }));
  inventor = makeActor({ level: 9, charge: 2, owner: "player", feats: ["armor-innovation", "light-mortar-innovation"], items });
  makeToken(inventor);
  makeCombat([inventor]);
  target = makeToken(makeActor({ name: "Ogre", type: "npc", charge: null, class: null }));
}
beforeEach(() => start());

const state = (key) => inventor.getFlag(MODULE_ID, key);
const charge = () => getCharge(inventor).value;
const warnings = () => world.notifications.map(({ message }) => message.split(" ")[0]);
const damageMessages = () => world.messages.filter((message) => message.flags.pf2e?.context?.type === "damage-roll");
const answer = (spent, fields = {}) => answers.push({ spent, fields });

describe("sea mines", () => {
  const place = async (spent, free) => {
    answer(spent, { free });
    return useAction(inventor, "xidao-sea-mine-drop");
  };
  const detonate = (card) => actions.detonate({ data: card.buttons[0].data, actor: inventor });

  test("daily mines cost nothing and run out", async () => {
    assert.equal(freeMines(inventor), 4);
    assert.equal(await place(1, 3), true);
    assert.equal(freeMines(inventor), 1);
    assert.equal(charge(), 1);
    assert.deepEqual(cards[0].stats, [{ label: "CLANKERY.Mines.Total", value: 4 }]);
    assert.equal(asked[0].fields[0].max, 4);
  });

  test("a table ruling asks for held Charge before the daily mines", async () => {
    start({ strictMines: true });
    assert.equal(freeMines(inventor), 4);
    await inventor.updateResource("clankery-charge", 0);
    assert.equal(freeMines(inventor), 0);
    assert.equal(await place(0, 1), false);
    assert.deepEqual(warnings(), ["CLANKERY.Use.NotEnough"]);
  });

  test("an empty choice places nothing", async () => {
    assert.equal(await place(0, 0), false);
    assert.deepEqual(warnings(), ["CLANKERY.Mines.ChooseOne"]);
    assert.equal(state("mines"), undefined);
  });

  test("each mine explodes once, with the bonus of the Charge held when it was placed", async () => {
    await place(1, 1);
    game.user.targets.add(target);
    const [placed] = cards;
    assert.equal(charge(), 1, "paid");
    await detonate(placed);
    const blast = cards[1];
    assert.deepEqual(blast.saves.targets, [target.document.uuid]);
    assert.deepEqual([blast.saves.statistic, blast.saves.basic, blast.saves.dc], ["reflex", true, 20]);
    const [damage] = damageMessages();
    assert.equal(damage.rolls[0].formula, "(4d4 + 4)[bludgeoning],1d4[piercing]");
    assert.ok(world.messages.has(damage.flags[MODULE_ID].cardId), "Apply on the card looks for the damage by this id");
    assert.ok(damage.flags.pf2e.context.options.includes("area-damage"));

    await detonate(placed);
    await detonate(placed);
    assert.equal(damageMessages().length, 2);
    assert.deepEqual(warnings(), ["CLANKERY.Mines.NoneLeft"]);
  });

  test("a new use makes older mines inert", async () => {
    await place(1, 0);
    await place(1, 0);
    await detonate(cards[0]);
    assert.deepEqual(warnings(), ["CLANKERY.Mines.Inert"]);
    assert.equal(state("mines").left, 1);
  });

  test("only the owner detonates", async () => {
    await place(1, 0);
    inventor.ownership = {};
    world.asUser("player");
    await detonate(cards[0]);
    assert.equal(damageMessages().length, 0);
  });

  test("rest brings back the daily mines", async () => {
    await place(0, 4);
    assert.equal(freeMines(inventor), 0);
    Hooks.callAll("pf2e.restForTheNight", inventor);
    assert.equal(freeMines(inventor), 4);
  });

  test("the middle automation level posts links and rolls nothing", async () => {
    start({ automation: { "xidao-sea-mine-drop": "charge" } });
    await place(1, 0);
    await detonate(cards[0]);
    assert.match(cards[1].body, /@Damage\[\(4d4 \+ 4\)\[bludgeoning\],1d4\[piercing\]\|/);
    assert.match(cards[1].body, /@Check\[reflex\|dc:20\|basic\|/);
    assert.equal(cards[1].saves, undefined);
    assert.equal(damageMessages().length, 0);
  });
});

describe("light mortar", () => {
  const load = async (overdrive = true) => {
    answer(0, { overdrive });
    return useAction(inventor, "load-light-mortar");
  };
  const launch = async () => {
    answer(0);
    return useAction(inventor, "launch-light-mortar");
  };

  test("damage follows the level and the Charge held", () => {
    const formula = (level, held, options) => mortarFormula(makeActor({ level, ...options }), held);
    assert.equal(formula(1, 0), "2d6[bludgeoning]");
    assert.deepEqual([4, 5, 9, 13, 17].map((level) => formula(level, 0)[0]), ["2", "3", "4", "5", "6"]);
    assert.equal(formula(5, 3), "(3d6 + 3)[bludgeoning]");
    const boosted = { feats: ["offensive-boost"], flags: { pf2e: { inventor: { offensiveBoost: "acid" } } } };
    assert.equal(formula(5, 0, boosted), "3d6[bludgeoning],1d6[acid]");
  });

  test("loading rolls an Overdrive check only if the player wants it", async () => {
    const { calls } = inventor.skills.crafting;
    await load();
    assert.equal(calls.length, 1);
    assert.equal(state("mortar").loaded, true);
    assert.equal(charge(), 3);
    await launch();
    await load(false);
    assert.equal(calls.length, 1);
    assert.deepEqual(asked.at(-1).fields, [], "no Overdrive action left to offer");
  });

  test("a loaded mortar is not loaded again, and an empty one is not launched", async () => {
    assert.equal(await launch(), false);
    await load();
    assert.equal(await load(), false);
    assert.deepEqual(warnings(), ["CLANKERY.Mortar.NotLoaded", "CLANKERY.Mortar.AlreadyLoaded"]);
  });

  test("loading is not tracked when the module does not handle Launch", async () => {
    start({ automation: { "launch-light-mortar": "off" } });
    await load();
    answers.length = 0;
    assert.equal(await load(), true);
  });

  test("launches once per round at the current targets", async () => {
    game.user.targets.add(target);
    await load(false);
    assert.equal(await launch(), true);
    assert.equal(damageMessages()[0].rolls[0].formula, "(4d6 + 2)[bludgeoning]");
    assert.deepEqual(cards.at(-1).saves.targets, [target.document.uuid]);
    assert.match(cards.at(-1).body, /burst\|distance:10/);
    assert.equal(charge(), 2, "a Launch costs no Charge");

    await load(false);
    assert.equal(await launch(), false);
    assert.deepEqual(warnings(), ["CLANKERY.Mortar.AlreadyLaunched"]);
    await game.combat.setTurn(2, 0);
    assert.equal(await launch(), true);
  });

  test("offers Recoiling Relocation after the Launch", async () => {
    const [feat] = await inventor.createEmbeddedDocuments("Item", [{ type: "feat", slug: "recoiling-relocation" }]);
    await load(false);
    answer(0);
    answer(2);
    await useAction(inventor, "launch-light-mortar");
    assert.equal(charge(), 0);
    assert.deepEqual([cards.at(-1).item, cards.at(-1).spent], [feat, 2]);
    assert.match(cards.at(-1).stats[0].value, /"feet":20/);
  });

  test("Target Helper gets the targets on the damage message", async () => {
    game.toolbelt = { getToolSetting: () => true };
    game.user.targets.add(target);
    await load(false);
    await launch();
    assert.deepEqual(cards.at(-1).saves.targets, []);
    const { targetHelper } = damageMessages()[0].flags["pf2e-toolbelt"];
    assert.deepEqual(targetHelper.targets, [target.document.uuid]);
    assert.deepEqual(targetHelper.saveVariants.null, { statistic: "reflex", dc: 20, basic: true });
  });
});
