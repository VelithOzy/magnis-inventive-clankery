import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, test } from "node:test";
import { CATALOG } from "../scripts/core/catalog.js";
import { register as registerGm, registerOp, runAsOwner } from "../scripts/core/gm.js";
import * as settings from "../scripts/core/settings.js";
import {
  activeCombatant, createQueue, endLoan, getCharge, getRound, hasFeat, inOverdrive, isInventor, isResponsible, markCrit, modifyCharge, openLoan,
  openLoans, playerOf, responsibleUser, setCharge, snapshot, undo, useOverdriveSlot,
} from "../scripts/core/state.js";
import { checkRequirements, getCompanion, getInnovation, getInnovationItem, getItem, ownedEntries } from "../scripts/flow/requirements.js";
import { MODULE_ID, installFoundry, makeActor, makeCombat, makeToken } from "./helpers/foundry.js";

let world;
beforeEach(() => (world = installFoundry()));

describe("Charge", () => {
  test("is read from the resource", () => {
    const actor = makeActor({ level: 7, charge: 2 });
    assert.deepEqual(getCharge(actor), { value: 2, max: 4 });
    assert.ok(isInventor(actor) && inOverdrive(actor));
    const other = makeActor({ charge: null });
    assert.equal(getCharge(other), null);
    assert.ok(!isInventor(other) && !inOverdrive(other) && !isInventor(null));
  });

  test("stays between 0 and the maximum, and reports what really changed", async () => {
    const actor = makeActor({ level: 3, charge: 2 });
    makeCombat([actor]);
    assert.deepEqual(await modifyCharge(actor, 3), { value: 3, max: 3, delta: 1 });
    assert.deepEqual(await modifyCharge(actor, -5), { value: 0, max: 3, delta: -3 });
    assert.deepEqual(await setCharge(actor, 2), { value: 2, max: 3, delta: 2 });
  });

  test("outside an encounter it can only go down, unless forced", async () => {
    const actor = makeActor({ charge: 1 });
    assert.equal((await modifyCharge(actor, 1)).delta, 0);
    assert.equal((await modifyCharge(actor, 1, { force: true })).delta, 1);
    assert.equal((await modifyCharge(actor, -2)).delta, -2);
  });

  test("an encounter that has not started does not count", async () => {
    const actor = makeActor();
    makeCombat([actor], { round: 0 });
    assert.equal((await modifyCharge(actor, 1)).delta, 0);
  });

  test("changes made at the same time are all applied", async () => {
    const actor = makeActor({ level: 20 });
    makeCombat([actor]);
    const results = await Promise.all([1, 1, 1, 1].map((delta) => modifyCharge(actor, delta)));
    assert.equal(getCharge(actor).value, 4);
    assert.deepEqual(results.map((r) => r.value), [1, 2, 3, 4]);
  });

  test("a user who does not own the actor changes nothing", async () => {
    const actor = makeActor({ charge: 2 });
    world.asUser("player");
    assert.equal((await modifyCharge(actor, -1)).delta, 0);
    assert.equal(getCharge(actor).value, 2);
  });
});

describe("two clients", () => {
  let gm, player, actor;
  /** Loads state.js once for each user, as if on their own computers. */
  beforeEach(async () => {
    const load = async (id) => {
      CONFIG.queries = {};
      const client = await import(`../scripts/core/state.js?client=${id}`);
      client.register();
      Hooks.callAll("init");
      game.users.get(id).queries = CONFIG.queries;
      return Object.fromEntries(Object.entries(client).map(([name, value]) => [name, (...args) => world.onClientOf(id, () => value(...args))]));
    };
    [gm, player] = [await load("gm"), await load("player")];
    actor = makeActor({ level: 20, owner: "player" });
    makeCombat([actor]);
  });

  test("changes made at the same time are all applied", async () => {
    const results = await Promise.all([gm.modifyCharge(actor, 1), player.modifyCharge(actor, 1), gm.modifyCharge(actor, 2)]);
    assert.equal(getCharge(actor).value, 4);
    assert.deepEqual(results.map(({ delta }) => delta), [1, 1, 2]);
    assert.deepEqual(await gm.setCharge(actor, 9), { value: 5, max: 5, delta: 1 });
  });

  test("the player's own changes do not wait for anybody", async () => {
    for (const user of game.users) user.query = () => assert.fail("nobody has to be asked");
    assert.equal((await player.modifyCharge(actor, 1)).delta, 1);
    game.users.get("player").active = false;
    assert.equal((await gm.modifyCharge(actor, 1)).delta, 1, "nor the GM's, when the player is away");
  });

  test("a client that answers too late does not write again", async () => {
    const { query } = game.users.get("player");
    let late;
    game.users.get("player").query = async function (name, data) {
      late = () => query.call(this, name, { ...data, until: game.time.serverTime - 1 });
      throw new Error("timeout");
    };
    assert.equal((await gm.modifyCharge(actor, 2)).delta, 2, "the GM writes in their place");
    await late();
    assert.equal(getCharge(actor).value, 2);
  });

  test("nobody changes the Charge of an actor of someone else", async () => {
    const foreign = makeActor({ level: 20, charge: 3 });
    const data = { actorUuid: foreign.uuid, name: "charge", data: { amount: -3 }, until: Infinity };
    await world.onClientOf("player", () => game.users.get("gm").query(`${MODULE_ID}.charge`, data));
    assert.equal(getCharge(foreign).value, 3);
  });
});

describe("the encounter that counts", () => {
  test("is the one that the inventor joined, not an older one that was left open", async () => {
    const actor = makeActor();
    const old = makeCombat([actor], { round: 3 });
    assert.equal(activeCombatant(actor).parent, old);
    const current = makeCombat([actor]);
    assert.equal(activeCombatant(actor).parent, current, "the newest, when nothing was recorded");
    await useOverdriveSlot(actor);
    await current.setTurn(2, 0);
    assert.equal(getRound(actor).remaining, 1);
    await actor.setFlag(MODULE_ID, "combat", old.id);
    assert.equal(activeCombatant(actor).parent, old);
    await old.delete();
    assert.equal(activeCombatant(actor).parent, current);
  });
});

describe("Charge lent to allies", () => {
  const charge = (actor) => getCharge(actor).value;

  test("comes back once, all but 1", async () => {
    const actor = makeActor({ level: 20 });
    makeCombat([actor]);
    await openLoan(actor, { id: "a", entryId: "overdrive-ally", spent: 3 });
    await openLoan(actor, { id: "b", entryId: "shared-overdrive", spent: 1 });
    await Promise.all([endLoan(actor, "a"), endLoan(actor, "a"), endLoan(actor, "b"), endLoan(actor, "unknown")]);
    assert.equal(charge(actor), 2);
    assert.deepEqual(openLoans(actor), []);
  });

  test("an undo takes the loan back, and what an older loan repaid since then stays", async () => {
    const actor = makeActor({ level: 20, charge: 1 });
    makeCombat([actor]);
    await openLoan(actor, { id: "old", entryId: "overdrive-ally", spent: 3 });
    await openLoan(actor, { id: "kept", entryId: "shared-overdrive", spent: 2 });
    await snapshot(actor, "Overdrive Ally");
    await modifyCharge(actor, -1);
    await openLoan(actor, { id: "new", entryId: "overdrive-ally", spent: 1 });
    await endLoan(actor, "old");
    await undo(actor);
    assert.equal(charge(actor), 3, "the 1 paid and the 2 of the old loan");
    assert.deepEqual(openLoans(actor).map(({ id }) => id), ["kept"]);
    await endLoan(actor, "new");
    assert.equal(charge(actor), 3);
  });
});

test("the queue continues after a failed task", async () => {
  const inOrder = createQueue();
  const document = { uuid: "a" };
  const failed = inOrder(document, async () => {
    throw new Error("no");
  });
  const next = inOrder(document, async () => "done");
  await assert.rejects(failed);
  assert.equal(await next, "done");
});

describe("round counter", () => {
  test("no limit outside an encounter", async () => {
    const actor = makeActor();
    await useOverdriveSlot(actor);
    assert.deepEqual(getRound(actor), { key: null, used: 0, crit: false, limit: Infinity, remaining: Infinity });
  });

  test("lasts until the inventor's next turn", async () => {
    const [first, inventor] = [makeActor({ charge: null }), makeActor()];
    const combat = makeCombat([first, inventor], { round: 1, turn: 1 });
    await useOverdriveSlot(inventor);
    assert.equal(getRound(inventor).remaining, 0);
    await combat.setTurn(2, 0);
    assert.equal(getRound(inventor).remaining, 0);
    await combat.setTurn(2, 1);
    assert.equal(getRound(inventor).remaining, 1);
  });

  test("features and a critical success raise the limit", async () => {
    const actor = makeActor({ feats: ["legendary-overdrive"] });
    makeCombat([actor]);
    assert.equal(getRound(actor).limit, 2);
    await useOverdriveSlot(actor, 2);
    await markCrit(actor, true);
    const { used, crit, limit, remaining } = getRound(actor);
    assert.deepEqual({ used, crit, limit, remaining }, { used: 2, crit: true, limit: 3, remaining: 1 });
    await game.settings.set(MODULE_ID, "hardCap", true);
    assert.equal(getRound(actor).remaining, 0);
  });

  test("Endless Capacitors removes the limit", async () => {
    const actor = makeActor({ feats: ["endless-capacitors"] });
    makeCombat([actor]);
    await useOverdriveSlot(actor, 9);
    assert.equal(getRound(actor).remaining, Infinity);
  });
});

describe("undo", () => {
  test("brings back Charge and round once", async () => {
    const actor = makeActor({ level: 5, charge: 3 });
    makeCombat([actor]);
    await useOverdriveSlot(actor);
    await snapshot(actor, "Explode");
    await modifyCharge(actor, -3);
    await useOverdriveSlot(actor);
    await actor.setFlag(MODULE_ID, "redundancies", 100);

    assert.equal(await undo(actor), true);
    assert.equal(getCharge(actor).value, 3);
    assert.equal(getRound(actor).used, 1);
    assert.equal(actor.getFlag(MODULE_ID, "redundancies"), null);
    assert.equal(await undo(actor), false);
  });

  test("brings back every counter of the module, and forgets the last check", async () => {
    const actor = makeActor({ level: 5, charge: 1 });
    const flag = (key) => actor.getFlag(MODULE_ID, key);
    await actor.setFlag(MODULE_ID, "mines", { day: 2, left: 1 });
    await actor.setFlag(MODULE_ID, "lastCheck", { identifier: "x" });
    await snapshot(actor, "Launch");
    await actor.setFlag(MODULE_ID, "mines", { day: 3, left: 0 });
    for (const key of ["mortar", "reaction", "answered"]) await actor.setFlag(MODULE_ID, key, { some: "value" });

    await undo(actor);
    assert.deepEqual(flag("mines"), { day: 2, left: 1 });
    assert.deepEqual(["mortar", "reaction", "answered", "lastCheck", "undo"].map(flag), [null, null, null, null, null]);
  });
});

describe("who acts", () => {
  test("prompts go to the player, reactions to the GM", () => {
    const actor = makeActor({ owner: "player" });
    assert.equal(playerOf(actor).id, "player");
    assert.equal(responsibleUser(actor).id, "gm");
    assert.equal(isResponsible(actor), true);
    assert.equal(playerOf(makeActor()).id, "gm");
    world.asUser("player");
    assert.equal(isResponsible(actor), false);
    assert.equal(isResponsible(null), false);
  });

  test("the player's own character comes first, and players act without a GM", () => {
    world = installFoundry({
      users: [
        { id: "gm", name: "GM", isGM: true, active: false },
        { id: "a", name: "A" },
        { id: "b", name: "B", character: { id: "hero" } },
      ],
      userId: "b",
    });
    const actor = makeActor({ id: "hero", owner: ["a", "b"] });
    assert.equal(playerOf(actor).id, "b");
    assert.equal(isResponsible(actor), true);
  });
});

describe("gm.js", () => {
  let calls;
  beforeEach(() => {
    calls = [];
    registerGm();
    Hooks.callAll("init");
    const run = async (data, { user, actor }) => {
      calls.push([data.value, user.id, actor.id]);
      return "ok";
    };
    registerOp("ours", run, { allow: ({ value }) => value > 0 });
    registerOp("owners", run);
  });
  const scene = () => [makeActor({ id: "target" }), makeActor({ id: "source", owner: "player" })];

  test("an owner runs the operation directly", async () => {
    const [target] = scene();
    assert.equal(await runAsOwner(target, "owners", { value: 1 }), "ok");
    assert.deepEqual(calls, [[1, "gm", "target"]]);
  });

  test("a player reaches the GM with their own inventor as the source", async () => {
    const [target, source] = scene();
    world.asUser("player");
    assert.equal(await runAsOwner(target, "ours", { value: 2, sourceUuid: source.uuid }), "ok");
    assert.deepEqual(calls, [[2, "player", "target"]]);
    assert.equal(game.user.id, "player");
  });

  test("the GM refuses everything else", async (t) => {
    t.mock.method(console, "warn", () => {});
    const [target, source] = scene();
    const foreign = makeActor({ id: "foreign" });
    const commoner = makeActor({ id: "commoner", charge: null, owner: "player" });
    world.asUser("player");
    const refuse = async (op, data) => assert.equal(await runAsOwner(target, op, data), null);
    await refuse("ours", { value: 1 });
    await refuse("ours", { value: 1, sourceUuid: foreign.uuid });
    await refuse("ours", { value: 1, sourceUuid: commoner.uuid });
    await refuse("ours", { value: 0, sourceUuid: source.uuid });
    await refuse("owners", { value: 1, sourceUuid: source.uuid });
    await refuse("missing", { value: 1, sourceUuid: source.uuid });
    assert.deepEqual(calls, []);
  });

  test("warns when no GM is connected or the GM does not answer", async (t) => {
    t.mock.method(console, "error", () => {});
    const [target, source] = scene();
    world.asUser("player");
    game.users.get("gm").query = async () => {
      throw new Error("timeout");
    };
    assert.equal(await runAsOwner(target, "ours", { value: 1, sourceUuid: source.uuid }), null);
    game.users.get("gm").active = false;
    assert.equal(await runAsOwner(target, "ours", { value: 1, sourceUuid: source.uuid }), null);
    assert.deepEqual(world.notifications.map((n) => n.message), ["CLANKERY.GM.Failed", "CLANKERY.GM.None"]);
  });
});

describe("settings", () => {
  test("are registered on init, with defaults and texts in both languages", () => {
    settings.register();
    const registered = [];
    game.settings.register = (scope, key, config) => registered.push([key, config]);
    Hooks.callAll("init");
    const languages = ["en", "pt-BR"].map((lang) => JSON.parse(readFileSync(new URL(`../lang/parts/${lang}/core.json`, import.meta.url), "utf8")));
    assert.equal(registered.length, 16);
    for (const [key, config] of registered) {
      assert.equal(typeof config.default, config.type.name.toLowerCase(), key);
      for (const { CLANKERY } of languages) assert.ok(CLANKERY.Settings[key].Name && CLANKERY.Settings[key].Hint, key);
    }
  });

  test("setting() falls back to the default", () => {
    assert.equal(settings.setting("autoRetool"), true);
    assert.equal(settings.setting("strictOrder"), false);
    game.settings = undefined;
    assert.equal(settings.setting("shareWithConstruct"), true);
  });

  test("automation levels", async () => {
    assert.equal(settings.automationMode("explode"), "full");
    await settings.setAutomationMode("explode", "charge");
    await settings.setAutomationMode("megavolt", "off");
    assert.deepEqual(["explode", "megavolt"].map(settings.automationMode), ["charge", "off"]);
    assert.throws(() => settings.setAutomationMode("explode", "half"));
    await settings.resetAutomation();
    assert.equal(settings.automationMode("megavolt"), "full");
  });
});

describe("requirements", () => {
  const reason = (actor, id, options) => checkRequirements(actor, CATALOG[id], options)?.split(" ")[0].replace("CLANKERY.Requirements.", "") ?? null;
  const traits = { value: ["construct", "minion"] };
  const construct = (data) => makeActor({ charge: null, class: null, system: { traits }, ...data });

  test("innovation and feats", () => {
    const actor = makeActor({ feats: ["weapon-innovation", "megavolt"] });
    assert.deepEqual([...getInnovation(actor)], ["weapon"]);
    assert.ok(hasFeat(actor, "megavolt") && !hasFeat(actor, "gigavolt"));
  });

  test("the item that is the innovation", () => {
    const actor = makeActor({ items: [{ type: "weapon", id: "sword" }], flags: { pf2e: { innovationId: "sword" } } });
    assert.equal(getInnovationItem(actor, "weapon").id, "sword");
    assert.equal(getInnovationItem(actor, "armor"), null);
  });

  test("owned entries come from our flag or the slug, and our item wins", () => {
    const actor = makeActor({
      items: [
        { type: "action", slug: "explode", id: "official" },
        { type: "action", slug: "renamed", id: "ours", flags: { [MODULE_ID]: { action: "explode" } } },
        { type: "feat", slug: "megavolt" },
      ],
    });
    assert.deepEqual(ownedEntries(actor).map((e) => e.id), ["overdrive", "explode", "megavolt"]);
    assert.equal(getItem(actor, CATALOG.explode).id, "ours");
    assert.equal(getItem(actor, CATALOG.gigavolt), null);
  });

  test("needs Charge", () => {
    assert.equal(reason(makeActor({ charge: null }), "explode"), "NoResource");
    assert.equal(reason(makeActor({ charge: 0 }), "explode"), "Charge");
    assert.equal(reason(makeActor({ charge: 1 }), "explode"), null);
    assert.equal(reason(makeActor({ charge: 0 }), "fiddling-movement"), null);
  });

  test("full Charge", () => {
    assert.equal(reason(makeActor({ charge: 1 }), "haphazard-repair"), "FullCharge");
    assert.equal(reason(makeActor({ charge: 2 }), "haphazard-repair"), null);
  });

  test("exploration use counts the pretended Charge, only for unstable actions", () => {
    const actor = makeActor({ charge: 0 });
    assert.equal(reason(actor, "haphazard-repair", { virtual: { held: 2 } }), null);
    assert.equal(reason(actor, "overdrive-ally", { virtual: { held: 2 } }), "OnlyUnstable");
  });

  test("innovation of the action", () => {
    assert.equal(reason(makeActor(), "kinetic-strike"), "Innovation");
    assert.equal(reason(makeActor({ feats: ["weapon-innovation"] }), "kinetic-strike"), null);
    const names = ["armor", "construct", "weapon"].map((kind) => `CLANKERY.Innovation.${kind}`).join(" / ");
    assert.ok(checkRequirements(makeActor(), CATALOG["megaton-strike"]).includes(`"list":"${names}"`));
  });

  test("Expanded Kinetics allows the granted action only", () => {
    const actor = makeActor({ feats: ["weapon-innovation", "expanded-kinetics"], items: [{ type: "action", slug: "kinetic-maneuver" }] });
    assert.equal(reason(actor, "kinetic-maneuver"), null);
    assert.equal(reason(actor, "load-light-mortar"), "Innovation");
  });

  test("target, modification and worn armor", () => {
    const actor = makeActor({ charge: 2, feats: ["armor-innovation"], items: [{ type: "armor", id: "suit", isEquipped: false }] });
    actor.flags.pf2e.innovationId = "suit";
    assert.equal(reason(actor, "oil-fire"), "GrabbedFoe");
    const foe = makeActor({ charge: null, items: [{ type: "condition", slug: "restrained" }] });
    game.user.targets.add(makeToken(foe));
    assert.equal(reason(actor, "oil-fire"), null);
    assert.equal(reason(actor, "distracting-explosion"), "OffensiveBoost");
    assert.equal(reason(actor, "electrify-armor"), "WearInnovation");
    actor.items.get("suit").isEquipped = true;
    assert.equal(reason(actor, "electrify-armor"), null);
  });

  test("companion: linked, or the only construct of the same player", () => {
    const actor = makeActor({ charge: 1, feats: ["construct-innovation"], owner: "player" });
    assert.equal(getCompanion(actor), null);
    assert.equal(reason(actor, "duo-dragon-kick"), "NoCompanion");
    construct({ owner: [] });
    assert.equal(getCompanion(actor), null);
    const mine = construct({ owner: "player" });
    assert.equal(getCompanion(actor), mine);
    const second = construct({ owner: "player" });
    assert.equal(getCompanion(actor), null);
    actor.flags[MODULE_ID] = { companion: second.uuid };
    assert.equal(getCompanion(actor), second);
    assert.equal(getCompanion(makeActor({ owner: "player" })), null);
  });

  test("companion must be adjacent when both are on the scene", () => {
    const actor = makeActor({ charge: 1, feats: ["construct-innovation"], owner: "player" });
    const companion = construct({ owner: "player" });
    assert.equal(reason(actor, "duo-dragon-kick"), null);
    makeToken(actor, { distance: 10 });
    makeToken(companion);
    assert.equal(reason(actor, "duo-dragon-kick"), "CompanionAdjacent");
  });
});
