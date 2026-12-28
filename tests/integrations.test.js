import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, describe, test } from "node:test";
import { HOOKS, MODULE_ID } from "../scripts/constants.js";
import { CATALOG } from "../scripts/core/catalog.js";
import { installFoundry, makeActor, makeCombat, makeToken, settle } from "./helpers/foundry.js";

/* The flow is tested in its own files. Here only the calls to it matter. */
const flow = (globalThis.clankeryFlow = {});
const STUBS = { "../flow/use.js": "useAction", "../flow/overdrive.js": "rollOverdriveCheck" };
registerHooks({
  resolve(specifier, context, next) {
    const name = context.parentURL?.endsWith("/trigger-engine.js") && STUBS[specifier];
    if (!name) return next(specifier, context);
    const source = `export const ${name} = (...args) => globalThis.clankeryFlow.${name}(...args);`;
    return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
  },
});
const { createNodes, register: registerTriggerEngine } = await import("../scripts/integrations/trigger-engine.js");
const { register: registerLifecycle } = await import("../scripts/core/lifecycle.js");
const { getCharge, modifyCharge, setCharge, useOverdriveSlot } = await import("../scripts/core/state.js");
const { buildTargetHelperFlags, onToolbeltSave, targetHelperActive } = await import("../scripts/integrations/toolbelt.js");
const { alliesDaily, register: registerDailies } = await import("../scripts/integrations/dailies.js");

const readJson = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const blueprints = readJson("triggers/clankery.json");
const lang = { en: readJson("lang/parts/en/integrations.json"), "pt-BR": readJson("lang/parts/pt-BR/integrations.json") };
const read = (object, path) => path.split(".").reduce((value, key) => value?.[key], object);

let world;
beforeEach(() => {
  world = installFoundry();
  flow.useAction = async () => true;
  flow.rollOverdriveCheck = async () => ({ outcome: "success", gained: 1, crit: false });
});

/* Small stand-in for Trigger Engine 1.38 ------------------------------------------------------------------------- */

const FIELD_DEFAULTS = { number: 0, text: "", boolean: false, outcome: "null" };

/** The part of the engine's TriggerNode that nodes may rely on. */
class TriggerNode {
  static category = "event";
  static isEvent = false;
  static hasIn = true;
  static states = null;
  static defineInputs = null;
  static defineOutputs = null;
  static defineOuts = [{ key: "out" }];
  outputs = {};
  constructor(run, data) {
    Object.assign(this, { run, data, state: data.state ?? this.constructor.states?.[0] ?? null });
  }
  get triggerPath() {
    return this.run.path;
  }
  setContext(key, value) {
    return (this.run.context[key] = value);
  }
  getContext(key) {
    return this.run.context[key];
  }
  setOutputValue(key, value) {
    this.outputs[key] = value;
  }
  async getInputValue(key) {
    const schema = this.constructor.defineInputs.find((input) => input.key === key);
    const { connection, value } = this.data.inputs?.[key] ?? {};
    if (!connection) return value ?? schema.field?.default ?? FIELD_DEFAULTS[schema.type];
    const [id, , output] = connection.split(":");
    const source = this.run.node(id);
    return source._query ? source._query(output) : source.outputs[output];
  }
  async executeNext(out) {
    this.followed = out;
    const next = this.data.outs?.[out]?.connection;
    return next ? this.run.node(next.split(":")[0])._execute({}) : true;
  }
}

const COMPARE = ["eq", "gt", "gte", "lt", "lte", "diff"];
const TEXT_STATES = ["plain", "description", "localization"];
const TEXT_INPUTS = {
  plain: { type: "text", state: "plain" },
  content: { type: "text", state: "description" },
  localization: { type: "text", state: "localization" },
};
const split = (input) => ({
  category: "condition",
  states: ["split", "boolean"],
  inputs: { target: "target", ...input },
  outputs: { boolean: { type: "boolean", state: "boolean" } },
  outs: { true: "split", false: "split", out: "boolean" },
});
const extractor = (type, read) => ({
  inputs: { input: type },
  custom: "path",
  run: async (node) => {
    const source = read(await node.getInputValue("input"));
    for (const { id, input } of Object.values(node.data.custom.outputs)) {
      node.setOutputValue(id, foundry.utils.getProperty(source, input));
    }
    return "out";
  },
});

/** The built-in nodes our blueprints use, as Trigger Engine 1.38 defines them, with the least behaviour they need. */
const BUILT_IN = {
  "aura-enter-event": {
    event: true,
    inputs: { slug: "text", affects: ["all", "allies", "enemies"], when: ["always", "combat", "turn"], self: "boolean" },
    outputs: { target: "target", source: "target" },
  },
  "attack-roll-event": {
    event: true,
    outputs: { origin: "target", target: "target", item: "item", outcome: "outcome", reroll: "boolean", action: "text" },
  },
  "compare-numbers": {
    inputs: { a: "number", compare: COMPARE, b: "number" },
    outs: { true: null, false: null },
    run: async (node) => String((await node.getInputValue("a")) === (await node.getInputValue("b"))),
  },
  "compare-outcomes": {
    inputs: { a: "outcome", compare: COMPARE, b: "outcome" },
    outs: { true: null, false: null },
    run: async (node) => String((await node.getInputValue("a")) === (await node.getInputValue("b"))),
  },
  "texts-match": {
    inputs: { a: "text", b: "text" },
    outs: { true: null, false: null },
    run: async (node) => String((await node.getInputValue("a")) === (await node.getInputValue("b"))),
  },
  "actors-match": {
    inputs: { a: "target", b: "target" },
    outs: { true: null, false: null },
    run: async (node) => String((await node.getInputValue("a"))?.actor.uuid === (await node.getInputValue("b"))?.actor.uuid),
  },
  "current-combatant": {
    category: "value",
    outputs: { combatant: "target" },
    query: () => game.combat?.combatant && { actor: game.combat.combatant.actor },
  },
  "in-combat": {
    ...split(),
    run: async (node) => {
      const { actor } = await node.getInputValue("target");
      return String(!!game.combat?.combatants.some((combatant) => combatant.actor === actor));
    },
  },
  "has-item-slug": {
    ...split({ slug: "text" }),
    run: async (node) => {
      const slug = await node.getInputValue("slug");
      return String((await node.getInputValue("target")).actor.items.some((item) => item.slug === slug));
    },
  },
  "extract-actor": extractor("target", (target) => target.actor),
  "extract-token": extractor("target", (target) => target.token),
  "extract-item": extractor("item", (item) => item),
  "create-message": {
    states: TEXT_STATES,
    inputs: { ...TEXT_INPUTS, author: "user", speaker: "target", visibility: ["all", "gm", "self"] },
    run: async (node) => {
      const { actor } = await node.getInputValue("speaker");
      await ChatMessage.create({ content: await node.getInputValue("localization"), speaker: { actor: actor.id } });
      return "out";
    },
  },
  "await-confirm": {
    states: TEXT_STATES,
    inputs: { title: "text", user: "user", timeout: "number", ...TEXT_INPUTS },
    outs: { true: null, false: null },
    run: async () => String(world.confirm),
  },
  "ping-scene": {
    inputs: { position: "point", user: "user", all: "boolean", instances: "number", delay: "number" },
    run: async (node) => {
      world.ping = await node.getInputValue("position");
      return "out";
    },
  },
};

/** Conversions the engine makes when the two ends of a connection have different types. */
const CONVERTORS = {
  boolean: ["number"],
  item: ["target", "text"],
  number: ["point", "text", "rank", "outcome"],
  outcome: ["text", "number"],
  rank: ["number"],
  region: ["target"],
  target: ["point", "user", "text"],
  text: ["number", "point", "outcome"],
  user: ["target"],
};

const schemas = (fields = {}) =>
  Object.entries(fields).map(([key, field]) => {
    if (Array.isArray(field)) return { key, type: "text", field: { type: "select", options: field } };
    return typeof field === "string" ? { key, type: field } : { key, ...field };
  });

function builtInNode(type, { event = false, category = "logic", states = null, inputs, outputs, outs = { out: null }, custom = null, run, query }) {
  const Node = class extends TriggerNode {
    static type = type;
    static category = event ? "event" : category;
    static isEvent = event;
    static states = states;
    static defineInputs = schemas(inputs);
    static defineOutputs = schemas(outputs);
    static defineOuts = Object.entries(outs).map(([key, state]) => ({ key, ...(state && { state }) }));
    static customOutputs = custom;
    async _execute(args) {
      if (!event) return this.executeNext(await run(this));
      Object.assign(this.outputs, args);
      return this.executeNext("out");
    }
  };
  // A node with values only: no way in or out, asked by the inputs connected to it.
  if (query) Object.assign(Node, { hasIn: false, defineOuts: null }).prototype._query = query;
  return Node;
}

const ourNodes = createNodes(TriggerNode);
const nodeTypes = new Map([
  ...Object.entries(BUILT_IN).map(([type, definition]) => [type, builtInNode(type, definition)]),
  ...ourNodes.map((Node) => [Node.type, Node]),
]);

/** Runs `triggers` like the engine: one after another for each event, with a shared context per run. */
function startEngine(triggers) {
  const engine = {
    started: [],
    async fire(eventName, args) {
      for (const { id, nodes } of triggers) {
        const event = nodes.find((node) => node.type === eventName);
        if (!event) continue;
        const run = { path: `trigger-engine:pf2e-trigger:${id}`, context: {}, cache: {} };
        run.node = (nodeId) => {
          const data = nodes.find((node) => node.id === nodeId);
          return (run.cache[nodeId] ??= new (nodeTypes.get(data.type))(run, data));
        };
        engine.started.push([id, eventName]);
        await run.node(event.id)._execute({ ...args });
        engine.last = run;
      }
    },
  };
  CONFIG.queries["trigger-engine.user-query"] = async (data) => {
    assert.equal(data._type, "execute-event");
    assert.equal(data.applicationKey, "trigger-engine:pf2e-trigger");
    engine.lastEvent = data;
    return engine.fire(data.eventName, data.args);
  };
  globalThis.triggerEngine = { TriggerNode };
  registerTriggerEngine();
  engine.registered = [];
  Hooks.callAll("triggerEngine.registerNodes", (...args) => engine.registered.push(args));
  Hooks.callAll("triggerEngine.registerTriggers", (...args) => engine.registered.push(args));
  return engine;
}

/** A trigger whose nodes follow each other: `[type, inputs, exit]`. The first is the event; `"target"` means its target. */
function sequence(id, ...steps) {
  const nodeId = (index) => `${id}${index}`;
  return {
    id,
    nodes: steps.map(([type, inputs = {}, exit = "out"], index) => ({
      id: nodeId(index),
      type,
      inputs: Object.fromEntries(
        Object.entries(inputs).map(([key, value]) => [key, value === "target" ? { connection: `${nodeId(0)}:outputs:target` } : { value }]),
      ),
      outs: index < steps.length - 1 ? { [exit]: { connection: `${nodeId(index + 1)}:ins:in` } } : {},
    })),
  };
}

/** Lets core/lifecycle.js fire our hooks, as in the game. Call it after making the actors. */
function startLifecycle() {
  registerLifecycle();
  Hooks.callAll("ready");
}

/** Runs one node on its own and returns it. */
async function runNode(type, inputs, { state } = {}) {
  const run = { path: "test", context: {} };
  const data = { state, inputs: Object.fromEntries(Object.entries(inputs).map(([key, value]) => [key, { value }])) };
  const node = new (nodeTypes.get(type))(run, data);
  await node._execute({});
  return node;
}

/* Tests ----------------------------------------------------------------------------------------------------------- */

describe("trigger engine registration", () => {
  test("does nothing while Trigger Engine is missing", async () => {
    registerTriggerEngine();
    Hooks.callAll(HOOKS.chargeGained, makeActor({ charge: 1 }), 1, 1, 2, "gm");
    await settle();
    assert.deepEqual(CONFIG.queries, {});
  });

  test("registers the nodes and the blueprint file in the PF2e application", () => {
    const { registered } = startEngine([]);
    const [nodes, triggers] = registered;
    assert.deepEqual(nodes.slice(0, 2), ["trigger-engine", "pf2e-trigger"]);
    assert.equal(nodes[2].length, 13);
    assert.ok(nodes[2].every((Node) => Node.type.startsWith("clankery-")));
    assert.deepEqual(triggers, ["trigger-engine", "pf2e-trigger", `modules/${MODULE_ID}/triggers/clankery.json`]);
  });
});

describe("events", () => {
  test("only the active GM fires them, with the token and the acting user", async () => {
    const actor = makeActor({ charge: 1, owner: "player" });
    const token = makeToken(actor);
    const engine = startEngine([sequence("t", ["clankery-charge-gained-event"])]);

    world.asUser("player");
    Hooks.callAll(HOOKS.chargeGained, actor, 1, 1, 2, "player");
    await settle();
    assert.equal(engine.started.length, 0);

    world.asUser("gm");
    Hooks.callAll(HOOKS.chargeGained, actor, 1, 1, 2, "player");
    await settle();
    assert.equal(engine.started.length, 1);
    const { userId, args } = engine.lastEvent;
    assert.equal(userId, "player");
    assert.deepEqual([args.amount, args.value, args.max], [1, 1, 2]);
    assert.equal(args.target.actor, actor);
    assert.equal(args.target.token, token.document);
  });

  test("every event hands over the arguments of its hook", async () => {
    const actor = makeActor({ charge: 1 });
    const cases = [
      [HOOKS.chargeSpent, [2, 1, 3], "clankery-charge-spent-event", { amount: 2, value: 1, max: 3 }],
      [HOOKS.overdriveStarted, [1, 3], "clankery-overdrive-started-event", { value: 1, max: 3 }],
      [HOOKS.overdriveEnded, [], "clankery-overdrive-ended-event", {}],
      [HOOKS.overdriveCheck, ["criticalSuccess", 1, "kinetic-strike"], "clankery-overdrive-check-event", { outcome: "criticalSuccess", gained: 1, action: "kinetic-strike" }],
      [HOOKS.overdriveCheck, ["failure", 0, null], "clankery-overdrive-check-event", { outcome: "failure", gained: 0, action: "" }],
      [HOOKS.unstableUsed, ["explode", 1, 2], "clankery-unstable-used-event", { action: "explode", spent: 1, held: 2 }],
    ];
    const engine = startEngine([...new Set(cases.map(([, , type]) => type))].map((type) => sequence(type, [type])));
    for (const [hook, args, type, expected] of cases) {
      Hooks.callAll(hook, actor, ...args, "gm");
      await settle();
      const { target, ...outputs } = engine.last.node(`${type}0`).outputs;
      assert.equal(target.actor, actor);
      assert.deepEqual(outputs, expected, type);
      assert.equal(engine.lastEvent.userId, "gm");
    }
  });

  test("Unstable Action Used can wait for one action", async () => {
    const actor = makeActor({ charge: 1 });
    const engine = startEngine([sequence("t", ["clankery-unstable-used-event", { action: "megavolt" }], ["clankery-in-overdrive", { target: "target" }])]);
    Hooks.callAll(HOOKS.unstableUsed, actor, "explode", 1, 1, "gm");
    await settle();
    assert.equal(engine.last.cache.t1, undefined);
    Hooks.callAll(HOOKS.unstableUsed, actor, "megavolt", 1, 1, "gm");
    await settle();
    assert.equal(engine.last.cache.t1.followed, "true");
  });
});

describe("loop guard", () => {
  const add = ["clankery-modify-charge", { target: "target", mode: "add", amount: 1 }];
  const spend = ["clankery-modify-charge", { target: "target", mode: "spend", amount: 1 }];

  test("a trigger cannot start itself", async () => {
    const actor = makeActor({ level: 15 });
    makeCombat([actor]);
    startLifecycle();
    startEngine([sequence("a", ["clankery-charge-gained-event"], add)]);
    await modifyCharge(actor, 1);
    await settle();
    assert.equal(getCharge(actor).value, 2);
  });

  test("two triggers cannot start each other forever", async () => {
    const actor = makeActor({ level: 15, charge: 2 });
    makeCombat([actor]);
    startLifecycle();
    startEngine([sequence("a", ["clankery-charge-gained-event"], spend), sequence("b", ["clankery-charge-spent-event"], add)]);
    await modifyCharge(actor, 1);
    await settle();
    assert.equal(getCharge(actor).value, 3); // +1, then a: -1, then b: +1, and there it stops
  });

  test("a finished trigger can start again", async () => {
    const actor = makeActor({ level: 15 });
    makeCombat([actor]);
    startLifecycle();
    startEngine([sequence("a", ["clankery-charge-gained-event"], add)]);
    for (let i = 0; i < 2; i++) {
      await modifyCharge(actor, 1);
      await settle();
    }
    assert.equal(getCharge(actor).value, 4);
  });

  test("a running trigger does not hold back other inventors", async () => {
    const [one, two] = [makeActor({ owner: "player" }), makeActor()];
    const engine = startEngine([sequence("a", ["clankery-charge-gained-event"], ["clankery-use-action", { target: "target", action: "explode" }])]);
    const used = [];
    let answer;
    flow.useAction = (actor) => {
      used.push(actor.id);
      return new Promise((resolve) => (answer = resolve));
    };
    Hooks.callAll(HOOKS.chargeGained, one, 1, 1, 2, "gm");
    await settle();
    world.asUser("gm");
    Hooks.callAll(HOOKS.chargeGained, one, 1, 2, 2, "gm");
    Hooks.callAll(HOOKS.chargeGained, two, 1, 1, 2, "gm");
    await settle();
    assert.equal(engine.started.length, 3);
    assert.deepEqual(used, [one.id, two.id]);
    answer(true);
  });
});

describe("conditions", () => {
  test("Has Charge compares, and is false for anyone who is not an inventor", async () => {
    const target = { actor: makeActor({ level: 15, charge: 2 }) };
    const result = async (compare, amount) => (await runNode("clankery-has-charge", { target, compare, amount })).followed;
    assert.deepEqual(await Promise.all([result("gte", 2), result("gt", 2), result("eq", 2), result("diff", 2), result("lt", 3), result("lte", 1)]), [
      "true", "false", "true", "false", "true", "false",
    ]);
    const other = { actor: makeActor({ charge: null }) };
    assert.equal((await runNode("clankery-has-charge", { target: other, compare: "lt", amount: 5 })).followed, "false");
    assert.equal((await runNode("clankery-has-charge", {})).followed, "false");
  });

  test("In Overdrive has a single exit in the boolean layout", async () => {
    const node = await runNode("clankery-in-overdrive", { target: { actor: makeActor({ charge: 1 }) } }, { state: "boolean" });
    assert.deepEqual([node.followed, node.outputs], ["out", { boolean: true }]);
    assert.equal((await runNode("clankery-in-overdrive", { target: { actor: makeActor() } })).followed, "false");
  });

  test("Can Overdrive follows the round limit", async () => {
    const target = { actor: makeActor() };
    const result = async () => (await runNode("clankery-can-overdrive", { target })).followed;
    assert.equal(await result(), "true");
    makeCombat([target.actor]);
    assert.equal(await result(), "true");
    await useOverdriveSlot(target.actor);
    assert.equal(await result(), "false");
  });
});

describe("actions and values", () => {
  test("Modify Charge adds, spends and sets inside the limits", async () => {
    const actor = makeActor({ level: 15, charge: 1 });
    makeCombat([actor]);
    const change = async (mode, amount) => (await runNode("clankery-modify-charge", { target: { actor }, mode, amount })).outputs;
    assert.deepEqual(await change("add", 2), { value: 3, changed: 2 });
    assert.deepEqual(await change("spend", 9), { value: 0, changed: -3 });
    assert.deepEqual(await change("set", 9), { value: 5, changed: 5 });
  });

  test("Get Charge answers each output", async () => {
    const query = (actor, key) => new (nodeTypes.get("clankery-get-charge"))({}, { inputs: { target: { value: { actor } } } })._query(key);
    const inventor = makeActor({ level: 3, charge: 1 });
    assert.deepEqual([await query(inventor, "value"), await query(inventor, "max"), await query(inventor, "missing")], [1, 3, 2]);
    assert.equal(await query(makeActor({ charge: null }), "missing"), 0);
  });

  test("the player who owns the inventor uses the action and rolls the check", async () => {
    startEngine([]);
    const target = { actor: makeActor({ owner: "player" }) };
    const calls = [];
    flow.useAction = async (actor, id) => {
      calls.push([game.user.id, actor, id]);
      return true;
    };
    flow.rollOverdriveCheck = async (actor) => {
      calls.push([game.user.id, actor]);
      return { outcome: "criticalSuccess", gained: 1, crit: true };
    };
    assert.equal((await runNode("clankery-use-action", { target, action: "megavolt" })).followed, "true");
    const { outputs } = await runNode("clankery-roll-overdrive", { target });
    assert.deepEqual(outputs, { outcome: "criticalSuccess", gained: 1 });
    assert.deepEqual(calls, [["player", target.actor, "megavolt"], ["player", target.actor]]);
  });

  test("a closed dialog, a player who left and a missing target are normal outcomes", async () => {
    startEngine([]);
    const target = { actor: makeActor({ owner: "player" }) };
    flow.useAction = async () => false;
    assert.equal((await runNode("clankery-use-action", { target, action: "explode" })).followed, "false");
    flow.rollOverdriveCheck = async () => null;
    assert.deepEqual((await runNode("clankery-roll-overdrive", { target })).outputs, { outcome: "null", gained: 0 });
    flow.useAction = () => Promise.reject(new Error("timeout"));
    assert.equal((await runNode("clankery-use-action", { target, action: "explode" })).followed, "false");
    assert.equal((await runNode("clankery-use-action", { action: "explode" })).followed, "false");
    assert.equal((await runNode("clankery-modify-charge", {})).followed, "out");
    assert.deepEqual(world.notifications, []);
  });

  test("the player's client only answers a GM, and only for its own inventor", async () => {
    startEngine([]);
    const [mine, theirs] = [makeActor({ owner: "player" }), makeActor()];
    const ask = (actor) => game.users.get("player").query(`${MODULE_ID}.prompt`, { step: "use", actorUuid: actor.uuid, entryId: "explode" });
    assert.equal(await ask(mine), true);
    assert.equal(await ask(theirs), null);
    world.asUser("player");
    assert.equal(await ask(mine), null);
  });
});

/* Blueprints ------------------------------------------------------------------------------------------------------ */

const inState = (list, state) => (list ?? []).filter((schema) => !schema.state || schema.state === state);
const ID = /^[A-Za-z0-9]{16}$/;

function valueProblem({ type, field = {} }, value) {
  if (field.options) return field.options.some((option) => (option.value ?? option) === value) ? null : `"${value}" is not an option`;
  if (type === "outcome") return ["criticalFailure", "failure", "success", "criticalSuccess"].includes(value) ? null : `bad outcome ${value}`;
  if (!(type in FIELD_DEFAULTS)) return `a ${type} needs a connection`;
  if (typeof value !== (type === "number" ? "number" : type === "boolean" ? "boolean" : "string")) return `${value} is not a ${type}`;
  return value < field.min || value > field.max ? `${value} is out of range` : null;
}

/** Everything that would make Trigger Engine drop a node, an entry or a connection of the trigger. */
function problemsOf({ id, name, description, nodes }) {
  const problems = [];
  const unknown = nodes.filter((node) => !nodeTypes.has(node.type));
  if (unknown.length) return unknown.map((node) => `${node.type}: unknown type`);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const describeNode = (node) => {
    const Node = nodeTypes.get(node.type);
    const state = node.state ?? Node.states?.[0];
    const custom = Object.values(node.custom?.outputs ?? {}).map((entry) => ({ key: entry.id, type: entry.type }));
    return {
      Node,
      inputs: inState(Node.defineInputs, state),
      outputs: [...inState(Node.defineOutputs, state), ...custom],
      outs: Node.isEvent ? [{ key: "out" }] : inState(Node.defineOuts, state),
    };
  };
  if (!ID.test(id) || !name || !description) problems.push("bad id, name or description");
  if (byId.size !== nodes.length) problems.push("repeated node id");
  if (nodes.filter((node) => nodeTypes.get(node.type).isEvent).length !== 1) problems.push("needs exactly one event");

  const reached = new Set();
  for (const node of nodes) {
    const report = (text) => problems.push(`${node.type}: ${text}`);
    const { Node, inputs, outs } = describeNode(node);
    if (Node.isEvent) reached.add(node.id);
    if (!ID.test(node.id)) report("bad id");
    if (!Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)) report("no position");
    if (node.state && !Node.states?.includes(node.state)) report(`unknown state ${node.state}`);

    for (const [key, entry] of Object.entries(node.custom?.outputs ?? {})) {
      if (key !== entry.id || !ID.test(key) || !entry.input || entry.slug !== Node.customOutputs) report(`bad custom output ${key}`);
    }
    for (const [key, { value, connection }] of Object.entries(node.inputs ?? {})) {
      const schema = inputs.find((input) => input.key === key);
      if (!schema) {
        report(`unknown input ${key}`);
        continue;
      }
      if (!connection) {
        const problem = valueProblem(schema, value);
        if (problem) report(`${key}: ${problem}`);
        continue;
      }
      const [sourceId, middle, output] = connection.split(":");
      const source = byId.get(sourceId);
      const type = source && describeNode(source).outputs.find((entry) => entry.key === output)?.type;
      if (source && !nodeTypes.get(source.type).hasIn) reached.add(sourceId);
      if (middle !== "outputs" || !type) report(`${key}: broken connection`);
      else if (type !== schema.type && !CONVERTORS[type]?.includes(schema.type)) report(`${key}: ${type} does not fit ${schema.type}`);
      if (Node.isEvent || schema.field?.connector === false) report(`${key}: has no connector`);
    }
    for (const [key, { connection }] of Object.entries(node.outs ?? {})) {
      const [targetId, middle, end] = connection.split(":");
      const target = byId.get(targetId);
      const Target = target && nodeTypes.get(target.type);
      if (!outs.some((out) => out.key === key)) report(`unknown exit ${key}`);
      if (!target || middle !== "ins" || end !== "in" || Target.isEvent || !Target.hasIn) report(`${key}: broken connection`);
      reached.add(targetId);
    }
  }
  for (const node of nodes) if (!reached.has(node.id)) problems.push(`${node.type}: never reached`);
  return problems;
}

describe("shipped blueprints", () => {
  const byName = (start) => blueprints.filter(({ name }) => name.startsWith(start));

  test("match the schema of the nodes they use", () => {
    assert.equal(blueprints.length, 6);
    for (const blueprint of blueprints) assert.deepEqual(problemsOf(blueprint), [], blueprint.name);
  });

  test("have unique ids and do not turn themselves on", () => {
    const ids = blueprints.flatMap(({ id, nodes }) => [id, ...nodes.map((node) => node.id)]);
    assert.equal(new Set(ids).size, ids.length);
    for (const blueprint of blueprints) {
      assert.deepEqual(Object.keys(blueprint), ["id", "name", "description", "folder", "tags", "priority", "nodes"]);
    }
  });

  test("the schema check notices broken blueprints", () => {
    const broken = (change) => {
      const copy = structuredClone(byName("Announce")[0]);
      change(copy.nodes);
      return problemsOf(copy).length;
    };
    assert.ok(broken(([event]) => (event.type = "clankery-nothing")));
    assert.ok(broken(([, compare]) => (compare.inputs.compare.value = "same")));
    assert.ok(broken(([event, compare]) => (compare.inputs.a.connection = `${event.id}:outputs:nothing`)));
    assert.ok(broken(([event, compare]) => (compare.inputs.a.connection = `${event.id}:outputs:target`)));
    assert.ok(broken(([event]) => delete event.outs));
  });

  test("their texts exist in both languages", () => {
    const keys = JSON.stringify(blueprints).match(/CLANKERY\.[\w.]+/g);
    assert.ok(keys.length >= 5);
    for (const key of keys) for (const strings of Object.values(lang)) assert.equal(typeof read(strings, key), "string", key);
  });

  test("full Charge is announced once it is reached", async () => {
    const actor = makeActor();
    makeCombat([actor]);
    startLifecycle();
    startEngine(byName("Announce"));
    await modifyCharge(actor, 1);
    await settle();
    assert.equal(world.messages.size, 0);
    await modifyCharge(actor, 1);
    await settle();
    assert.deepEqual(world.messages.map((m) => m.content), ["CLANKERY.Integrations.Trigger.FullCharge"]);
  });

  test("Fiddling Movement is offered on the inventor's own turn, at zero Charge", async () => {
    const [actor, foe] = [makeActor(), makeActor({ charge: null, alliance: "opposition" })];
    const combat = makeCombat([actor, foe]);
    startEngine(byName("Offer"));
    const used = [];
    flow.useAction = async (_actor, id) => used.push(id);
    const spendLast = async () => {
      Hooks.callAll(HOOKS.unstableUsed, actor, "explode", 1, 1, "gm");
      await settle();
    };
    world.confirm = false;
    await spendLast();
    assert.deepEqual(used, []);
    world.confirm = true;
    await spendLast();
    assert.deepEqual(used, ["fiddling-movement"]);
    combat.turn = 1;
    await spendLast();
    assert.equal(used.length, 1);
  });

  test("a frightful aura is announced to inventors who can leap away", async () => {
    const engine = startEngine(byName("Warn"));
    const enter = (options) => engine.fire("aura-enter-event", { target: { actor: makeActor(options) }, source: { actor: makeActor() } });
    await enter({ charge: 0, feats: ["explosive-leap"] });
    await enter({ charge: 1 });
    assert.equal(world.messages.size, 0);
    await enter({ charge: 1, feats: ["explosive-leap"] });
    assert.equal(world.messages.size, 1);
  });

  test("only a critical hit with the innovation refunds Charge", async () => {
    const weapons = [{ type: "weapon", slug: "wrench", _id: "innovation000000" }, { type: "weapon", slug: "dagger", _id: "dagger0000000000" }];
    const actor = makeActor({ items: weapons, flags: { pf2e: { innovationId: "innovation000000" } } });
    makeCombat([actor]);
    const engine = startEngine(byName("House rule"));
    const attack = async (weapon, outcome) => {
      await engine.fire("attack-roll-event", { origin: { actor }, target: { actor: makeActor() }, item: actor.items.get(weapon), outcome });
      return getCharge(actor).value;
    };
    assert.equal(await attack("innovation000000", "success"), 0);
    assert.equal(await attack("dagger0000000000", "criticalSuccess"), 0);
    assert.equal(await attack("innovation000000", "criticalSuccess"), 1);
  });

  test("the reminder appears after the encounter, not when Charge runs out in it", async () => {
    const actor = makeActor({ charge: 1 });
    const combat = makeCombat([actor]);
    startLifecycle();
    startEngine(byName("Remind"));
    await setCharge(actor, 0);
    await settle();
    assert.equal(world.messages.size, 0);
    await setCharge(actor, 1);
    await combat.delete();
    await settle();
    assert.equal(getCharge(actor).value, 0);
    assert.equal(world.messages.size, 1);
  });

  test("the start of Overdrive pings the centre of the token", async () => {
    const actor = makeActor();
    const token = makeToken(actor);
    token.document.object.center = { x: 50, y: 75 };
    makeCombat([actor]);
    startLifecycle();
    startEngine(byName("Ping"));
    await modifyCharge(actor, 1);
    await settle();
    assert.deepEqual(world.ping, { x: 50, y: 75 });
  });
});

/* Texts ----------------------------------------------------------------------------------------------------------- */

describe("texts", () => {
  const keysOf = (value, path = "") =>
    typeof value === "string" ? [path] : Object.entries(value).flatMap(([key, child]) => keysOf(child, `${path}/${key}`));
  /** Entry names that Trigger Engine already translates. */
  const KNOWN = ["target", "boolean", "outcome"];

  test("both languages have the same keys", () => {
    assert.deepEqual(keysOf(lang["pt-BR"]).sort(), keysOf(lang.en).sort());
  });

  for (const [code, strings] of Object.entries(lang)) {
    test(`every node, entry and option has a name in ${code}`, () => {
      const nodes = strings["trigger-engine"]["pf2e-trigger"].node;
      const written = Object.values(nodes).flatMap((list) => Object.keys(list));
      assert.deepEqual(written.sort(), ourNodes.map((Node) => Node.type).sort());
      for (const { category, type, defineInputs, defineOutputs } of ourNodes) {
        const node = nodes[category][type];
        assert.ok(node.title && node.tooltip, type);
        for (const { key, field } of defineInputs ?? []) {
          if (!KNOWN.includes(key)) assert.ok(node.inputs[key].title, `${type} ${key}`);
          for (const option of field?.options ?? []) if (!option.label) assert.ok(node.inputs[key].options[option], `${type} ${option}`);
        }
        for (const { key } of defineOutputs ?? []) if (!KNOWN.includes(key)) assert.ok(node.outputs[key].title, `${type} ${key}`);
      }
    });
  }
});

/* Toolbelt and Dailies -------------------------------------------------------------------------------------------- */

describe("toolbelt", () => {
  test("Target Helper counts as active only when its setting is on", () => {
    assert.equal(targetHelperActive(), false);
    let enabled = false;
    game.toolbelt = { getToolSetting: (tool, key) => tool === "targetHelper" && key === "enabled" && enabled };
    assert.equal(targetHelperActive(), false);
    enabled = true;
    assert.equal(targetHelperActive(), true);
  });

  test("the flags name the targets and, if there is one, the save", () => {
    const actor = makeActor({ items: [{ type: "feat", slug: "megavolt" }] });
    const item = actor.items.find((i) => i.slug === "megavolt");
    const { document } = makeToken(actor);
    const flags = buildTargetHelperFlags({
      actor, item, targets: [document, "Scene.scene.Token.other"], save: { statistic: "reflex", dc: 20, basic: true, spent: 2 },
      options: ["clankery:spent:2"], traits: ["unstable"],
    });
    assert.deepEqual(flags["pf2e-toolbelt"].targetHelper, {
      author: actor.uuid,
      item: item.uuid,
      targets: [document.uuid, "Scene.scene.Token.other"],
      saveVariants: { null: { statistic: "reflex", dc: 20, basic: true } },
      options: ["clankery:spent:2"],
      traits: ["unstable"],
      private: false,
    });
    const bare = buildTargetHelperFlags({ actor, targets: [] })["pf2e-toolbelt"].targetHelper;
    assert.ok(!("saveVariants" in bare) && !("item" in bare));
  });

  test("saves on our messages reach the callback, rerolls included", () => {
    const saves = [];
    onToolbeltSave(({ message, token, ...save }) => saves.push([message.id, token.id, save]));
    const ours = { id: "ours", flags: { [MODULE_ID]: { card: true } } };
    const roll = (hook, message, success, value) =>
      Hooks.callAll(`pf2e-toolbelt.${hook}`, { message, target: { id: "token" }, data: { success, value } });
    roll("rollSave", { id: "other", flags: {} }, "success", 25);
    roll("rollSave", ours, "failure", 12);
    roll("rerollSave", ours, "success", 22);
    assert.deepEqual(saves, [
      ["ours", "token", { outcome: "failure", total: 12, reroll: false }],
      ["ours", "token", { outcome: "success", total: 22, reroll: true }],
    ]);
  });
});

describe("dailies", () => {
  test("registers one daily, and only when PF2e Dailies is active", () => {
    registerDailies();
    Hooks.callAll("ready");
    const registered = [];
    game.dailies = { api: { registerCustomDailies: (list) => registered.push(...list) } };
    registerDailies();
    Hooks.callAll("ready");
    assert.equal(registered.length, 1);
    assert.equal(registered[0].label, CATALOG["ubiquitous-overdrive"].name);
    assert.match(registered[0].items[0].uuid, /^Compendium\.magnis-inventive-clankery\.clankery-feats\.Item\.\w{16}$/);
  });

  test("offers up to six other party members and stores the choice", async () => {
    const actor = makeActor();
    const members = [actor, ...Array.from({ length: 7 }, (_, i) => makeActor({ name: `Ally ${i}`, charge: null }))];
    game.actors.party = { members };
    const daily = alliesDaily();
    const rows = daily.rows(actor);
    assert.equal(rows.length, 6);
    assert.equal(rows[0].options.length, 8);
    assert.ok(rows[0].options.every((option) => option.value !== actor.uuid));
    game.actors.party = { members: members.slice(0, 3) };
    assert.equal(daily.rows(actor).length, 2);
    game.actors.party = null;
    assert.deepEqual(daily.rows(actor), []);

    const lines = [];
    const messages = { addGroup: (name) => lines.push(name), add: (_group, { label }) => lines.push(label) };
    await daily.process({ actor, rows: { ally1: members[1].uuid, ally2: "", ally3: members[2].uuid }, messages });
    assert.deepEqual(actor.getFlag(MODULE_ID, "allies"), [members[1].uuid, members[2].uuid]);
    assert.deepEqual(lines, ["allies", "Ally 0", "Ally 1"]);
    await daily.process({ actor, rows: { ally1: "" }, messages });
    assert.deepEqual(actor.getFlag(MODULE_ID, "allies"), []);
  });
});
