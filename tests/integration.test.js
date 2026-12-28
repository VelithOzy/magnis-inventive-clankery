/**
 * Whole flows through the real main.js: nothing of the module is replaced. Only Foundry is a mock, the dice are scripted,
 * and `answers` holds what the player does in each window. The items are the ones in packs-src and the texts are real.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { HOOKS, MODULE_ID } from "../scripts/constants.js";
import { entries, getEntry } from "../scripts/core/catalog.js";
import { entryUuid, officialUuid } from "../scripts/core/ids.js";
import { flatten, mergeLanguages } from "../tools/build.mjs";
import { installFoundry, makeActor, makeCombat, makeToken, postCheck, settle } from "./helpers/foundry.js";

/* Files of the module --------------------------------------------------------------------------------------------- */

const ROOT = new URL("..", import.meta.url);
const texts = flatten(mergeLanguages().languages.en);
const packs = new Map(
  ["features", "feats", "actions"].flatMap((folder) =>
    readdirSync(new URL(`packs-src/${folder}`, ROOT)).map((file) => {
      const source = JSON.parse(readFileSync(new URL(`packs-src/${folder}/${file}`, ROOT), "utf8"));
      return [source._stats.compendiumSource, source];
    })));
const packItem = (id) => packs.get(entryUuid(getEntry(id)));
const inCompendium = ({ _id, ...source }) => ({
  ...source, id: _id, actor: null, slug: source.system.slug, uuid: source._stats.compendiumSource,
  toObject: () => structuredClone({ _id, ...source }),
  getOriginData: () => ({ uuid: source._stats.compendiumSource, type: source.type, rollOptions: [] }),
  getRollOptions: () => [],
});

/* Windows --------------------------------------------------------------------------------------------------------- */

/** Only what the module asks of an element. */
const fake = (data = {}) => ({
  innerHTML: "", textContent: "", style: { setProperty() {} }, listeners: {},
  addEventListener(type, listener) {
    this.listeners[type] = listener;
  },
  querySelector: () => null,
  querySelectorAll: () => [],
  ...data,
});
const attributes = (tag) => Object.fromEntries([...tag.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, key, value]) => [key, value ?? true]));

/** The form controls in some markup: their value, and which values the player may choose. */
function controlsIn(markup) {
  const controls = {};
  for (const [, tag] of markup.matchAll(/<input ([^>]*)>/g)) {
    const { type, name, value, checked, disabled } = attributes(tag);
    const control = (controls[name] ??= { type, value: null, legal: [] });
    if (type === "number") control.value = value;
    if (type === "checkbox") Object.assign(control, { value: checked ? "on" : null, legal: ["on", null] });
    if (type === "radio" && checked) control.value = value;
    if (type === "radio" && !disabled) control.legal.push(value);
  }
  for (const [, tag, body] of markup.matchAll(/<select ([^>]*)>([^]*?)<\/select>/g)) {
    const options = [...body.matchAll(/<option ([^>]*)>/g)].map(([, option]) => attributes(option));
    const { value } = options.find(({ selected }) => selected) ?? options[0];
    controls[attributes(tag).name] = { type: "select", value, legal: options.map((option) => option.value) };
  }
  return controls;
}

/** What the player does in the windows, in order: an object fills in a form, a text clicks that choice, false cancels, null closes. */
let answers;
/** Every window that was opened. */
let windows;

async function wait({ window: { title }, content, buttons, render }) {
  const markup = String(content.innerHTML ?? content);
  const answer = answers.shift();
  const opened = { title, markup };
  windows.push(opened);
  assert.notEqual(answer, undefined, `nobody answers the window "${title}"`);
  // As in Foundry: a button gives what its callback returns, or its own name when that is null or undefined.
  const pressButton = async (name) => {
    const { action, callback } = buttons.find((each) => each.action === name);
    return (await callback?.()) ?? action;
  };
  if (!render) return answer === null ? null : pressButton(answer ? "confirm" : "cancel");

  const form = fake({ values: controlsIn(markup) });
  const [areas, preview, button] = [fake(), fake(), fake()];
  const choices = [...markup.matchAll(/data-index="(\d+)"[^]*?<strong>([^<]*)<\/strong>/g)].map(([, index, label]) =>
    fake({ dataset: { index }, label }));
  const parts = {
    form, "[data-part=areas]": areas, "[data-part=redundancies]": fake(), "button[data-action=confirm]": button, ".clankery-preview": preview,
  };
  let closed = false;
  render(null, {
    element: fake({ querySelector: (selector) => parts[selector] ?? null, querySelectorAll: () => choices }),
    close: () => (closed = true),
  });
  if (answer === null) return null;
  if (answer === false) return pressButton("cancel");
  if (typeof answer === "string") {
    const choice = choices.find(({ label }) => label === answer);
    assert.ok(choice, `"${answer}" is not offered in "${title}"`);
    choice.listeners.click();
    assert.ok(closed);
    return null;
  }
  for (const [name, value] of Object.entries(answer)) {
    const control = { ...controlsIn(String(areas.innerHTML)), ...form.values }[name];
    assert.ok(control, `"${title}" does not ask for ${name}`);
    const text = value === true ? "on" : String(value);
    if (control.type !== "number") assert.ok(control.legal.includes(text), `${name} = ${text} is not legal in "${title}"`);
    form.values[name] = { ...control, value: text };
    form.listeners.input();
  }
  opened.preview = String(preview.innerHTML).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return pressButton("confirm");
}

class ApplicationV2 {
  constructor({ position }) {
    this.position = position;
  }
  async render() {
    // Set first: a window that is closed while it draws stays closed, as in Foundry.
    const first = !this.rendered;
    this.rendered = true;
    this.context = await this._prepareContext();
    if (first) await this._onFirstRender(this.context, {});
    return this;
  }
  async _onFirstRender() {}
  async close() {
    this.rendered = false;
  }
}
/** Presses a button of the console. */
const pressConsole = (app, action, dataset = {}) => app.constructor.DEFAULT_OPTIONS.actions[action].call(app, { detail: 1 }, { dataset });

/* The table ------------------------------------------------------------------------------------------------------- */

class DamageRoll {
  total = 20;
  constructor(formula, _data, _options) {
    this.formula = formula;
  }
  async evaluate() {
    return this;
  }
  alter(multiplier) {
    return Object.assign(new DamageRoll(this.formula), { total: this.total * multiplier });
  }
  toMessage(data) {
    return ChatMessage.create({ ...data, rolls: [this] });
  }
}

const NativeFormData = globalThis.FormData;
const table = (active) => [{ id: "gm", name: "GM", isGM: true }, { id: "player", name: "Player", active }, { id: "friend", name: "Friend", active }];
const [SOLO, TABLE] = [table(false), table(true)];
let world, api, runs = 0;

/** Starts a world as Foundry does. In SOLO only the GM is connected and plays the inventor. */
async function start({ users = SOLO, userId = "gm", before = () => {} } = {}) {
  world = installFoundry({ users, userId });
  [answers, windows] = [[], []];
  Object.assign(CONFIG.PF2E, { saves: { reflex: "Reflex" }, conditionTypes: { "off-guard": "Off-Guard", slowed: "Slowed" } });
  CONFIG.Dice.rolls = [DamageRoll];
  Object.assign(foundry.utils, { debounce: (fn) => fn });
  Object.assign(foundry.applications.api, { ApplicationV2, HandlebarsApplicationMixin: (Base) => Base, DialogV2: { wait } });
  const localize = (key, data = {}) => (texts.get(key) ?? key).replace(/\{(\w+)\}/g, (match, name) => data[name] ?? match);
  Object.assign(game.i18n, { localize, format: localize });
  game.keybindings = { register() {} };
  for (const user of game.users) user.settings = {};
  const { fromUuid } = globalThis;
  Object.assign(globalThis, {
    canvas: { tokens: { placeables: [], controlled: [] } },
    document: { createElement: () => fake(), querySelectorAll: () => [] },
    requestAnimationFrame() {},
    fromUuid: async (uuid) => (packs.has(uuid) ? inCompendium(packs.get(uuid)) : fromUuid(uuid)),
    FormData: class extends NativeFormData {
      constructor(form) {
        super();
        for (const [name, { value }] of Object.entries(form?.values ?? {})) if (value !== null) this.append(name, value);
      }
    },
  });
  await import(`../scripts/main.js?run=${++runs}`);
  before();
  for (const hook of ["init", "setup", "ready"]) Hooks.callAll(hook);
  ({ api } = game.modules.get(MODULE_ID));
}
beforeEach(() => start());

afterEach(() => {
  const shown = [
    ...world.messages.map(({ content = "", flavor = "" }) => content + flavor),
    ...world.notifications.map(({ message }) => message),
    ...windows.map(({ title, markup, preview }) => title + markup + preview),
  ].join("\n");
  assert.deepEqual(shown.replace(/@Localize\[[^\]]*\]/g, "").match(/CLANKERY\.[\w.]+/g), null, "a text without translation was shown");
  assert.deepEqual(answers, [], "a window that the test expected did not open");
});

function place(actor) {
  const token = makeToken(actor);
  canvas.tokens.placeables.push(token);
  return token;
}
function makeCreature(name, data = {}) {
  const actor = makeActor({ name, type: "npc", charge: null, class: null, alliance: "opposition", ...data });
  actor.getContextualClone = () => ({ getSelfRollOptions: () => [], applyDamage: (args) => actor.applyDamage(args) });
  return Object.assign(actor, { token: place(actor).document });
}
const target = (...actors) => (game.user.targets = new Set(actors.map(({ tokens }) => tokens[0])));

/** What the rule elements of the actor do to a Strike at this moment, read as the system reads them. */
function strikeRules(actor) {
  const rules = actor.items.contents.flatMap((item) => item.system.rules);
  const held = rules.filter(({ path }) => path === "flags.system.clankery.held").reduce((sum, { value }) => sum + value, 0);
  const flat = rules.filter(({ key, selector }) => key === "FlatModifier" && selector === "strike-damage");
  const extra = flat.filter(({ slug }) => slug === "unstable-strike").reduce((sum, { value }) => sum + value, 0);
  return {
    bonus: api.getCharge(actor).value + held + extra,
    dice: rules.filter(({ key }) => key === "DamageDice").reduce((sum, { diceNumber }) => sum + diceNumber, 0),
    overdrive: rules.some(({ option }) => option === "self:effect:overdrive-success"),
  };
}

/** The damage rolls of Strikes, each with the rules that counted for it. */
let strikes;
/** A Strike of the system. `attacks` scripts its results; "closed" means that the player closed the roll window. */
function strike(actor, item) {
  const speaker = { actor: actor.id };
  const attacks = [];
  const roll = async ({ target: aim }) => {
    const outcome = attacks.shift() ?? "success";
    if (outcome === "closed") return null;
    const context = { type: "attack-roll", outcome: aim ? outcome : null, identifier: `${item.id}.melee`, traits: ["attack"], options: [] };
    await ChatMessage.create({ speaker, flags: { pf2e: { context, origin: { type: "weapon", uuid: item.uuid }, modifiers: [{ type: "item", modifier: 2, enabled: true }] } } });
    return {};
  };
  const damage = (outcome) => async () => {
    strikes.push({ outcome, checks: checks(actor).length, ...strikeRules(actor) });
    const context = { type: "damage-roll", sourceType: "attack", outcome, options: [] };
    await ChatMessage.create({ speaker, rolls: [new DamageRoll("1d8")], flags: { pf2e: { context, origin: { type: "weapon", uuid: item.uuid } } } });
    return {};
  };
  const variants = Array(3).fill({ roll });
  return {
    type: "strike", slug: item.slug, label: item.name, item, ready: true, totalModifier: 17, variants, attacks,
    damage: damage("success"), critical: damage("criticalSuccess"),
  };
}

/** An inventor with a hammer as innovation, and with these actions and feats of our compendiums. */
function makeInventor(ids = [], { level = 9, feats = ["weapon-innovation"], ...data } = {}) {
  strikes = [];
  const hammer = { _id: "hammer", type: "weapon", name: "Hammer", category: "martial", isMelee: true };
  const actor = makeActor({
    name: "Brakka", level, charge: null, owner: "player", feats, items: [hammer, ...["overdrive", ...ids].map(packItem)],
    flags: { pf2e: { innovationId: "hammer" } }, system: { movement: { speeds: { land: { value: 25 } } }, attributes: { resistances: [] } }, ...data,
  });
  place(actor);
  actor.system.actions = [strike(actor, actor.items.get("hammer"))];
  return actor;
}

/** Starts an encounter with the inventor's turn. At a full table the GM does that. */
async function fight(actor, { charge: amount = 0, others = [] } = {}) {
  const user = game.user.id;
  world.asUser("gm");
  const combat = makeCombat([actor, ...others], { round: 0 });
  await combat.setTurn(1, 0);
  await settle();
  await api.setCharge(actor, amount);
  await settle();
  world.asUser(user);
  return combat;
}

const charge = (actor) => api.getCharge(actor).value;
const checks = (actor) => actor.skills.crafting.calls;
const flag = (actor, key) => actor.getFlag(MODULE_ID, key) ?? null;
const effects = (actor, kind) => actor.itemTypes.effect.filter((effect) => effect.flags[MODULE_ID]?.effect === kind);
const notices = () => world.notifications.map(({ message }) => message);
const cards = () => world.messages.filter((message) => message.flags[MODULE_ID]?.card);
const damageRolls = () => world.messages.filter((message) => message.flags[MODULE_ID]?.cardId || message.flags.pf2e?.context?.domains?.includes("healing"));
const formulas = () => damageRolls().map(({ rolls }) => rolls[0].formula);
const fired = (hook) => world.hookLog.filter(([name]) => name === hook).map(([, , ...args]) => args);

/** The buttons of a card that this user sees, drawn by the real card code. */
function show(message) {
  let live, click;
  const card = fake({
    querySelector: (selector) => (selector === ".clankery-card__live" ? live : null),
    append: (element) => (live = element),
    addEventListener: (_type, listener) => (click = listener),
  });
  Hooks.callAll("renderChatMessageHTML", message, fake({ querySelector: (selector) => (selector === ".clankery-card" ? card : null) }));
  const buttons = [...String(live.innerHTML).matchAll(/<button ([^>]*)>/g)].map(([, tag]) => {
    const { "data-clankery-action": clankeryAction, "data-index": index, "data-target": uuid, disabled = false } = attributes(tag);
    return { dataset: { clankeryAction, ...(index && { index }), ...(uuid && { target: uuid }) }, disabled };
  });
  return { buttons, click, find: (action, actor) =>
    buttons.find(({ dataset }) => dataset.clankeryAction === action && (!actor || dataset.target === actor.token.uuid)) };
}
async function press(message, action, actor) {
  const { find, click } = show(message);
  const button = find(action, actor);
  assert.ok(button && !button.disabled, `the card has no button ${action}`);
  await click({ target: { closest: () => button }, shiftKey: false });
  await settle();
}

/* Tests ----------------------------------------------------------------------------------------------------------- */

describe("loading", () => {
  test("the public API is there after init", () => {
    assert.deepEqual(Object.keys(api).sort(), [
      "CATALOG", "HOOKS", "getCharge", "modifyCharge", "openConsole", "restore", "retool", "rollOverdriveCheck", "setCharge", "undo", "useAction",
    ]);
    assert.equal(api.HOOKS, HOOKS);
  });

  test("Trigger Engine finds our nodes even if its init runs before ours", async () => {
    let nodes;
    await start({
      before() {
        globalThis.triggerEngine = { TriggerNode: class {} };
        Hooks.callAll("triggerEngine.registerNodes", (_engine, _application, list) => (nodes = list));
        delete globalThis.triggerEngine;
      },
    });
    assert.equal(nodes.length, 13);
  });

  test("every handler, card button and GM operation that is named somewhere exists", () => {
    const files = readdirSync(new URL("scripts", ROOT), { recursive: true }).filter((file) => file.endsWith(".js"));
    const source = files.map((file) => readFileSync(new URL(`scripts/${file.replaceAll("\\", "/")}`, ROOT), "utf8")).join("\n");
    const all = (pattern) => new Set([...source.matchAll(pattern)].map(([, name]) => name));
    const missing = (used, known) => [...used].filter((name) => !known.has(name));
    const handlers = new Set(entries().map(({ handler }) => handler).filter(Boolean));
    assert.deepEqual(missing(handlers, all(/registerHandler\("([\w-]+)"/g)), []);
    const dialogButtons = new Set(["confirm", "cancel"]);
    const buttons = [...all(/\baction: "([\w-]+)"/g), ...all(/data-clankery-action="([\w-]+)"/g), ...all(/ button\("([\w-]+)"/g)];
    assert.deepEqual(missing(buttons, all(/registerCardAction\("([\w-]+)"/g).union(dialogButtons)), []);
    assert.deepEqual(missing(all(/runAsOwner\([^"\n]*"([\w-]+)"/g), all(/registerOp\("([\w-]+)"/g)), []);
  });
});

describe("Overdrive checks", () => {
  test("a success gains 1 Charge and uses the round's action", async () => {
    const hero = makeInventor(["fiddling-movement"]);
    const combat = await fight(hero);
    assert.equal(await api.useAction(hero, "fiddling-movement"), true);
    await settle();
    assert.equal(charge(hero), 1);
    assert.equal(effects(hero, "overdrive")[0].badge.value, 1);
    assert.deepEqual(fired(HOOKS.overdriveCheck), [["success", 1, "fiddling-movement", "gm"]]);
    assert.deepEqual([fired(HOOKS.chargeGained).length, fired(HOOKS.overdriveStarted).length], [1, 1]);

    assert.equal(await api.useAction(hero, "fiddling-movement"), false, "the limit of the round");
    assert.equal(checks(hero).length, 1);
    assert.match(notices()[0], /No Overdrive check left/i);
    await combat.setTurn(2, 0);
    await settle();
    assert.equal(await api.useAction(hero, "fiddling-movement"), true, "a new round");
    assert.equal(charge(hero), 2);
  });

  test("a critical success gives one more check in the round, but only one", async () => {
    const hero = makeInventor(["fiddling-movement"]);
    await fight(hero);
    hero.skills.crafting.outcomes.push("criticalSuccess", "criticalSuccess");
    const used = [];
    for (let i = 0; i < 3; i++) used.push(await api.useAction(hero, "fiddling-movement"));
    assert.deepEqual([used, charge(hero), checks(hero).length], [[true, true, false], 2, 2]);
  });

  test("a Hero Point changes the Charge only by the difference", async () => {
    const hero = makeInventor(["fiddling-movement"]);
    await fight(hero, { charge: 2 });
    await api.useAction(hero, "fiddling-movement");
    const { identifier, options } = world.messages.contents.at(-1).flags.pf2e.context;
    const reroll = async (outcome) => {
      await postCheck(hero, { identifier, options, outcome, isReroll: true });
      await settle();
      return charge(hero);
    };
    assert.equal(charge(hero), 3);
    assert.equal(await reroll("criticalSuccess"), 3);
    assert.equal(await api.useAction(hero, "fiddling-movement"), true, "the critical success gives another action");
    assert.equal(charge(hero), 4);
    assert.equal(await reroll("failure"), 4, "the first check is no longer the last one");
  });

  test("a Hero Point that fails takes the Charge back", async () => {
    const hero = makeInventor(["fiddling-movement"]);
    await fight(hero, { charge: 2 });
    await api.useAction(hero, "fiddling-movement");
    const { identifier, options } = world.messages.contents.at(-1).flags.pf2e.context;
    await postCheck(hero, { identifier, options, outcome: "failure", isReroll: true });
    await settle();
    assert.equal(charge(hero), 2);
  });
});

describe("Explode", () => {
  test("2 of 4 Charge at a full table: formula, saves, damage once, cost", async () => {
    await start({ users: TABLE, userId: "player" });
    const hero = makeInventor(["explode"], { feats: ["weapon-innovation", "breakthrough-innovation"] });
    const [ogre, goblin] = ["Ogre", "Goblin"].map((name) => makeCreature(name));
    await fight(hero, { charge: 4, others: [ogre, goblin] });
    target(ogre, goblin);
    answers.push({ spent: 2, area: 1 });
    assert.equal(await api.useAction(hero, "explode"), true);

    assert.match(windows[0].preview, /6d6 \+ 8 fire/);
    assert.deepEqual(formulas(), ["(6d6 + 8)[fire]"]);
    assert.equal(charge(hero), 2);
    assert.deepEqual(fired(HOOKS.unstableUsed), [["explode", 2, 4, "player"]]);
    const [card] = cards();
    assert.match(card.content, /Template\[emanation\|distance:10/);
    assert.equal(show(card).find("roll-save"), undefined, "the player does not roll for the GM's creatures");

    world.asUser("gm");
    ogre.saves.reflex.outcomes.push("criticalFailure");
    goblin.saves.reflex.outcomes.push("success");
    await press(card, "roll-all-saves");
    assert.equal(ogre.saves.reflex.calls[0].dc.value, 20);
    await Promise.all([press(card, "apply-damage", ogre), press(card, "apply-damage", ogre)]);
    await press(card, "apply-damage", goblin);
    const taken = [ogre, goblin].map(({ damageApplied }) => damageApplied.map(({ damage }) => damage.total));
    assert.deepEqual(taken, [[40], [10]], "two clicks at once still apply it one time");
    assert.equal(show(card).find("apply-damage"), undefined);
  });

  test("a window that is cancelled or closed changes nothing", async () => {
    const hero = makeInventor(["explode", "explosive-leap"]);
    await fight(hero, { charge: 3 });
    const before = world.messages.contents.length;
    for (const id of ["explode", "explosive-leap"]) {
      for (const answer of [false, null]) {
        answers.push(answer);
        assert.equal(await api.useAction(hero, id), false, `${id}, ${answer}`);
      }
    }
    assert.deepEqual([charge(hero), flag(hero, "undo"), world.messages.contents.length], [3, null, before]);
    assert.deepEqual(notices(), []);
  });

  test("the three automation levels", async () => {
    const hero = makeInventor(["explode"]);
    await fight(hero, { charge: 4 });
    const setLevel = (level) => game.settings.set(MODULE_ID, "automation", { explode: level });

    await setLevel("off");
    await api.useAction(hero, "explode");
    assert.match(cards()[0].content, /@Localize\[CLANKERY\.Item\.explode\]/);
    assert.deepEqual([charge(hero), windows.length], [4, 0]);

    await setLevel("charge");
    answers.push({ spent: 1 });
    await api.useAction(hero, "explode");
    assert.match(cards()[1].content, /@Damage\[\(3d6 \+ 8\)\[fire\]\|/);
    assert.match(cards()[1].content, /@Check\[reflex\|dc:20\|basic\|/);
    assert.deepEqual([charge(hero), formulas()], [3, []]);

    await setLevel("full");
    answers.push({ spent: 3 });
    await api.useAction(hero, "explode");
    assert.deepEqual([charge(hero), formulas()], [0, ["(9d6 + 6)[fire]"]]);
  });

  test("Unstable Redundancies pays 1, and then rests for 10 minutes", async () => {
    const hero = makeInventor(["explode", "unstable-redundancies"]);
    await fight(hero, { charge: 4 });
    answers.push({ spent: 3, redundancies: true }, { spent: 2 });
    await api.useAction(hero, "explode");
    assert.deepEqual([charge(hero), formulas()], [3, ["(9d6 + 8)[fire]"]]);
    await api.useAction(hero, "explode");
    assert.equal(charge(hero), 1);
    assert.deepEqual(windows.map(({ markup }) => markup.includes('name="redundancies"')), [true, false]);
  });

  test("in exploration it counts an assumed Charge and pays nothing", async () => {
    const hero = makeInventor(["explode"]);
    const app = await api.openConsole(hero);
    app.assumed = 2;
    answers.push({ spent: 2 });
    await pressConsole(app, "use", { entry: "explode" });
    assert.deepEqual([charge(hero), formulas(), flag(hero, "undo")], [0, ["(6d6 + 4)[fire]"], null]);
    app.assumed = null;
    await pressConsole(app, "use", { entry: "explode" });
    assert.equal(formulas().length, 1, "without it there is no Charge to spend");
  });
});

describe("Strikes", () => {
  async function ready(id, amount) {
    const hero = makeInventor([id]);
    const ogre = makeCreature("Ogre");
    await fight(hero, { charge: amount, others: [ogre] });
    target(ogre);
    answers.push({});
    return hero;
  }

  test("Kinetic Strike: a critical hit rolls the damage first and helps the check", async () => {
    const hero = await ready("kinetic-strike", 2);
    hero.system.actions[0].attacks.push("criticalSuccess");
    assert.equal(await api.useAction(hero, "kinetic-strike"), true);
    assert.deepEqual(strikes, [{ outcome: "criticalSuccess", checks: 0, bonus: 2, dice: 0, overdrive: true }]);
    assert.deepEqual(checks(hero)[0].modifiers.map(({ type, modifier }) => [type, modifier]), [["item", 2]]);
    await settle();
    assert.equal(charge(hero), 4, "1 from the critical hit, after its damage, and 1 from the check");
  });

  test("Kinetic Strike: a miss still gives the check", async () => {
    const hero = await ready("kinetic-strike", 0);
    hero.system.actions[0].attacks.push("failure");
    assert.equal(await api.useAction(hero, "kinetic-strike"), true);
    assert.deepEqual([strikes, checks(hero).length, charge(hero)], [[], 1, 1]);
  });

  test("Kinetic Strike: a closed attack roll uses nothing", async () => {
    const hero = await ready("kinetic-strike", 1);
    hero.system.actions[0].attacks.push("closed");
    assert.equal(await api.useAction(hero, "kinetic-strike"), false);
    assert.deepEqual([checks(hero).length, charge(hero), flag(hero, "undo"), flag(hero, "round")], [0, 1, null, null]);
  });

  test("Megaton Strike: the last Charge still counts for the damage", async () => {
    const hero = await ready("megaton-strike", 3);
    answers = [{ spent: 3 }];
    assert.equal(await api.useAction(hero, "megaton-strike"), true);
    await settle();
    assert.deepEqual(strikes, [{ outcome: "success", checks: 0, bonus: 6, dice: 3, overdrive: true }]);
    assert.deepEqual(strikeRules(hero), { bonus: 0, dice: 0, overdrive: false });
    assert.deepEqual([charge(hero), hero.itemTypes.effect.length], [0, 0]);
  });
});

describe("encounters", () => {
  test("Charge starts at 0, is lost at the end, and the console opens", async () => {
    const hero = makeInventor(["fiddling-movement"]);
    await api.setCharge(hero, 3, { force: true });
    const combat = await fight(hero);
    assert.equal(charge(hero), 0);
    const app = await api.openConsole(hero);
    assert.deepEqual([app.actor, app.context.inCombat, app.context.held], [hero, true, 0]);

    await api.useAction(hero, "fiddling-movement");
    await settle();
    assert.equal(effects(hero, "overdrive").length, 1);
    await combat.delete();
    await settle();
    assert.deepEqual([charge(hero), effects(hero, "overdrive").length, flag(hero, "undo")], [0, 0, null]);
    assert.equal(await api.modifyCharge(hero, 1).then(({ delta }) => delta), 0, "no Charge outside encounters");
  });

  test("the start of a turn offers Clockwork Celerity", async () => {
    const hero = makeInventor(["clockwork-celerity"]);
    const combat = await fight(hero, { charge: 3 });
    answers.push({});
    await combat.setTurn(2, 0);
    await settle();
    await settle();
    assert.deepEqual([charge(hero), effects(hero, "quickened").length], [1, 1]);
  });
});

describe("undo in the console", () => {
  test("gives back Charge and Unstable Redundancies", async () => {
    const hero = makeInventor(["explode", "unstable-redundancies"]);
    await fight(hero, { charge: 4 });
    answers.push({ spent: 4, redundancies: true });
    await api.useAction(hero, "explode");
    const app = await api.openConsole(hero);
    assert.equal(app.context.undo, "Undo Explode");
    await pressConsole(app, "undo");
    assert.deepEqual([charge(hero), flag(hero, "redundancies"), flag(hero, "undo")], [4, null, null]);
    assert.equal((await api.openConsole(hero)).context.undo, null);
  });

  test("gives back mines", async () => {
    const hero = makeInventor(["xidao-sea-mine-drop"], { feats: ["armor-innovation"] });
    await fight(hero, { charge: 1 });
    answers.push({ spent: 1, "field.free": 4 });
    await api.useAction(hero, "xidao-sea-mine-drop");
    assert.deepEqual([flag(hero, "mines").used, flag(hero, "mines").left], [4, 5]);
    await pressConsole(await api.openConsole(hero), "undo");
    assert.deepEqual([charge(hero), flag(hero, "mines")], [1, null]);
    await press(cards()[0], "detonate");
    assert.deepEqual(formulas(), [], "the mines that were taken back do not explode");
  });

  test("drops a Strike that waits for its damage", async () => {
    await game.settings.set(MODULE_ID, "automation", { "megaton-strike": "charge" });
    const hero = makeInventor(["megaton-strike"]);
    await fight(hero, { charge: 3 });
    target(makeCreature("Ogre"));
    answers.push({ spent: 3 });
    await api.useAction(hero, "megaton-strike");
    assert.deepEqual(strikeRules(hero), { bonus: 6, dice: 3, overdrive: true });
    await pressConsole(await api.openConsole(hero), "undo");
    await settle();
    assert.deepEqual(strikeRules(hero), { bonus: 3, dice: 0, overdrive: true });
  });
});

describe("damage that a later click applies", () => {
  async function applyTo(ogre, card) {
    ogre.saves.reflex.outcomes.push("failure");
    await press(card, "roll-save", ogre);
    await press(card, "apply-damage", ogre);
    return ogre.damageApplied.map(({ damage }) => damage.formula);
  }

  test("sea mines", async () => {
    const hero = makeInventor(["xidao-sea-mine-drop"], { feats: ["armor-innovation"] });
    const ogre = makeCreature("Ogre");
    await fight(hero, { charge: 2, others: [ogre] });
    answers.push({ spent: 1, "field.free": 0 });
    await api.useAction(hero, "xidao-sea-mine-drop");
    target(ogre);
    await press(cards()[0], "detonate");
    assert.deepEqual(await applyTo(ogre, cards()[1]), ["(4d4 + 4)[bludgeoning],1d4[piercing]"]);
  });

  test("Geobukseon Retaliation", async () => {
    const hero = makeInventor(["geobukseon-retaliation"], { feats: ["armor-innovation"] });
    const ogre = makeCreature("Ogre");
    await fight(hero, { charge: 4, others: [ogre] });
    target(ogre);
    answers.push({ spent: 3 });
    await api.useAction(hero, "geobukseon-retaliation");
    assert.deepEqual(await applyTo(ogre, cards()[0]), ["(3d4 + 8)[piercing],3[persistent,fire]"]);
    assert.equal(effects(hero, "geobukseon-retaliation").length, 1);
  });
});

describe("creatures of other players", () => {
  let hero, amiri;
  beforeEach(async () => {
    await start({ users: TABLE, userId: "player" });
    hero = makeInventor(["overdrive-ally", "searing-restoration"]);
    amiri = makeCreature("Amiri", { type: "character", owner: "friend", alliance: "party", modeOfBeing: "living" });
    await fight(hero, { charge: 4, others: [amiri] });
  });

  test("Overdrive Ally reaches them through the GM, and the Charge comes back", async () => {
    answers.push({ spent: 3, "field.ally": amiri.token.uuid });
    assert.equal(await api.useAction(hero, "overdrive-ally"), true);
    assert.equal(amiri.isOwner, false);
    const [loan] = effects(amiri, "ally-overdrive");
    assert.deepEqual([charge(hero), loan.badge.value], [1, 3]);

    world.asUser("gm");
    await loan.delete();
    await settle();
    assert.equal(charge(hero), 3, "all but 1");
  });

  test("Searing Restoration heals them", async () => {
    answers.push({ spent: 2, "field.target": amiri.uuid });
    assert.equal(await api.useAction(hero, "searing-restoration"), true);
    assert.deepEqual(formulas(), ["(6d10 + 8)[healing]"]);
    assert.deepEqual(amiri.damageApplied.map(({ damage }) => damage), [-20]);
    assert.equal(charge(hero), 2);
  });

  test("the GM's client refuses what the rules do not allow", async (context) => {
    context.mock.method(console, "warn", () => {});
    const ask = (op, data) => game.users.activeGM.query(`${MODULE_ID}.run`, { op, actorUuid: amiri.uuid, data: { sourceUuid: hero.uuid, ...data } });
    assert.equal(await ask("lend-overdrive", { loan: "none" }), null);
    assert.equal(await ask("heal", {}), null);
    assert.equal(await ask("repair", { amount: 10 }), null);
    assert.deepEqual([amiri.itemTypes.effect.length, amiri.damageApplied], [0, []]);
  });
});

test("with two constructs the player chooses the companion once, and can change it in the console", async () => {
  const hero = makeInventor(["explode"], { feats: ["construct-innovation"] });
  const system = { traits: { value: ["construct", "minion"] } };
  const [rust, gear] = ["Rust", "Gear"].map((name) => makeCreature(name, { owner: "player", alliance: "party", system }));
  await fight(hero, { charge: 4 });
  answers.push("Gear", { spent: 1, performer: 1 }, { spent: 1 });
  await api.useAction(hero, "explode");
  await api.useAction(hero, "explode");
  await settle();
  assert.deepEqual(cards().map(({ speaker }) => speaker.actor), [gear.id, hero.id]);
  assert.equal(effects(gear, "companion-overdrive")[0].badge.value, 2);

  const app = await api.openConsole(hero);
  assert.equal(app.context.companion, "Companion: Gear");
  answers.push("Rust");
  await pressConsole(app, "companion");
  await settle();
  assert.deepEqual([rust, gear].map((actor) => effects(actor, "companion-overdrive").length), [1, 0]);
});

test("an official inventor is retooled and plays with Charge", async () => {
  strikes = [];
  const official = (id, type) => {
    const uuid = officialUuid(getEntry(id));
    return { _id: id, type, name: getEntry(id).name, _stats: { compendiumSource: uuid }, system: { slug: getEntry(id).slug, location: null, level: { value: 1 } } };
  };
  const items = [
    { type: "class", name: "Inventor", _stats: { compendiumSource: "Compendium.pf2e.classes.Item.30qVs46dVNflgQNx" }, system: { keyAbility: { value: ["int"], selected: "int" } } },
    official("overdrive", "feat"), official("explode-feature", "feat"), official("explode", "action"),
  ];
  const hero = makeActor({ name: "Brakka", level: 5, class: null, charge: null, feats: ["weapon-innovation"], items, system: { movement: { speeds: { land: { value: 25 } } } } });
  place(hero);
  assert.equal(api.getCharge(hero), null);
  answers.push({});
  assert.equal(await api.retool(hero), true);
  assert.deepEqual(api.getCharge(hero), { value: 0, max: 3 });

  await fight(hero);
  await api.useAction(hero, "fiddling-movement");
  answers.push({});
  assert.equal(await api.useAction(hero, "explode"), true, "with 1 Charge there is no amount to choose");
  assert.deepEqual([formulas(), charge(hero)], [["(2d6 + 2)[fire]"], 0]);

  // There is one console for all tests, so the one of an earlier test may still be open.
  await (await api.openConsole(hero)).close();
  const app = await api.openConsole(hero);
  const { fromUuid } = globalThis;
  const plain = (uuid) => ({ toObject: () => ({ _id: "official", type: "action", name: "Overdrive", flags: {}, system: { rules: [], level: { value: 1 } }, _stats: { compendiumSource: uuid } }) });
  globalThis.fromUuid = async (uuid) => (uuid.startsWith("Compendium.pf2e.") ? plain(uuid) : fromUuid(uuid));
  answers.push({});
  assert.equal(await api.restore(hero), true);
  await settle();
  assert.equal(api.getCharge(hero), null);
  assert.equal(app.rendered, false, "the console has nothing left to show");
});
