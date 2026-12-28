import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, test } from "node:test";
import { MODULE_ID } from "../scripts/constants.js";
import { getEntry, usable } from "../scripts/core/catalog.js";
import { maxCharge, spendOptions } from "../scripts/core/rules.js";
import { installFoundry, makeActor, makeCombat, makeToken, stubModules } from "./helpers/foundry.js";

stubModules({
  "scripts/flow/use.js": { useAction: async () => true },
  "scripts/flow/mines.js": { freeMines: (actor) => actor.freeMines ?? 0 },
  "scripts/flow/retool.js": { canRetool: () => false, retool: async () => {} },
});
installFoundry();
const { html, raw } = await import("../scripts/ui/html.js");
const { actionGlyph, chargeState, controlKind, gauge, KINDS, motionClass, needleAngle, scale } = await import("../scripts/ui/gauge.js");
const { actionGroups, ClankeryConsole, consoleContext, register: registerConsole } = await import("../scripts/ui/console.js");
const { previewLines, promptChoice, promptSpend, readSpend, spendMarkup } = await import("../scripts/ui/dialog.js");
const { liveMarkup, postCard } = await import("../scripts/ui/card.js");
const { saveWorkshop, workshopGroups } = await import("../scripts/ui/workshop.js");
const { register: registerSheet } = await import("../scripts/ui/sheet.js");
const settings = await import("../scripts/core/settings.js");
const { useOverdriveSlot } = await import("../scripts/core/state.js");

let world;
beforeEach(() => {
  world = installFoundry();
  CONFIG.PF2E.saves = { reflex: "PF2E.SavesReflex" };
  settings.register();
  Hooks.callAll("init");
});

const count = (markup, pattern) => String(markup).split(pattern).length - 1;
const action = (id, data = {}) => ({ type: "action", slug: id, name: getEntry(id).name, flags: { [MODULE_ID]: { action: id } }, ...data });
const inventor = (ids = [], data = {}) =>
  makeActor({ level: 9, charge: 2, owner: "player", feats: ["weapon-innovation"], items: ids.map((id) => action(id)), ...data });
const formOf = (entries) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(entries)) data.append(name, value);
  return data;
};

describe("html", () => {
  test("escapes values, keeps trusted markup, joins lists and drops empty values", () => {
    const name = `<img src=x onerror="hack('&')">`;
    assert.equal(String(html`<b>${name}</b>`), "<b>&lt;img src=x onerror=&quot;hack(&#39;&amp;&#39;)&quot;&gt;</b>");
    assert.equal(String(html`${[1, 2].map((n) => html`<i>${n}</i>`)}${null}${undefined}${false}${0}${raw("<hr>")}`), "<i>1</i><i>2</i>0<hr>");
  });
});

describe("gauge", () => {
  test("has exactly one tick and one number per Charge of the maximum", () => {
    for (let level = 1; level <= 20; level++) {
      const max = maxCharge(level);
      const markup = String(gauge({ value: 0, max }));
      const ticks = markup.match(/gauge__ticks" d="([^"]*)"/)[1];
      assert.equal(count(ticks, "M"), max, `level ${level}`);
      assert.equal(count(markup, "clankery-gauge__number"), max, `level ${level}`);
    }
    assert.deepEqual(scale(3), [1, 2, 3]);
  });

  test("puts the needle between empty and the maximum, never past them", () => {
    assert.equal(needleAngle(0, 4), -120);
    assert.equal(needleAngle(2, 4), 0);
    assert.equal(needleAngle(4, 4), 120);
    assert.equal(needleAngle(9, 4), 120);
    assert.equal(needleAngle(-1, 4), -120);
    assert.equal(needleAngle(0, 0), -120);
  });

  test("tells screen readers the value, and shows the state", () => {
    const markup = String(gauge({ value: 3, max: 3 }));
    assert.match(markup, /role="meter".*aria-valuemax="3" aria-valuenow="3"/);
    assert.match(markup, /data-state="full"/);
    assert.equal(chargeState(0, 3), "empty");
    assert.equal(chargeState(1, 3), "charged");
    assert.match(String(gauge({ value: 1, max: 3, variant: "dial" })), /aria-hidden="true">/);
  });

  test("motion follows the setting", async () => {
    assert.equal(motionClass(), "clankery-motion");
    await game.settings.set(MODULE_ID, "motion", false);
    assert.equal(motionClass(), "");
  });

  test("every usable catalog entry has a kind", () => {
    for (const entry of usable()) assert.ok(KINDS.includes(controlKind(entry)), entry.id);
    assert.equal(controlKind(getEntry("kinetic-strike")), "feeds");
    assert.equal(controlKind(getEntry("explode")), "drains");
    assert.equal(controlKind(getEntry("overdrive-ally")), "shares");
    assert.equal(controlKind(getEntry("launch-light-mortar")), "steady");
  });
});

describe("actions on the character sheet", () => {
  /** A row as the system draws it, with only the parts that the module touches. */
  function makeRow(id) {
    const [image, buttons, classes] = [{ src: "systems/pf2e/icons/actions/OneAction.webp" }, [], []];
    const parts = { ".item-image img": image, ".button-group": { append: (button) => buttons.push(button) } };
    return { dataset: { itemId: id }, classList: { add: (name) => classes.push(name) }, querySelector: (selector) => parts[selector] ?? null, image, buttons, classes };
  }
  function render(actor) {
    const rows = actor.items.contents.map(({ id }) => makeRow(id));
    globalThis.document = { createElement: () => ({ addEventListener() {} }) };
    registerSheet();
    Hooks.callAll("renderCharacterSheetPF2e", { actor }, [{ querySelector: () => null, querySelectorAll: () => rows }]);
    delete globalThis.document;
    return Object.fromEntries(actor.items.contents.map(({ slug }, index) => [slug, rows[index]]));
  }
  const items = [
    action("oil-fire", { img: "oil.webp", actionCost: { type: "action", value: 1 } }),
    action("explode", { img: "explode.webp", actionCost: { type: "action", value: 1 } }),
    { type: "action", slug: "stride", img: "stride.webp" },
  ];

  test("our actions show their image and get one button, marked so that the stylesheet hides the others", () => {
    const rows = render(makeActor({ owner: "player", items }));
    assert.equal(rows["oil-fire"].image.src, "oil.webp");
    assert.deepEqual(rows["oil-fire"].classes, ["clankery-action"]);
    assert.deepEqual(rows["oil-fire"].buttons.map(({ className }) => className), ["use-action clankery-use"]);
    assert.match(readFileSync("styles/clankery.css", "utf8"), /\.clankery-action \.button-group \.use-action:not\(\.clankery-use\) \{ display: none; \}/);
    assert.match(rows.stride.image.src, /OneAction/);
    assert.deepEqual([rows.stride.buttons, rows.stride.classes], [[], []]);
  });

  test("someone who may only look sees the image without a button", () => {
    const actor = makeActor({ items });
    world.asUser("player");
    const rows = render(actor);
    assert.equal(rows["oil-fire"].image.src, "oil.webp");
    assert.deepEqual([rows["oil-fire"].buttons, rows["oil-fire"].classes], [[], []]);
  });

  test("the button shows the cost of the item, also when the table has edited it", () => {
    const rows = render(makeActor({ owner: "player", items }));
    assert.equal(getEntry("explode").cost, "2");
    assert.match(String(rows.explode.buttons[0].innerHTML), /One">1</);
  });

  test("costs", () => {
    const glyph = (id, actionCost) => String(actionGlyph(getEntry(id), actionCost === undefined ? undefined : { actionCost })).match(/>(\w)</)?.[1] ?? null;
    assert.deepEqual([glyph("explode"), glyph("explode", null)], ["2", "2"]);
    assert.deepEqual([glyph("explode", { type: "free", value: null }), glyph("explode", { type: "reaction", value: null })], ["F", "R"]);
    assert.equal(glyph("explode", { type: "action", value: 3 }), "3");
  });
});

describe("console", () => {
  const find = (groups, id) => groups.flatMap((group) => group.actions).find((entry) => entry.id === id);

  test("groups the actions the actor has by what they do to Charge", () => {
    const actor = inventor(["explode", "fiddling-movement", "overdrive-ally", "kinetic-strike"]);
    const groups = actionGroups(actor, { held: 2, max: 4, checksLeft: 1, virtual: false });
    assert.deepEqual(
      groups.map(({ kind, actions }) => [kind, actions.map(({ id }) => id)]),
      [["feeds", ["fiddling-movement", "kinetic-strike"]], ["drains", ["explode"]], ["shares", ["overdrive-ally"]]],
    );
    assert.equal(find(groups, "explode").itemId, actor.items.find((item) => item.slug === "explode").id);
  });

  test("leaves out passive feats", () => {
    const actor = inventor(["gigavolt"]);
    assert.deepEqual(actionGroups(actor, { held: 2, max: 4, checksLeft: 1, virtual: false }), []);
  });

  test("says why an action cannot be used", () => {
    const actor = inventor(["explode", "haphazard-repair", "clockwork-celerity"], { charge: 0 });
    const groups = actionGroups(actor, { held: 0, max: 4, checksLeft: 1, virtual: false });
    assert.match(find(groups, "explode").note, /Requirements\.Charge/);
    assert.match(find(groups, "haphazard-repair").note, /Requirements\.FullCharge/);
    assert.ok(groups.flatMap((group) => group.actions).every((entry) => entry.blocked && entry.range === ""));
  });

  test("an action with automation off is never blocked, because it only posts its card", async () => {
    await settings.setAutomationMode("explode", "off");
    const actor = inventor(["explode"], { charge: 0 });
    assert.equal(find(actionGroups(actor, { held: 0, max: 4, checksLeft: 1, virtual: false }), "explode").blocked, false);
  });

  test("sea mines work without Charge while free mines are left", () => {
    const usable = (freeMines, charge) => {
      const actor = inventor(["xidao-sea-mine-drop"], { charge, freeMines, feats: ["armor-innovation"] });
      const { blocked } = find(actionGroups(actor, { held: charge, max: 4, checksLeft: 1, virtual: false }), "xidao-sea-mine-drop");
      return !blocked;
    };
    assert.equal(usable(2, 0), true);
    assert.equal(usable(0, 1), true);
    assert.equal(usable(0, 0), false);
  });

  test("without a check left, blocks the actions that are only that and says what the other ones still do", async () => {
    const actor = inventor(["fiddling-movement", "charge", "assistive-gadgets", "kinetic-strike", "explode"]);
    makeCombat([actor]);
    await useOverdriveSlot(actor);
    const { groups } = consoleContext(actor);
    for (const id of ["fiddling-movement", "charge", "assistive-gadgets"]) {
      const { spent, blocked, note } = find(groups, id);
      assert.deepEqual([spent, blocked], [true, true], id);
      assert.match(note, /Console\.NoCheckLeft/, id);
    }
    const { spent, blocked, note } = find(groups, "kinetic-strike");
    assert.deepEqual([spent, blocked], [true, false]);
    assert.match(note, /Console\.WithoutCheck/);
    assert.deepEqual([find(groups, "explode").spent, find(groups, "explode").note], [false, ""]);
  });

  test("promises only the Charge that an action can still give", async () => {
    const ranges = (charge, { combat = true, used = 0 } = {}) => {
      const actor = inventor(["kinetic-strike", "charge"], { charge });
      if (combat) makeCombat([actor]);
      const groups = actionGroups(actor, { held: charge, max: 4, checksLeft: combat ? 1 - used : Infinity, virtual: false });
      return ["kinetic-strike", "charge"].map((id) => find(groups, id).range.replace(/^.*"amount":"(.*)".*$/, "up to $1"));
    };
    assert.deepEqual(ranges(1), ["+1", "up to +3"]);
    assert.deepEqual(ranges(2), ["+1", "up to +2"]);
    assert.deepEqual(ranges(3), ["+1", "+1"]);
    assert.deepEqual(ranges(4), ["", ""], "full");
    assert.deepEqual(ranges(1, { combat: false }), ["", ""], "Charge builds only in an encounter");
    assert.deepEqual(ranges(1, { used: 1 }), ["", ""], "no check left");
  });

  test("in combat it shows the held Charge, both bonuses and the check counter", async () => {
    const actor = inventor(["explode"], { charge: 3 });
    makeCombat([actor]);
    await actor.setFlag(MODULE_ID, "undo", { label: "Explode" });
    const context = consoleContext(actor, 1);
    assert.equal(context.held, 3, "an assumed amount is ignored in combat");
    assert.equal(context.virtual, false);
    assert.deepEqual([context.strikeBonus, context.unstableBonus], ["+3", "+6"]);
    assert.equal(context.lamps.length, 1);
    assert.match(context.checks, /Console\.Checks /);
    assert.match(context.undo, /Explode/);
  });

  test("names the construct companion, and lets the player change it when there are several", async () => {
    assert.equal(consoleContext(inventor()).companion, null, "no construct innovation");
    const actor = inventor([], { feats: ["construct-innovation"] });
    const system = { traits: { value: ["construct", "minion"] } };
    const [rust] = ["Rust", "Gear"].map((name) => makeActor({ name, charge: null, class: null, owner: "player", system }));
    assert.match(consoleContext(actor).companion, /NoCompanion/);
    await actor.setFlag(MODULE_ID, "companion", rust.uuid);
    assert.match(consoleContext(actor).companion, /Rust/);
  });

  test("out of combat it can act as if holding Charge, and then lists unstable actions only", () => {
    const actor = inventor(["explode", "kinetic-strike", "overdrive-ally"], { charge: 0 });
    const plain = consoleContext(actor);
    assert.deepEqual([plain.held, plain.virtual, plain.atMin, plain.atMax], [0, false, true, false]);
    assert.equal(plain.groups.length, 3);

    const assumed = consoleContext(actor, 99);
    assert.deepEqual([assumed.held, assumed.virtual, assumed.atMin, assumed.atMax], [assumed.max, true, true, true]);
    assert.deepEqual(assumed.groups.map(({ kind }) => kind), ["drains"]);
    assert.equal(assumed.groups[0].actions[0].blocked, false);
    // A normal Strike counts the real Charge, so the text beside the assumed bonus must not promise it to every Strike.
    assert.match(plain.strikesHint, /StrikesHint$/);
    assert.match(assumed.strikesHint, /StrikesHintAssumed$/);
  });

  test("when paying comes before counting, the bonus of unstable actions is the best case after paying", async () => {
    const bonuses = (charge, assumed) => {
      const { strikeBonus, unstableBonus } = consoleContext(inventor(["explode"], { charge }), assumed);
      return [strikeBonus, unstableBonus].map((text) => text.replace(/^.*"amount":"(.*)".*$/, "up to $1"));
    };
    assert.deepEqual(bonuses(4), ["+4", "+8"]);
    assert.match(consoleContext(inventor()).unstableHint, /UnstableHint$/);
    await game.settings.set(MODULE_ID, "strictOrder", true);
    assert.deepEqual(bonuses(4), ["+4", "up to +6"]);
    assert.deepEqual(bonuses(1), ["+1", "+0"]);
    assert.deepEqual(bonuses(0), ["+0", "+0"]);
    assert.deepEqual(bonuses(0, 4), ["up to +6", "up to +6"], "these Strikes are part of unstable actions");
    await game.settings.set(MODULE_ID, "unstableStrikes", false);
    assert.deepEqual(bonuses(0, 4), ["up to +3", "up to +6"]);
    assert.match(consoleContext(inventor()).unstableHint, /UnstableHintStrict$/);
  });
});

describe("console on its own", () => {
  let opened;
  beforeEach(() => {
    opened = [];
    ClankeryConsole.open = async (actor) => opened.push(actor.name);
    registerConsole();
  });

  test("opens for the player at the start of combat and on their turn", async () => {
    const foe = makeActor({ name: "Foe", charge: null });
    const actor = inventor([], { name: "Brakka" });
    const combat = makeCombat([foe, actor], { round: 0 });
    world.asUser("player");
    await combat.setTurn(1, 0);
    assert.deepEqual(opened, ["Brakka"]);
    await combat.setTurn(1, 1);
    assert.deepEqual(opened, ["Brakka", "Brakka"]);
    await combat.setTurn(2, 0);
    assert.equal(opened.length, 2, "not on the turn of somebody else");
  });

  test("stays closed for the GM while a player runs the inventor, and when the setting is off", async () => {
    const combat = makeCombat([inventor()], { round: 0 });
    world.asUser("gm");
    await combat.setTurn(1, 0);
    assert.deepEqual(opened, []);
    world.asUser("player");
    await game.settings.set(MODULE_ID, "consoleOpen", false);
    await combat.setTurn(2, 0);
    assert.deepEqual(opened, []);
  });
});

describe("spend dialog", () => {
  const entry = getEntry("explode");
  const ctx = { entry, held: 3, max: 4, level: 9 };
  const areas = (spent) => (spent > 1 ? [{ type: "emanation", distance: 5 }, { type: "emanation", distance: 10 }] : [{ type: "emanation", distance: 5 }]);
  const config = { options: spendOptions(entry.spend, { held: 3, max: 4 }), areas };

  test("offers every step of the scale and allows only the legal ones", () => {
    const markup = String(spendMarkup(ctx, config));
    assert.equal(count(markup, 'name="spent"'), 4);
    assert.equal(count(markup, "data-off"), 1);
    assert.match(markup, /value="1" checked/);
    assert.match(markup, /value="4" {2}disabled/);
  });

  test("has no dial when there is one legal amount", () => {
    assert.equal(count(spendMarkup(ctx, { options: [2] }), 'name="spent"'), 0);
  });

  test("reads the choices, and drops those that the amount does not allow", () => {
    const chosen = readSpend(formOf({ spent: 2, area: 1, performer: 1, redundancies: "on" }), config);
    assert.deepEqual(chosen, { spent: 2, redundancies: true, areaIndex: 1, performerIndex: 1, fields: {} });
    const lowered = readSpend(formOf({ spent: 1, area: 1, redundancies: "on" }), config);
    assert.deepEqual([lowered.areaIndex, lowered.redundancies], [0, false]);
  });

  test("gives extra fields back with their own types and within their limits", () => {
    const fields = [
      { name: "actions", type: "select", value: 1, options: [{ value: 1, label: "1" }, { value: 2, label: "2" }] },
      { name: "mines", type: "number", value: 1, min: 0, max: 4 },
      { name: "crit", type: "checkbox", value: false },
    ];
    const read = (entries) => readSpend(formOf(entries), { options: [0], fields }).fields;
    assert.deepEqual(read({ "field.actions": "2", "field.mines": "9", "field.crit": "on" }), { actions: 2, mines: 4, crit: true });
    assert.deepEqual(read({ "field.actions": "1", "field.mines": "" }), { actions: 1, mines: 1, crit: false });
  });

  test("previews the Charge left, with Unstable Redundancies too", () => {
    const left = (state) => previewLines(ctx, config, state).at(-1).value;
    assert.match(left({ spent: 3, redundancies: false }), /"left":0/);
    assert.match(left({ spent: 3, redundancies: true }), /"left":2/);
    const free = previewLines(ctx, { options: [0], preview: () => [{ label: "a", value: "b" }] }, { spent: 0 });
    assert.deepEqual(free, [{ label: "a", value: "b" }]);
  });

  /**
   * As in Foundry: a button resolves the window to what its callback returns, or to its action when that is null or
   * undefined. The X button and Escape resolve it to null.
   */
  const press = async (action, open) => {
    foundry.applications.api.DialogV2 = {
      wait: async ({ buttons }) => {
        const button = buttons.find((each) => each.action === action);
        return button ? ((await button.callback?.()) ?? button.action) : null;
      },
    };
    globalThis.document = { createElement: () => ({}) };
    try {
      return await open();
    } finally {
      delete globalThis.document;
    }
  };

  test("asks nothing when no Charge and no choice is involved", async () => {
    foundry.applications.api.DialogV2 = { wait: () => assert.fail("a dialog was opened") };
    const choice = await promptSpend(ctx, { options: [0], areas: () => [], performers: [], fields: [] });
    assert.deepEqual(choice, { spent: 0, redundancies: false, areaIndex: 0, performerIndex: 0, fields: {} });
  });

  test("Cancel and a closed window give null, and only Confirm gives the choices", async () => {
    const spend = () => promptSpend(ctx, config);
    const choose = () => promptChoice({ title: "Which one?", options: [{ value: "a", label: "A" }] });
    for (const action of ["cancel", null]) {
      assert.equal(await press(action, spend), null, `promptSpend, ${action}`);
      assert.equal(await press(action, choose), null, `promptChoice, ${action}`);
    }
    assert.deepEqual(await press("confirm", spend), { spent: 1, redundancies: false, areaIndex: 0, performerIndex: 0, fields: {} });
  });
});

describe("chat card", () => {
  const button = (audience, name) => ({ action: name, label: name, icon: "", audience });
  const post = (data = {}) => {
    const actor = data.actor ?? inventor(["explode"]);
    return postCard({ actor, item: actor.items.find((item) => item.slug === "explode"), entry: getEntry("explode"), ...data });
  };

  test("stores what the card needs, and marks a real use of the action", async () => {
    const actor = inventor(["explode"]);
    const message = await post({ actor, spent: 2, held: 3 });
    const flags = message.flags[MODULE_ID];
    assert.deepEqual(
      [flags.card, flags.actorUuid, flags.entryId, flags.spent, flags.held, flags.done],
      [true, actor.uuid, "explode", 2, 3, []],
    );
    assert.ok(message.flags.pf2e.origin.rollOptions.includes("origin:action:slug:use-action"));
    assert.equal(message.flags.pf2e.origin.uuid, actor.items.find((item) => item.slug === "explode").uuid);
  });

  test("keeps a readable text for when the module is off", async () => {
    const message = await post({ spent: 1, held: 1, body: "<p>@Damage[1d6]</p>", stats: [{ label: "Damage", value: "<1d6>" }] });
    assert.match(message.flavor, /Explode/);
    assert.match(message.content, /Card\.Spent/);
    assert.match(message.content, /<p>@Damage\[1d6\]<\/p>/);
    assert.match(message.content, /<dt>Damage<\/dt><dd>&lt;1d6&gt;<\/dd>/);
    assert.doesNotMatch(message.content, /<button/);
  });

  test("shows each user the buttons meant for them", async () => {
    const buttons = [button("owner", "mine"), button("gm", "gm-only"), button("all", "anyone"), button(undefined, "default")];
    const { flags } = await post({ buttons });
    const seen = (user) => {
      world.asUser(user);
      return [...String(liveMarkup(flags[MODULE_ID])).matchAll(/data-clankery-action="([^"]+)"/g)].map((match) => match[1]);
    };
    assert.deepEqual(seen("gm"), ["mine", "gm-only", "anyone", "default"]);
    assert.deepEqual(seen("player"), ["mine", "anyone", "default"]);
    const stranger = makeActor({ name: "Stranger" });
    flags[MODULE_ID].actorUuid = stranger.uuid;
    assert.deepEqual(seen("player"), ["anyone"]);
  });

  test("a button that was used stays disabled", async () => {
    const { flags } = await post({ buttons: [button("owner", "roll-damage")] });
    assert.doesNotMatch(String(liveMarkup(flags[MODULE_ID])), /disabled/);
    flags[MODULE_ID].done.push("roll-damage");
    assert.match(String(liveMarkup(flags[MODULE_ID])), /disabled/);
  });

  test("save rows: each target can be rolled by its owner, then damage is applied once", async () => {
    const token = (name, owner, seen = true) =>
      makeToken(makeActor({ name, owner, charge: null }), { playersCanSeeName: seen }).document.uuid;
    const [ally, foe, hidden] = [token("Ally", "player"), token("Foe", []), token("Hidden", [], false)];
    const saves = { statistic: "reflex", dc: 26, basic: true, targets: [ally, foe, hidden, "Scene.gone"], results: {} };
    const flags = (await post({ saves })).flags[MODULE_ID];

    world.asUser("player");
    let markup = String(liveMarkup(flags));
    assert.equal(count(markup, 'data-clankery-action="roll-save"'), 1);
    assert.match(markup, new RegExp(`data-target="${ally}"`));
    assert.match(markup, /Foe/);
    assert.doesNotMatch(markup, /Hidden/);
    assert.match(markup, /Card\.TargetGone/);
    assert.equal(count(markup, "roll-all-saves"), 0);

    world.asUser("gm");
    markup = String(liveMarkup(flags));
    assert.equal(count(markup, 'data-clankery-action="roll-save"'), 3);
    assert.equal(count(markup, "roll-all-saves"), 1);

    // As in Foundry: a uuid has dots, so an update with this path makes nested objects.
    foundry.utils.setProperty(flags.saves.results, foe, { outcome: "failure", total: 12 });
    markup = String(liveMarkup(flags));
    assert.match(markup, /data-outcome="failure"/);
    assert.equal(count(markup, "apply-damage"), 1);
    flags.done.push(`apply-damage:${foe}`);
    markup = String(liveMarkup(flags));
    assert.equal(count(markup, "apply-damage"), 0);
    assert.match(markup, /Card\.Applied/);
  });
});

describe("workshop", () => {
  test("lists every action that reads its level, once, with that level selected", async () => {
    await settings.setAutomationMode("explode", "charge");
    const entries = workshopGroups().flatMap((group) => group.entries);
    assert.deepEqual(entries.map(({ id }) => id).sort(), usable().map(({ id }) => id).sort());
    const selected = (id) => entries.find((entry) => entry.id === id).modes.find((mode) => mode.selected).mode;
    assert.deepEqual([selected("explode"), selected("megavolt")], ["charge", "full"]);
  });

  test("writes only what changed", async () => {
    const written = [];
    const { set } = game.settings;
    game.settings.set = (scope, key, value) => (written.push(key), set(scope, key, value));
    await saveWorkshop({ mode: { explode: "full" }, ruling: { hardCap: false } });
    assert.deepEqual(written, []);
    await saveWorkshop({ mode: { explode: "off", megavolt: "full" }, ruling: { hardCap: true, strictOrder: false } });
    assert.deepEqual(written, ["automation", "hardCap"]);
    assert.equal(settings.automationMode("explode"), "off");
    assert.equal(settings.setting("hardCap"), true);
  });
});

describe("texts", () => {
  const flatten = (object, path = "") =>
    Object.entries(object).flatMap(([key, value]) => (typeof value === "string" ? [`${path}${key}`] : flatten(value, `${path}${key}.`)));
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const keys = (lang) => flatten(JSON.parse(read(`lang/parts/${lang}/ui.json`)).CLANKERY);

  test("both languages have the same keys", () => assert.deepEqual(keys("pt-BR"), keys("en")));

  test("every text the interface asks for exists", () => {
    const files = ["card", "console", "dialog", "gauge", "sheet", "workshop"].map((name) => `scripts/ui/${name}.js`);
    const source = [...files, "templates/console.hbs", "templates/workshop.hbs"].map(read).join("\n");
    const used = [...source.matchAll(/(?:\bt\(|\? |: )"([A-Z]\w+\.\w+)"|"CLANKERY\.([\w.]+)"/g)].map((match) => match[1] ?? match[2]);
    assert.ok(used.length > 50);
    assert.deepEqual([...new Set(used)].filter((key) => !keys("en").includes(key)), []);
  });
});
