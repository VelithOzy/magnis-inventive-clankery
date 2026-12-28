import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { MODULE_ID } from "../scripts/constants.js";
import { getCharge } from "../scripts/core/state.js";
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
    promptSpend: async (_ctx, config) => {
      const { options, fields } = config;
      // Like the real one: nothing is asked when there is nothing to choose.
      if (!options.at(-1) && !fields.length) return { spent: 0, fields: {} };
      asked.push(config);
      return answers.shift() ?? null;
    },
    promptChoice: async () => null,
  },
});
const { useAction } = await import("../scripts/flow/use.js");
const { effectsOf, reactionReady, recordReaction, register } = await import("../scripts/flow/reactions.js");
const { register: registerMortar } = await import("../scripts/flow/mortar.js");

const HP = "system.attributes.hp.value";
const TEMP = "system.attributes.hp.temp";
const PROMPTS = ["negate-damage", "geobukseon-retaliation", "electrify-armor", "magical-sensors"];
let world, inventor, ogre;

function start({ settings = {}, userId = "player", feats = [], charge = 4 } = {}) {
  world = installFoundry({ settings, userId });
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
  globalThis.document = {
    createElement: () => ({
      addEventListener(_type, listener) {
        this.click = (entry) => listener({ target: { closest: () => ({ dataset: { entry } }) } });
      },
      remove() {
        this.removed = true;
      },
    }),
  };
  register();
  registerMortar();
  inventor = makeActor({
    level: 18, charge, owner: "player", feats: ["armor-innovation", ...feats],
    items: PROMPTS.map((slug) => ({ type: "feat", slug, getRollOptions: () => [] })),
    system: { attributes: { hp: { value: 50, temp: 0 }, resistances: [] } },
  });
  makeToken(inventor);
  ogre = makeActor({ name: "Ogre", type: "npc", charge: null, class: null, alliance: "opposition" });
  makeToken(ogre, { id: "ogre", playersCanSeeName: true });
  makeCombat([inventor, ogre]);
}
beforeEach(() => start());

const charge = () => getCharge(inventor).value;
const warnings = () => world.notifications.map(({ message }) => message.split(" ")[0]);
const damageMessages = () => world.messages.filter((message) => message.flags.pf2e?.context?.type === "damage-roll");
const answer = (spent, fields = {}) => answers.push({ spent, areaIndex: 0, fields });

/** What PF2e does when damage is applied: updates the actor, then posts a message. */
async function hurt(actor, updates, { total = null, options = [], ...applied } = {}) {
  if (total) Hooks.callAll("updateActor", actor, {}, { damageTaken: total }, game.user.id);
  const list = Object.entries(updates).map(([path, value]) => ({ path, value }));
  const appliedDamage = { uuid: actor.uuid, isHealing: false, updates: list, ...applied };
  const data = { visible: true, flags: { pf2e: { context: { type: "damage-taken", options }, appliedDamage } } };
  Hooks.call("preCreateChatMessage", { flags: data.flags, updateSource: (changes) => foundry.utils.mergeObject(data, changes) });
  return ChatMessage.create(data);
}
/** The buttons that this client adds to a message. */
function render(message) {
  const sections = [];
  Hooks.callAll("renderChatMessageHTML", message, { querySelector: () => ({ append: (section) => sections.push(section) }) });
  return sections;
}
const offered = (message) => render(message).flatMap(({ innerHTML }) => [...String(innerHTML).matchAll(/data-entry="([\w-]+)"/g)].map(([, id]) => id));

describe("offers", () => {
  test("damage taken offers both reactions to the player", async () => {
    const message = await hurt(inventor, { [HP]: 20 });
    assert.deepEqual(offered(message), ["negate-damage", "geobukseon-retaliation"]);
    world.asUser("gm");
    assert.deepEqual(offered(message), [], "the GM has a player for this inventor");
  });

  test("only what the inventor can pay for", async () => {
    start({ charge: 2 });
    assert.deepEqual(offered(await hurt(inventor, { [HP]: 20 })), ["negate-damage"]);
    start({ charge: 0 });
    assert.deepEqual(offered(await hurt(inventor, { [HP]: 20 })), []);
    start({ settings: { automation: { "negate-damage": "off" } } });
    assert.deepEqual(offered(await hurt(inventor, { [HP]: 20 })), ["geobukseon-retaliation"]);
  });

  test("nothing for healing, undone damage, other creatures or an older message", async () => {
    assert.deepEqual(offered(await hurt(inventor, { [HP]: -5 }, { isHealing: true })), []);
    assert.deepEqual(offered(await hurt(inventor, { [HP]: 5 }, { isReverted: true })), []);
    assert.deepEqual(offered(await hurt(ogre, { [HP]: 5 })), []);
    const old = await hurt(inventor, { [HP]: 5 });
    await hurt(inventor, { [HP]: 6 });
    assert.deepEqual(offered(old), []);
  });

  test("one reaction per round", async () => {
    await recordReaction(inventor);
    assert.equal(reactionReady(inventor), false);
    assert.deepEqual(offered(await hurt(inventor, { [HP]: 5 })), []);
    await game.combat.setTurn(2, 0);
    assert.equal(reactionReady(inventor), true);
  });

  test("the button uses the reaction and then goes away", async () => {
    const message = await hurt(inventor, { [HP]: 20 });
    const [section] = render(message);
    await section.click("negate-damage");
    assert.equal(section.removed, undefined, "a closed dialog keeps it");
    answer(2);
    await section.click("negate-damage");
    assert.equal(section.removed, true);
    assert.equal(inventor.damageApplied[0].damage, -20);
    assert.deepEqual(offered(message), []);
  });

  test("a spell offers Magical Sensors during an encounter", async () => {
    const cast = (actor) =>
      ChatMessage.create({ visible: true, speaker: { actor: actor.id }, flags: { pf2e: { origin: { rollOptions: ["origin:action:slug:cast-a-spell"] } } } });
    assert.deepEqual(offered(await cast(ogre)), ["magical-sensors"]);
    assert.deepEqual(offered(await cast(inventor)), []);
    await game.combat.delete();
    assert.deepEqual(offered(await cast(ogre)), []);
  });
});

describe("Negate Damage", () => {
  const negate = (spent, trigger, fields) => {
    answer(spent, fields);
    return useAction(inventor, "negate-damage", { trigger });
  };

  test("gives back 10 HP per Charge, and never more than was taken", async () => {
    await negate(1, { messageId: (await hurt(inventor, { [HP]: 34 })).id });
    assert.equal(inventor.damageApplied[0].damage, -10);
    assert.equal(inventor.damageApplied[0].final, true);
    assert.equal(charge(), 3);
    await negate(3, { messageId: (await hurt(inventor, { [HP]: 12 })).id });
    assert.equal(inventor.damageApplied[1].damage, -12);
  });

  test("damage below 0 HP is prevented first", async () => {
    const { id } = await hurt(inventor, { [HP]: 20 }, { total: 50 });
    await negate(4, { messageId: id });
    assert.equal(inventor.damageApplied[0].damage, -10, "10 damage is left, so 20 HP becomes 10");
    const low = await hurt(inventor, { [HP]: 5 }, { total: 60 });
    await inventor.updateResource("clankery-charge", 1);
    await negate(1, { messageId: low.id });
    assert.equal(inventor.damageApplied.length, 1, "still enough damage to fall");
  });

  test("temporary Hit Points come back last", async () => {
    const { id } = await hurt(inventor, { [TEMP]: 8, [HP]: 6 });
    await negate(1, { messageId: id });
    assert.equal(inventor.damageApplied[0].damage, -6);
    assert.equal(inventor.system.attributes.hp.temp, 4);
  });

  test("answers a message only once", async () => {
    const trigger = { messageId: (await hurt(inventor, { [HP]: 30 })).id };
    assert.equal(await negate(1, trigger), true);
    assert.equal(await negate(1, trigger), false);
    assert.deepEqual(warnings(), ["CLANKERY.Reactions.Answered"]);
    assert.equal(inventor.damageApplied.length, 1);
    assert.equal(charge(), 3);
  });

  test("from the console the player chooses the last damage or damage still to come", async () => {
    const { id } = await hurt(inventor, { [HP]: 30 });
    await negate(1, null, { answer: "" });
    assert.deepEqual(asked[0].fields[0].options.map(({ value }) => value), [id, ""]);
    assert.equal(inventor.damageApplied.length, 0);
    assert.match(cards[0].body, /ReduceFirst/);
    await negate(1, null, { answer: id });
    assert.equal(inventor.damageApplied[0].damage, -10);
  });

  test("the middle automation level gives a button that works once", async () => {
    start({ settings: { automation: { "negate-damage": "charge" } } });
    const { id } = await hurt(inventor, { [HP]: 30 });
    await negate(2, { messageId: id });
    assert.equal(inventor.damageApplied.length, 0);
    const [{ message, buttons }] = cards;
    const click = () => actions["give-back"]({ message, data: buttons[0].data, actor: inventor });
    world.asUser("gm");
    await click();
    await click();
    assert.deepEqual(inventor.damageApplied.map(({ damage }) => damage), [-20]);
  });
});

describe("Geobukseon Retaliation", () => {
  const retaliate = async (updates, { physical = true, options = ["item:damage:type:slashing"], spent = 3 } = {}) => {
    const message = await hurt(inventor, updates, { options });
    answer(spent, { physical });
    await useAction(inventor, "geobukseon-retaliation", { trigger: { messageId: message.id } });
  };

  test("resists the damage that triggered it, and hits everyone around", async () => {
    await retaliate({ [HP]: 20 });
    assert.equal(asked[0].fields[0].value, true, "slashing damage is physical");
    assert.equal(inventor.damageApplied[0].damage, -3);
    const [effect] = effectsOf(inventor, "geobukseon-retaliation");
    assert.deepEqual(effect.system.rules.map(({ value }) => value), [4, 3]);
    assert.equal(damageMessages()[0].rolls[0].formula, "(3d4 + 8)[piercing],3[persistent,fire]");
    assert.match(cards[0].body, /emanation\|distance:5/);
    assert.equal(charge(), 1);
  });

  test("an older resistance does not add up", async () => {
    inventor.system.attributes.resistances = [{ type: "slashing", value: 2 }, { type: "fire", value: 10 }];
    await retaliate({ [HP]: 20 });
    assert.equal(inventor.damageApplied[0].damage, -1);
  });

  test("other damage is not reduced, and a second use replaces the effect", async () => {
    await retaliate({ [HP]: 20 }, { physical: false, options: ["item:damage:type:fire"] });
    assert.equal(asked[0].fields[0].value, false);
    assert.equal(inventor.damageApplied.length, 0);
    await inventor.updateResource("clankery-charge", 4);
    await retaliate({ [HP]: 20 }, { spent: 4 });
    assert.deepEqual(effectsOf(inventor, "geobukseon-retaliation").map(({ system }) => system.rules[1].value), [4]);
  });
});

describe("Electrify Armor", () => {
  const HIT = ["item:melee", "item:category:unarmed"];
  const attack = async ({ outcome = "success", options = HIT, isReroll = false } = {}) => {
    const target = { actor: inventor.uuid, token: inventor.tokens[0].document.uuid };
    await ChatMessage.create({ token: ogre.tokens[0].document, flags: { pf2e: { context: { type: "attack-roll", outcome, options, target, isReroll } } } });
    await settle();
  };
  const activate = async (options) => {
    start({ userId: "gm", ...options });
    answer(3);
    await useAction(inventor, "electrify-armor");
  };

  test("a melee hit rolls the damage on one client", async () => {
    await activate();
    await attack();
    assert.equal(damageMessages()[0].rolls[0].formula, "(1d8 + 8)[electricity]");
    assert.match(damageMessages()[0].flavor, /Ogre/);
    world.asUser("player");
    await attack();
    assert.equal(damageMessages().length, 1, "the GM is connected and answers");
  });

  test("misses, reach and ranged weapons do nothing", async () => {
    await activate({ feats: ["revolutionary-innovation"] });
    await attack({ outcome: "failure" });
    await attack({ options: ["item:melee", "item:trait:reach"] });
    await attack({ options: ["item:ranged"] });
    assert.equal(damageMessages().length, 0);
    await attack({ outcome: "criticalSuccess", options: ["item:melee"] });
    assert.equal(damageMessages()[0].rolls[0].formula, "(2d8 + 8)[electricity]");
  });

  test("a reroll and the middle automation level post a button", async () => {
    await activate();
    await attack({ isReroll: true });
    assert.deepEqual(cards.at(-1).buttons.map(({ action }) => action), ["electrify"]);
    await activate({ settings: { automation: { "electrify-armor": "charge" } } });
    await attack();
    assert.equal(cards.length, 2);
    assert.equal(damageMessages().length, 0);
    await actions.electrify({ actor: inventor });
    assert.equal(damageMessages()[0].rolls[0].formula, "(1d8 + 8)[electricity]");
  });

  test("a table can leave the bonus out", async () => {
    await activate({ settings: { unstableBonusAll: false } });
    await attack();
    assert.equal(damageMessages()[0].rolls[0].formula, "1d8[electricity]");
  });

  test("ends with the effect", async () => {
    await activate();
    effectsOf(inventor, "electrify-armor")[0].expired = true;
    await attack();
    await actions.electrify({ actor: inventor });
    assert.equal(damageMessages().length, 0);
    assert.deepEqual(warnings(), ["CLANKERY.Reactions.ElectrifyEnded"]);
  });

  test("ends when the armor innovation is taken off", async () => {
    await activate();
    await inventor.createEmbeddedDocuments("Item", [{ _id: "suit", type: "armor", isEquipped: true }], { keepId: true });
    inventor.flags.pf2e = { innovationId: "suit" };
    await attack();
    assert.equal(damageMessages().length, 1);
    inventor.items.get("suit").isEquipped = false;
    await attack();
    await actions.electrify({ actor: inventor });
    assert.equal(damageMessages().length, 1);
    assert.deepEqual(warnings(), ["CLANKERY.Reactions.ElectrifyEnded"]);
  });
});

describe("Magical Sensors", () => {
  const spell = (data) => ({ isOfType: (type) => type === "spell", rarity: "common", ...data });
  const cast = (item) =>
    ChatMessage.create({ visible: true, item, speaker: { actor: ogre.id }, flags: { pf2e: { origin: { rollOptions: ["origin:action:slug:cast-a-spell"] } } } });
  const sense = (message) => useAction(inventor, "magical-sensors", { trigger: { messageId: message.id } });
  const checks = () => inventor.skills.crafting.calls;

  test("a secret check against the DC of the spell, then the Overdrive check", async () => {
    await sense(await cast(spell({ rank: 4, rarity: "rare" })));
    const [recognize, overdrive] = checks();
    assert.deepEqual(recognize.dc, { value: 28, visible: false });
    assert.deepEqual(recognize.traits, ["secret"]);
    assert.ok(recognize.extraRollOptions.includes("secret"));
    assert.ok(overdrive.extraRollOptions.includes("clankery:overdrive-check"));
    assert.equal(reactionReady(inventor), false);
  });

  test("a closed roll dialog uses nothing", async () => {
    inventor.skills.crafting.outcomes.push(null);
    assert.equal(await sense(await cast(spell({ rank: 1 }))), false);
    assert.equal(checks().length, 1);
    assert.equal(reactionReady(inventor), true);
  });

  test("works without an Overdrive action left, but gains nothing", async () => {
    await inventor.setFlag(MODULE_ID, "round", { key: `${game.combat.id}:1`, used: 5, crit: false });
    assert.equal(await sense(await cast(spell({ rank: 1 }))), true);
    assert.equal(checks().length, 1);
  });

  test("the middle automation level leaves the check to the player", async () => {
    start({ settings: { automation: { "magical-sensors": "charge" } } });
    await sense(await cast(spell({ rank: 1 })));
    assert.match(cards[0].body, /@Check\[crafting\|traits:secret/);
    assert.equal(checks().length, 1, "only the Overdrive check");
  });
});
