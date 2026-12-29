import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { MODULE_ID } from "../scripts/constants.js";
import { getEntry } from "../scripts/core/catalog.js";
import { searingImmunityEffect } from "../scripts/core/effects.js";
import { register as registerGM, runAsOwner } from "../scripts/core/gm.js";
import { installFoundry, makeActor, makeToken, stubModules } from "./helpers/foundry.js";

const actions = {};
const handlers = {};
/** Posts what the real card posts: the flags. The rest of the data is kept for the tests. */
async function postCard(data) {
  cards.push(data);
  const { actor, entry, spent, held, buttons = [], saves = null } = data;
  return ChatMessage.create({
    speaker: { actor: actor.id },
    flags: { [MODULE_ID]: { card: true, actorUuid: actor.uuid, entryId: entry.id, spent, held, buttons, saves, done: [] } },
  });
}
stubModules({
  "scripts/ui/card.js": { postCard, registerCardAction: (name, handler) => (actions[name] = handler) },
  "scripts/flow/use.js": { registerHandler: (name, handler) => (handlers[name] = handler) },
});
const { register } = await import("../scripts/flow/area.js");
const { register: registerSaves } = await import("../scripts/flow/saves.js");

let world, cards, rollTotal;

/** Keeps the formula. The total is set by the test. */
class DamageRoll {
  constructor(formula) {
    this.formula = formula;
  }
  async evaluate() {
    this.total = rollTotal;
    return this;
  }
  toMessage(data) {
    return ChatMessage.create({ ...data, rolls: [{ total: this.total, formula: this.formula }] });
  }
}

beforeEach(() => {
  world = installFoundry({ userId: "player" });
  CONFIG.Dice.rolls = [DamageRoll];
  Object.assign(CONFIG.PF2E, { conditionTypes: { "off-guard": "OffGuard", slowed: "Slowed" } });
  Object.assign(globalThis, { Roll: DamageRoll, canvas: { tokens: { placeables: [] } } });
  delete game.toolbelt;
  [cards, rollTotal] = [[], 14];
  registerGM();
  registerSaves();
  register();
  Hooks.callAll("init");
});

const withOptions = (actor) => {
  for (const item of actor.items) item.getRollOptions = (prefix) => [`${prefix}:slug:${item.slug}`];
  return actor;
};
/** An inventor with the feat of an action, owned by the player. */
function makeInventor({ items = [], entryId = "explode", ...data } = {}) {
  const feat = { type: "feat", slug: entryId, name: getEntry(entryId).name, system: { traits: { value: getEntry(entryId).traits } } };
  const actor = makeActor({ id: "inventor", level: 7, owner: "player", modeOfBeing: "living", items: [feat, ...items], ...data });
  makeToken(actor, { id: "inventor" });
  return withOptions(actor);
}
function makeCreature(id, data = {}) {
  const actor = makeActor({ id, name: id, type: "npc", charge: null, class: null, alliance: "opposition", modeOfBeing: "living", ...data });
  const token = makeToken(actor, { id });
  canvas.tokens.placeables.push(token);
  return token;
}
const target = (...tokens) => (game.user.targets = new Set(tokens));

function makeContext(actor, entryId, { mode = "full", spent = 2, held = 3, ...data } = {}) {
  const token = actor.tokens[0]?.document ?? null;
  const item = actor.items.find((other) => other.slug === entryId);
  return {
    actor, entry: getEntry(entryId), item, token, mode, event: null, held, max: 4, level: actor.level, dc: 25, spent, cost: spent,
    bonusHeld: held, area: null, performer: actor, performerToken: token, fields: {}, virtual: null, ...data,
  };
}
const run = (ctx) => handlers[ctx.entry.handler].run(ctx);
const prepare = (ctx) => handlers[ctx.entry.handler].prepare(ctx);
const warnings = () => world.notifications.map(({ message }) => message.split(" ")[0]);
const rolls = () => game.messages.contents.filter((message) => message.rolls.length);
const cone = (distance) => ({ type: "cone", distance });

describe("areas of damage", () => {
  test("charge mode: a card with links and nothing else", async () => {
    const actor = makeInventor();
    await run(makeContext(actor, "explode", { mode: "charge", area: { type: "emanation", distance: 10 } }));
    const traits = "traits:fire,inventor,manipulate,unstable";
    assert.equal(
      cards[0].body,
      `<p>@Template[emanation|distance:10|${traits}]</p>` +
        `<p>@Damage[(4d6 + 6)[fire]|${traits}|options:area-damage,area-effect]</p>` +
        `<p>@Check[reflex|dc:25|basic|${traits}|options:area-effect]</p>`,
    );
    assert.equal(cards[0].saves, undefined);
    assert.equal(game.messages.size, 1);
  });

  test("full mode: save rows for the targets and a damage roll that belongs to the card", async () => {
    const actor = makeInventor();
    const orc = makeCreature("orc");
    target(orc);
    await run(makeContext(actor, "explode", { area: { type: "emanation", distance: 5 } }));
    const [card, damage] = game.messages.contents;
    const { saves } = cards[0];
    assert.deepEqual([saves.statistic, saves.basic, saves.dc, saves.spent], ["reflex", true, 25, 2]);
    assert.deepEqual(saves.targets, [orc.document.uuid]);
    assert.equal(saves.sourceUuid, actor.uuid);
    assert.equal(cards[0].buttons[0].action, "use-targets");

    assert.equal(damage.rolls[0].formula, "(4d6 + 6)[fire]");
    assert.equal(damage.flags[MODULE_ID].cardId, card.id);
    const { type, options, outcome } = damage.flags.pf2e.context;
    assert.deepEqual([type, outcome], ["damage-roll", null]);
    for (const option of ["area-damage", "item:trait:fire", "item:slug:explode", "self:action:slug:explode"]) {
      assert.ok(options.includes(option), option);
    }
    assert.equal(damage.flags["pf2e-toolbelt"], undefined);
  });

  test("Variable Core changes the damage type of Explode", async () => {
    const actor = makeInventor({ flags: { pf2e: { inventor: { explode: "acid" } } } });
    await run(makeContext(actor, "explode", { area: { type: "emanation", distance: 5 } }));
    assert.equal(rolls()[0].rolls[0].formula, "(4d6 + 6)[acid]");
  });

  test("with Target Helper the rows are only on the damage message", async () => {
    game.toolbelt = { getToolSetting: () => true };
    const orc = makeCreature("orc");
    target(orc);
    await run(makeContext(makeInventor(), "explode", { area: { type: "emanation", distance: 5 } }));
    assert.deepEqual(cards[0].saves.targets, []);
    assert.deepEqual(cards[0].buttons, []);
    const [damage] = rolls();
    const { targets, saveVariants } = damage.flags["pf2e-toolbelt"].targetHelper;
    assert.deepEqual(targets, [orc.document.uuid]);
    assert.deepEqual(saveVariants.null, { statistic: "reflex", dc: 25, basic: true });
    assert.match(damage.flavor, /@Template\[emanation\|distance:5/);
  });

  test("the companion is the origin, the inventor keeps the numbers", async () => {
    const actor = makeInventor();
    const companion = makeActor({ id: "companion", name: "Cog", type: "npc", charge: null, class: null, owner: "player" });
    const token = makeToken(companion, { id: "companion" }).document;
    const item = actor.items.find((other) => other.slug === "explode");
    item.constructor = class {
      constructor(source, { parent }) {
        Object.assign(this, source, { actor: parent, getRollOptions: () => [], getOriginData: () => ({ actor: parent.uuid }) });
      }
    };
    const area = { type: "emanation", distance: 5 };
    await run(makeContext(actor, "explode", { performer: companion, performerToken: token, area }));
    assert.equal(cards[0].actor, companion);
    assert.equal(cards[0].item.actor, companion);
    assert.equal(cards[0].saves.sourceUuid, actor.uuid);
    const [damage] = rolls();
    assert.equal(damage.speaker.actor, "companion");
    assert.equal(damage.flags.pf2e.origin.actor, companion.uuid);
    assert.equal(damage.flags[MODULE_ID].actorUuid, actor.uuid);
  });

  test("the preview follows the amount and the order of spending", async () => {
    const actor = makeInventor({ entryId: "celestial-cacophony" });
    const value = (ctx) => prepare(ctx).preview(2)[0].value;
    assert.equal(value(makeContext(actor, "celestial-cacophony")), "4d6 + 6 fire + 4d6 sonic");
    await game.settings.set(MODULE_ID, "strictOrder", true);
    assert.equal(value(makeContext(actor, "celestial-cacophony")), "4d6 + 2 fire + 4d6 sonic");
    const { preview } = prepare(makeContext(actor, "celestial-cacophony"));
    assert.equal(preview(2, { redundancies: true })[0].value, "4d6 + 4 fire + 4d6 sonic", "with Unstable Redundancies");
  });

  test("Celestial Cacophony explains the burning ground", async () => {
    const actor = makeInventor({ entryId: "celestial-cacophony" });
    await run(makeContext(actor, "celestial-cacophony", { area: cone(20) }));
    assert.match(cards[0].body, /GroundFire @Check\[reflex\|dc:25\|traits:/);
    assert.match(cards[0].body, /@Damage\[\(2d4 \+ 6\)\[persistent,fire\]\]/);
    assert.equal(cards[0].saves.statistic, "fortitude");
  });

  test("Gigavolt offers a cone from 4 Charge", async () => {
    const actor = makeInventor({ entryId: "megavolt", feats: ["gigavolt"] });
    const line = { type: "line", distance: 60 };
    assert.equal(prepare(makeContext(actor, "megavolt")).fields.length, 0);
    assert.equal(prepare(makeContext(actor, "megavolt", { held: 4 })).fields[0].name, "cone");
    const body = async (data) => {
      await run(makeContext(actor, "megavolt", { held: 4, area: line, ...data }));
      return cards.at(-1).body;
    };
    assert.match(await body({ spent: 4, fields: { cone: 25 } }), /@Template\[cone\|distance:25\|/);
    assert.match(await body({ spent: 4, fields: { cone: 90 } }), /@Template\[cone\|distance:60\|/, "never longer than the line");
    const partial = await body({ spent: 3, fields: { cone: 25 } });
    assert.match(partial, /Area\.Gigavolt</);
    assert.doesNotMatch(partial, /cone/);
  });
});

test("Explosive Leap says how far and rolls nothing", async () => {
  const actor = makeInventor({ entryId: "explosive-leap" });
  const ctx = makeContext(actor, "explosive-leap", { spent: 3 });
  assert.match(prepare(ctx).preview(2)[0].value, /{"feet":30}/);
  await run(ctx);
  assert.match(cards[0].stats[0].value, /{"feet":45}/);
  assert.equal(rolls().length, 0);
});

describe("Oil Fire", () => {
  test("asks only when there is more than one target", () => {
    const actor = makeInventor({ entryId: "oil-fire" });
    const [orc, elf] = [makeCreature("orc"), makeCreature("elf")];
    target(orc);
    assert.deepEqual(prepare(makeContext(actor, "oil-fire")).fields, []);
    target(orc, elf);
    const [field] = prepare(makeContext(actor, "oil-fire")).fields;
    assert.deepEqual(field.options.map(({ value }) => value), [orc.document.uuid, elf.document.uuid]);
  });

  test("one row, no damage roll, and the bonus from held Charge", async () => {
    const actor = makeInventor({ entryId: "oil-fire" });
    const [elf, orc] = [makeCreature("elf"), makeCreature("orc")];
    target(elf, orc);
    await run(makeContext(actor, "oil-fire", { fields: { target: orc.document.uuid } }));
    assert.deepEqual(cards[0].saves.targets, [orc.document.uuid]);
    assert.equal(cards[0].buttons, undefined);
    assert.equal(cards[0].saves.basic, false);
    assert.match(cards[0].body, /failure:<\/strong> @Damage\[\(10\)\[persistent,fire\]\]/);
    assert.equal(rolls().length, 0);
  });

  test("without a target, the card offers to add one", async () => {
    await run(makeContext(makeInventor({ entryId: "oil-fire" }), "oil-fire"));
    assert.deepEqual(cards[0].saves.targets, []);
    assert.deepEqual(cards[0].buttons.map(({ action }) => action), ["use-targets"]);
  });
});

describe("Searing Restoration", () => {
  const bleeding = { items: [{ type: "condition", slug: "persistent-damage-bleed" }] };
  const setup = () => makeInventor({ entryId: "searing-restoration" });
  const labels = (ctx) => prepare(ctx).fields[0].options.map(({ label }) => label);

  test("offers living creatures: targets, the inventor and adjacent allies", () => {
    const actor = setup();
    makeCreature("cleric", { alliance: "party" });
    makeCreature("construct", { alliance: "party", modeOfBeing: "construct" });
    makeCreature("healed", { alliance: "party", items: [searingImmunityEffect()] });
    makeCreature("orc");
    makeCreature("far", { alliance: "party" });
    actor.tokens[0].distanceTo = ({ id }) => (id === "far" ? 10 : 5);
    const ctx = makeContext(actor, "searing-restoration");
    assert.deepEqual(labels(ctx), ["Inventor", "cleric"]);
    target(makeCreature("captive", { owner: "player" }));
    assert.equal(labels(ctx)[0], "captive");
  });

  test("stops when there is nobody to heal", () => {
    const actor = setup();
    actor.modeOfBeing = "undead";
    assert.equal(prepare(makeContext(actor, "searing-restoration")), false);
    assert.deepEqual(warnings(), ["CLANKERY.Area.NoHealingTarget"]);
  });

  test("heals once, through the GM when the creature belongs to someone else", async () => {
    const actor = setup();
    const { actor: ally } = makeCreature("cleric", { alliance: "party", ...bleeding });
    const ctx = makeContext(actor, "searing-restoration", { fields: { target: ally.uuid } });
    await run(ctx);
    assert.equal(rolls()[0].rolls[0].formula, "(4d10 + 6)[healing]");
    assert.equal(ally.damageApplied[0].damage, -14);
    assert.equal(ally.damageApplied[0].final, false);
    assert.equal(ally.itemTypes.effect[0].flags[MODULE_ID].effect, "searing-immunity");
    assert.equal(cards[0].buttons[0].action, "bleed-check");

    await run(ctx);
    assert.equal(ally.damageApplied.length, 1, "immune now");
  });

  test("a table can leave the bonus out", async () => {
    await game.settings.set(MODULE_ID, "unstableBonusAll", false);
    const actor = setup();
    const ctx = makeContext(actor, "searing-restoration", { fields: { target: actor.uuid } });
    assert.match(prepare(ctx).preview(2, { fields: {} })[0].value, /^4d10 healing$/);
    await run(ctx);
    assert.equal(rolls()[0].rolls[0].formula, "4d10[healing]");
    const cacophony = makeInventor({ entryId: "celestial-cacophony" });
    await run(makeContext(cacophony, "celestial-cacophony", { area: cone(20) }));
    assert.match(cards.at(-1).body, /@Damage\[\(2d4\)\[persistent,fire\]\]/);
  });

  test("without a GM nothing is rolled for a creature of someone else", async () => {
    const actor = setup();
    const { actor: ally } = makeCreature("cleric", { alliance: "party" });
    game.users.get("gm").active = false;
    assert.equal(await run(makeContext(actor, "searing-restoration", { fields: { target: ally.uuid } })), false);
    assert.equal(game.messages.size, 0);
    assert.deepEqual(warnings(), ["CLANKERY.GM.None"]);
  });

  test("the bleed check has DC 10 and can be tried once", async () => {
    const actor = setup();
    const { actor: ally } = makeCreature("cleric", { alliance: "party", ...bleeding });
    const attempts = [];
    ally.getCondition("persistent-damage-bleed").clone = (changes) => ({ rollRecovery: async () => attempts.push(changes) });
    await run(makeContext(actor, "searing-restoration", { fields: { target: ally.uuid } }));
    const [card] = game.messages.contents;
    const { data } = cards[0].buttons[0];
    await actions["bleed-check"]({ message: card, data });
    await actions["bleed-check"]({ message: card, data });
    assert.deepEqual(attempts, [{ "system.persistent.dc": 10 }]);
  });

  test("the GM's client heals what the last use rolled, once, and nobody else", async (context) => {
    context.mock.method(console, "warn", () => {});
    const actor = setup();
    const [ally, other] = ["cleric", "bard"].map((id) => makeCreature(id, { alliance: "party" }).actor);
    const heal = (creature) => runAsOwner(creature, "heal", { sourceUuid: actor.uuid });
    assert.equal(await heal(ally), null, "not used yet");
    await run(makeContext(actor, "searing-restoration", { fields: { target: ally.uuid } }));
    world.asUser("gm");
    await ally.itemTypes.effect[0].delete();
    world.asUser("player");
    assert.equal(await heal(ally), null, "already healed");
    assert.equal(await heal(other), null);
    assert.deepEqual([ally, other].map(({ damageApplied }) => damageApplied.length), [1, 0]);
  });

  test("the GM's client refuses more than the dice can roll", async (context) => {
    context.mock.method(console, "warn", () => {});
    const { actor: ally } = makeCreature("cleric", { alliance: "party" });
    const actor = setup();
    for (rollTotal of [0, 49]) {
      await run(makeContext(actor, "searing-restoration", { fields: { target: ally.uuid } }));
    }
    // Level 7 with a maximum of 4 Charges: a message that claims more does not raise the limit.
    rollTotal = 89;
    await run(makeContext(actor, "searing-restoration", { spent: 100, fields: { target: ally.uuid } }));
    assert.equal(ally.damageApplied.length, 0);
  });

  test("the GM's client refuses a bleed check that no card offers", async (context) => {
    context.mock.method(console, "warn", () => {});
    const actor = setup();
    const { actor: ally } = makeCreature("cleric", { alliance: "party", ...bleeding });
    const { actor: other } = makeCreature("bard", { alliance: "party", items: [...bleeding.items, searingImmunityEffect()] });
    other.getCondition("persistent-damage-bleed").clone = () => ({ rollRecovery: async () => {} });
    await run(makeContext(actor, "searing-restoration", { fields: { target: ally.uuid } }));
    const [{ id: messageId }] = game.messages.contents;
    assert.equal(await runAsOwner(other, "bleed-check", { messageId, sourceUuid: actor.uuid }), null);
    assert.equal(await runAsOwner(ally, "bleed-check", { messageId: "none", sourceUuid: actor.uuid }), null);
  });

  test("charge mode: links only", async () => {
    const actor = setup();
    const ctx = makeContext(actor, "searing-restoration", { mode: "charge" });
    assert.equal(prepare(ctx).fields, undefined);
    await run(ctx);
    assert.match(cards[0].body, /@Damage\[\(4d10 \+ 6\)\[healing\]\|traits:[\w,]+\].*@Check\[flat\|dc:10\]/);
    assert.equal(game.messages.size, 1);
  });
});

describe("Haphazard Repair", () => {
  const weapon = (value, max = 40) => ({ type: "weapon", slug: "hammer", name: "Hammer", id: "hammer", system: { hp: { value, max }, hardness: 5 } });
  const setup = (...items) =>
    makeInventor({
      entryId: "haphazard-repair", feats: ["weapon-innovation"], items, flags: { pf2e: { innovationId: "hammer" } }, crafting: { rank: 2 },
    });
  const repair = (actor, outcome) => {
    actor.skills.crafting.outcomes.push(outcome);
    return run(makeContext(actor, "haphazard-repair", { spent: 3, fields: { dc: 23 } }));
  };
  const hp = (actor) => actor.items.get("hammer").system.hp.value;

  test("suggests the DC of the level, without a choice for one innovation", () => {
    const actor = setup(weapon(10));
    const { fields, preview } = prepare(makeContext(actor, "haphazard-repair"));
    assert.deepEqual(fields.map(({ name, value }) => [name, value]), [["dc", 23]]);
    assert.deepEqual(preview().map(({ value }) => value), ['CLANKERY.Area.HitPoints {"amount":15}', 'CLANKERY.Area.HitPoints {"amount":30}']);
  });

  test("stops when nothing is damaged or the item is destroyed", () => {
    for (const value of [40, 0]) assert.equal(prepare(makeContext(setup(weapon(value)), "haphazard-repair")), false);
    assert.deepEqual(new Set(warnings()), new Set(["CLANKERY.Area.NothingToRepair"]));
  });

  for (const [outcome, expected] of [["criticalSuccess", 40], ["success", 25], ["failure", 10], ["criticalFailure", 1]]) {
    test(`${outcome}: from 10 to ${expected} of 40`, async () => {
      const actor = setup(weapon(10));
      assert.notEqual(await repair(actor, outcome), false);
      assert.equal(hp(actor), expected);
      assert.equal(cards.length, 1);
      assert.equal(actor.skills.crafting.calls[0].dc.value, 23);
    });
  }

  test("a closed dialog changes nothing", async () => {
    const actor = setup(weapon(10));
    assert.equal(await repair(actor, null), false);
    assert.equal(hp(actor), 10);
    assert.equal(cards.length, 0);
  });

  test("a weapon without Hit Points only gets the text", async () => {
    const actor = setup(weapon(0, 0));
    await repair(actor, "success");
    assert.match(cards[0].body, /Area\.Repaired {&quot;name&quot;:&quot;Hammer&quot;,&quot;amount&quot;:15}/);
    assert.equal(hp(actor), 0);
  });

  const withCompanion = (id = "companion", value = 5) => {
    const system = { traits: { value: ["construct", "minion"] }, attributes: { hp: { value, max: 60 } } };
    return makeActor({ id, name: "Companion", type: "npc", charge: null, class: null, owner: "player", system });
  };
  const constructInventor = () => makeInventor({ entryId: "haphazard-repair", feats: ["construct-innovation"], crafting: { rank: 1 } });

  test("a construct companion regains Hit Points", async () => {
    const actor = constructInventor();
    const companion = withCompanion();
    await repair(actor, "success");
    assert.equal(companion.damageApplied[0].damage, -10);
    assert.equal(companion.damageApplied[0].final, true);
  });

  test("a companion whose token has its own Hit Points: repairs the token", async () => {
    const actor = constructInventor();
    const companion = withCompanion("companion", 60);
    const body = withCompanion("body");
    await actor.setFlag(MODULE_ID, "companion", companion.uuid);
    companion.getActiveTokens = () => [makeToken(body, { id: "body" })];
    assert.equal(prepare(makeContext(actor, "haphazard-repair")).fields.length, 1);
    await repair(actor, "success");
    assert.deepEqual([companion, body].map(({ damageApplied }) => damageApplied.length), [0, 1]);
  });

  test("the GM's client repairs only the companion, only by the amounts of the action, and once", async (context) => {
    context.mock.method(console, "warn", () => {});
    const actor = constructInventor();
    const companion = withCompanion();
    const { actor: ally } = makeCreature("cleric", { alliance: "party" });
    companion.ownership.player = 0;
    await actor.setFlag(MODULE_ID, "companion", companion.uuid);
    const ask = (creature, amount) => runAsOwner(creature, "repair", { amount, sourceUuid: actor.uuid });
    assert.equal(await ask(companion, 10), null, "not used yet");
    await ChatMessage.create({ flags: { [MODULE_ID]: { actorUuid: actor.uuid, entryId: "haphazard-repair", done: [] } } });
    for (const amount of [0, 11, -13, 1.5, "10"]) assert.equal(await ask(companion, amount), null, String(amount));
    assert.equal(await ask(ally, -5), null);
    assert.equal(await ask(companion, -12), true);
    assert.equal(await ask(companion, 10), null, "already repaired");
    assert.deepEqual([companion, ally].map(({ damageApplied }) => damageApplied.length), [1, 0]);
  });

  test("charge mode: the check and the amounts", async () => {
    await run(makeContext(setup(), "haphazard-repair", { mode: "charge", fields: { dc: 23 } }));
    assert.match(cards[0].body, /@Check\[crafting\|dc:23\|traits:inventor,unstable\|options:action:repair\]/);
    assert.match(cards[0].body, /"success":15,"crit":30/);
  });
});
