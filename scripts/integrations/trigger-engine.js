/**
 * Trigger Engine nodes and shipped blueprints. User reference: docs/TRIGGERS.md.
 * Everything starts from the hooks that Trigger Engine fires in its own `init`, so nothing runs without that module.
 */
import { HOOKS, MODULE_ID, MODULE_TITLE } from "../constants.js";
import { entries, usable } from "../core/catalog.js";
import { getCharge, getRound, inOverdrive, isInventor, modifyCharge, playerOf, setCharge } from "../core/state.js";
import { rollOverdriveCheck } from "../flow/overdrive.js";
import { useAction } from "../flow/use.js";

const ENGINE_ID = "trigger-engine";
const APPLICATION_ID = "pf2e-trigger";
/** Trigger Engine has no public way to fire a registered event. This is the query it uses for its own events. */
const ENGINE_QUERY = `${ENGINE_ID}.user-query`;
const PROMPT_QUERY = `${MODULE_ID}.prompt`;
/** How long a trigger waits for the player to answer, in milliseconds. */
const PROMPT_TIMEOUT = 120_000;
const RUN_CONTEXT = "clankery-run";

const COMPARE = {
  eq: { label: "=", test: (a, b) => a === b },
  gt: { label: ">", test: (a, b) => a > b },
  gte: { label: "≥", test: (a, b) => a >= b },
  lt: { label: "<", test: (a, b) => a < b },
  lte: { label: "≤", test: (a, b) => a <= b },
  diff: { label: "≠", test: (a, b) => a !== b },
};

/* Schemas --------------------------------------------------------------------------------------------------------- */

const TARGET = { key: "target", type: "target" };
const number = (key) => ({ key, type: "number" });
const text = (key) => ({ key, type: "text" });
const AMOUNT = { ...number("amount"), field: { default: 1, min: 0, step: 1 } };
const select = (key, options, initial) => ({ ...text(key), field: { type: "select", connector: false, default: initial, options } });
const actionOptions = (list) => list.map(({ id, name }) => ({ value: id, label: name }));
const icon = (unicode) => ({ unicode, fontWeight: "900" });

/** Event nodes. `outputs` follow the order of the hook arguments, between the actor and the final user id. */
const EVENTS = [
  {
    type: "clankery-charge-gained-event",
    hook: HOOKS.chargeGained,
    icon: icon("\uf0e7"),
    outputs: [number("amount"), number("value"), number("max")],
  },
  {
    type: "clankery-charge-spent-event",
    hook: HOOKS.chargeSpent,
    icon: icon("\uf243"),
    outputs: [number("amount"), number("value"), number("max")],
  },
  {
    type: "clankery-overdrive-started-event",
    hook: HOOKS.overdriveStarted,
    icon: icon("\uf625"),
    outputs: [number("value"), number("max")],
  },
  { type: "clankery-overdrive-ended-event", hook: HOOKS.overdriveEnded, icon: icon("\uf011"), outputs: [] },
  {
    type: "clankery-overdrive-check-event",
    hook: HOOKS.overdriveCheck,
    icon: icon("\uf6cf"),
    outputs: [{ key: "outcome", type: "outcome" }, number("gained"), text("action")],
  },
  {
    type: "clankery-unstable-used-event",
    hook: HOOKS.unstableUsed,
    icon: icon("\ue4e9"),
    inputs: [select("action", ["any", ...actionOptions(entries().filter((entry) => entry.unstable))], "any")],
    outputs: [text("action"), number("spent"), number("held")],
  },
];

/* Loop guard ------------------------------------------------------------------------------------------------------ */

/**
 * Triggers now running because of one of our events, on this client.
 * `chain`: that trigger and the ones that led to it. `actors`: uuids of the inventors it touches.
 * While a run lasts, a new event of those inventors cannot start any trigger of the chain. Each nested run adds one
 * trigger to the chain, so a chain ends at the latest when every trigger ran once.
 */
const runs = new Set();

const chainOf = (actor) => [...new Set([...runs].filter((run) => run.actors.has(actor.uuid)).flatMap((run) => run.chain))];

/** Fires an event of ours. Only the active GM does, because the hooks run on every client. */
async function fireEvent({ type, outputs }, actor, args) {
  if (!game.user.isActiveGM) return;
  const token = actor.token ?? actor.getActiveTokens(true, true)[0];
  const values = Object.fromEntries(outputs.map(({ key }, index) => [key, args[index] ?? ""]));
  await CONFIG.queries[ENGINE_QUERY]({
    _type: "execute-event",
    applicationKey: `${ENGINE_ID}:${APPLICATION_ID}`,
    eventName: type,
    userId: args[outputs.length],
    args: { ...values, target: { actor, token }, chain: chainOf(actor) },
  });
}

/* Steps that belong to the player --------------------------------------------------------------------------------- */

const STEPS = {
  use: (actor, entryId) => useAction(actor, entryId),
  check: (actor) => rollOverdriveCheck(actor),
};

/** Runs a step on the client of the user who plays the inventor, so the dialog and the dice are theirs. */
async function askPlayer(actor, step, entryId = null) {
  const user = playerOf(actor);
  if (!user) return null;
  if (user.isSelf) return STEPS[step](actor, entryId);
  try {
    return await user.query(PROMPT_QUERY, { step, actorUuid: actor.uuid, entryId }, { timeout: PROMPT_TIMEOUT });
  } catch {
    return null; // The player left or did not answer in time.
  }
}

/** Player side of askPlayer. Only a GM may ask, and only for an actor this user owns. */
async function answerPrompt({ step, actorUuid, entryId }, { user }) {
  const actor = await fromUuid(actorUuid);
  if (!user.isGM || !actor?.isOwner) return null;
  return STEPS[step](actor, entryId);
}

/* Nodes ----------------------------------------------------------------------------------------------------------- */

/** Builds the node classes. The base class only exists while Trigger Engine is active. */
export function createNodes(TriggerNode) {
  class ClankeryNode extends TriggerNode {
    static tags = ["clankery"];

    get module() {
      return MODULE_TITLE;
    }

    async getActor() {
      return (await this.getInputValue("target"))?.actor ?? null;
    }
  }

  const eventNode = ({ type, icon, inputs = null, outputs }) =>
    class extends ClankeryNode {
      static type = type;
      static isEvent = true;
      static defineInputs = inputs;
      static defineOutputs = [TARGET, ...outputs];

      get icon() {
        return icon;
      }

      async _execute({ target, chain, ...values }) {
        if (chain.includes(this.triggerPath)) return true;
        if (inputs && !["any", values.action].includes(await this.getInputValue("action"))) return true;

        this.sceneContext = target.token;
        this.setOutputValue("target", target);
        for (const { key } of outputs) this.setOutputValue(key, values[key]);

        const run = { chain: [...chain, this.triggerPath], actors: new Set([target.actor.uuid]) };
        this.setContext(RUN_CONTEXT, run);
        runs.add(run);
        try {
          return await this.executeNext("out");
        } finally {
          runs.delete(run);
        }
      }
    };

  /** Same two layouts as the engine's own conditions: two exits, or one exit and a boolean output. */
  const conditionNode = ({ type, inputs = [], test }) =>
    class extends ClankeryNode {
      static type = type;
      static category = "condition";
      static states = ["split", "boolean"];
      static defineInputs = [TARGET, ...inputs];
      static defineOuts = [
        { key: "true", state: "split" },
        { key: "false", state: "split" },
        { key: "out", state: "boolean" },
      ];
      static defineOutputs = [{ key: "boolean", type: "boolean", state: "boolean" }];

      get headerColor() {
        return "#188600";
      }

      get icon() {
        return { unicode: "\ue14f" };
      }

      async _execute() {
        const actor = await this.getActor();
        const result = isInventor(actor) && (await test(actor, this));
        if (this.state === "split") return this.executeNext(String(result));
        this.setOutputValue("boolean", result);
        return this.executeNext("out");
      }
    };

  /**
   * `run(actor, node)` may return the exit to follow; the default is the first one. Without an inventor nothing is done
   * and the trigger goes on through the last exit, because the engine's own actions never stop a trigger either.
   */
  const actionNode = ({ type, icon, inputs = [], outputs = null, outs = ["out"], asksPlayer = false, run }) =>
    class extends ClankeryNode {
      static type = type;
      static category = "action";
      static defineInputs = [TARGET, ...inputs];
      static defineOuts = outs.map((key) => ({ key }));
      static defineOutputs = outputs;

      get headerColor() {
        return "#2162bd";
      }

      get icon() {
        return icon;
      }

      get isEmit() {
        return asksPlayer;
      }

      async _execute() {
        const actor = await this.getActor();
        if (!isInventor(actor)) return this.executeNext(outs.at(-1));
        this.getContext(RUN_CONTEXT)?.actors.add(actor.uuid);
        return this.executeNext((await run(actor, this)) ?? outs[0]);
      }
    };

  class GetCharge extends ClankeryNode {
    static type = "clankery-get-charge";
    static category = "value";
    static hasIn = false;
    static defineOuts = null;
    static defineInputs = [TARGET];
    static defineOutputs = [number("value"), number("max"), number("missing")];

    get headerColor() {
      return "#6b5646";
    }

    get icon() {
      return icon("\uf240");
    }

    async _query(key) {
      const { value, max } = getCharge(await this.getActor()) ?? { value: 0, max: 0 };
      return { value, max, missing: max - value }[key];
    }
  }

  return [
    ...EVENTS.map(eventNode),

    conditionNode({
      type: "clankery-has-charge",
      inputs: [
        select("compare", Object.entries(COMPARE).map(([value, { label }]) => ({ value, label })), "gte"),
        AMOUNT,
      ],
      test: async (actor, node) => {
        const compare = COMPARE[await node.getInputValue("compare")];
        return compare.test(getCharge(actor).value, await node.getInputValue("amount"));
      },
    }),
    conditionNode({ type: "clankery-in-overdrive", test: inOverdrive }),
    conditionNode({ type: "clankery-can-overdrive", test: (actor) => getRound(actor).remaining > 0 }),

    actionNode({
      type: "clankery-modify-charge",
      icon: icon("\uf1de"),
      inputs: [select("mode", ["add", "spend", "set"], "add"), AMOUNT],
      outputs: [number("value"), number("changed")],
      run: async (actor, node) => {
        const mode = await node.getInputValue("mode");
        const amount = await node.getInputValue("amount");
        const { value, delta } =
          mode === "set" ? await setCharge(actor, amount) : await modifyCharge(actor, mode === "spend" ? -amount : amount);
        node.setOutputValue("value", value);
        node.setOutputValue("changed", delta);
      },
    }),
    actionNode({
      type: "clankery-use-action",
      icon: icon("\uf04b"),
      inputs: [select("action", actionOptions(usable()), "explode")],
      outs: ["true", "false"],
      asksPlayer: true,
      run: async (actor, node) => {
        const used = await askPlayer(actor, "use", await node.getInputValue("action"));
        return String(!!used);
      },
    }),
    actionNode({
      type: "clankery-roll-overdrive",
      icon: icon("\uf6cf"),
      outputs: [{ key: "outcome", type: "outcome" }, number("gained")],
      asksPlayer: true,
      run: async (actor, node) => {
        const check = await askPlayer(actor, "check");
        node.setOutputValue("outcome", check?.outcome ?? "null");
        node.setOutputValue("gained", check?.gained ?? 0);
      },
    }),

    GetCharge,
  ];
}

/** Adds our nodes, events and blueprints to the PF2e application of Trigger Engine. */
export function register() {
  Hooks.once("triggerEngine.registerNodes", (registerNodes) => {
    registerNodes(ENGINE_ID, APPLICATION_ID, createNodes(globalThis.triggerEngine.TriggerNode));
    CONFIG.queries[PROMPT_QUERY] = answerPrompt;
    for (const event of EVENTS) Hooks.on(event.hook, (actor, ...args) => fireEvent(event, actor, args));
  });
  Hooks.once("triggerEngine.registerTriggers", (registerTriggers) => {
    registerTriggers(ENGINE_ID, APPLICATION_ID, `modules/${MODULE_ID}/triggers/clankery.json`);
  });
}
