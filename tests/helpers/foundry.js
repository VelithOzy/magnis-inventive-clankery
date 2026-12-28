/**
 * Small mock of the Foundry and PF2e globals used by the module, for `node --test`.
 *
 *   const world = installFoundry({ settings: { hardCap: true } });
 *   const actor = makeActor({ level: 5, charge: 2, items: [{ type: "feat", slug: "megavolt" }], owner: "player" });
 *   const combat = await makeCombat([actor], { round: 1, turn: 0 });
 *   actor.skills.crafting.outcomes.push("success", null); // null = the dialog was closed
 *   world.asUser("player");
 *   world.notifications; world.messages; world.hookLog;
 *
 * Tests run on the client of one user, `game.user`. The answer to a query runs on the client of the user who is asked.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { registerHooks } from "node:module";

export const MODULE_ID = "magnis-inventive-clankery";
const CHARGE_SLUG = "clankery-charge";
const OUTCOMES = ["criticalFailure", "failure", "success", "criticalSuccess"];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/* Utilities ------------------------------------------------------------------------------------------------------- */

let idCounter = 0;
const randomID = () => String(++idCounter).padStart(16, "0");
const deepClone = (value) => {
  if (Array.isArray(value)) return value.map(deepClone);
  if (value?.constructor === Object) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepClone(v)]));
  return value;
};
const getProperty = (object, path) => path.split(".").reduce((value, key) => value?.[key], object);
function setProperty(object, path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  const target = keys.reduce((parent, key) => (parent[key] ??= {}), object);
  target[last] = value;
  return true;
}
function mergeObject(original, other = {}, { inplace = true } = {}) {
  const result = inplace ? original : deepClone(original);
  for (const [path, value] of Object.entries(other)) {
    const current = getProperty(result, path);
    if (value?.constructor === Object && isObject(current)) mergeObject(current, value);
    else setProperty(result, path, deepClone(value));
  }
  return result;
}
const isEmpty = (value) => value == null || (typeof value === "object" && Object.keys(value).length === 0);

export class Collection extends Map {
  get contents() {
    return [...this.values()];
  }
  [Symbol.iterator]() {
    return this.values();
  }
  find(fn) {
    return this.contents.find(fn);
  }
  filter(fn) {
    return this.contents.filter(fn);
  }
  map(fn) {
    return this.contents.map(fn);
  }
  some(fn) {
    return this.contents.some(fn);
  }
}

/** Users on whose clients the code runs, one asked by the other. Empty on the client of the test itself. */
const clients = new AsyncLocalStorage();
const otherClients = () => clients.getStore() ?? [];

class MockHooks {
  #events = new Map();
  #nextId = 1;
  log = [];
  on(name, fn, { once = false } = {}) {
    const id = this.#nextId++;
    this.#events.set(name, [...(this.#events.get(name) ?? []), { id, fn, once }]);
    return id;
  }
  once(name, fn) {
    return this.on(name, fn, { once: true });
  }
  off(name, target) {
    const list = this.#events.get(name) ?? [];
    this.#events.set(name, list.filter((entry) => entry.id !== target && entry.fn !== target));
  }
  #run(name, args, cancellable) {
    for (const entry of [...(this.#events.get(name) ?? [])]) {
      if (entry.once) this.off(name, entry.id);
      const result = entry.fn(...args);
      if (cancellable && result === false) return false;
    }
    return true;
  }
  callAll(name, ...args) {
    this.log.push([name, ...args]);
    return this.#run(name, args, false);
  }
  call(name, ...args) {
    this.log.push([name, ...args]);
    return this.#run(name, args, true);
  }
  /** A document changed: runs the hook on every client that takes part, the one of the test first. */
  broadcast(name, ...args) {
    this.log.push([name, ...args]);
    const users = new Set([clients.run([], () => game.user), ...otherClients()]);
    [...users].forEach((user, index) => clients.run(index ? [user] : [], () => this.#run(name, args, false)));
  }
}

/* Documents ------------------------------------------------------------------------------------------------------- */

let registry = new Map();

class MockDocument {
  static documentName = "Document";
  constructor({ id = randomID(), name = "", flags = {}, ...data } = {}) {
    Object.assign(this, data, { id, _id: id, name, flags: deepClone(flags) });
  }
  get documentName() {
    return this.constructor.documentName;
  }
  get uuid() {
    return `${this.documentName}.${this.id}`;
  }
  get isOwner() {
    return this.testUserPermission(game.user, "OWNER");
  }
  testUserPermission(user) {
    return user.isGM || (this.ownership?.[user.id] ?? this.ownership?.default ?? 0) >= 3;
  }
  canUserModify(user) {
    return this.testUserPermission(user);
  }
  getFlag(scope, key) {
    return getProperty(this.flags[scope] ?? {}, key);
  }
  setFlag(scope, key, value) {
    return this.update({ [`flags.${scope}.${key}`]: value });
  }
  async unsetFlag(scope, key) {
    const keys = key.split(".");
    const last = keys.pop();
    const parent = keys.length ? this.getFlag(scope, keys.join(".")) : this.flags[scope];
    if (parent) delete parent[last];
    Hooks.broadcast(`update${this.documentName}`, this, { flags: { [scope]: {} } }, {}, game.user.id);
    return this;
  }
  /** `recursive: false` replaces whole fields, as in Foundry. */
  async update(changes, options = {}) {
    if (!this.canUserModify(game.user)) throw new Error(`${game.user.name} lacks permission to update ${this.uuid}`);
    if (options.recursive === false) Object.assign(this, deepClone(changes));
    else mergeObject(this, changes);
    Hooks.broadcast(`update${this.documentName}`, this, mergeObject({}, changes), options, game.user.id);
    return this;
  }
  updateSource(changes) {
    mergeObject(this, changes);
  }
  register() {
    registry.set(this.uuid, this);
    return this;
  }
}

class MockItem extends MockDocument {
  static documentName = "Item";
  constructor(source, { parent: actor }) {
    const { slug: given, ...data } = source;
    const slug = data.system?.slug ?? given ?? data.name?.toLowerCase().replace(/[^a-z0-9]+/g, "-") ?? null;
    super({ type: "feat", name: slug, img: "", ...deepClone(data), id: data._id ?? data.id ?? randomID() });
    this.system = mergeObject({ rules: [], description: { value: "" }, traits: { value: [] } }, data.system ?? {});
    this.system.slug = slug;
    this.actor = this.parent = actor;
  }
  get slug() {
    return this.system.slug;
  }
  /** Where the item was copied from. */
  get sourceId() {
    return this._stats?.duplicateSource ?? this._stats?.compendiumSource ?? null;
  }
  get _source() {
    return this;
  }
  get uuid() {
    return `${this.actor.uuid}.Item.${this.id}`;
  }
  get badge() {
    return this.system.badge ?? null;
  }
  /** Set `expired` on the item to simulate the end of its duration. */
  get remainingDuration() {
    return { expired: !!this.expired };
  }
  isOfType(...types) {
    return types.includes(this.type) || (types.includes("physical") && ["weapon", "armor", "equipment", "shield"].includes(this.type));
  }
  testUserPermission(user) {
    return this.actor.testUserPermission(user);
  }
  getRollOptions(prefix) {
    return [`${prefix}:slug:${this.slug}`];
  }
  getOriginData() {
    return { actor: this.actor.uuid, uuid: this.uuid, type: this.type, rollOptions: [`origin:item:slug:${this.slug}`] };
  }
  toObject() {
    const { type, name, img, system, flags, sort = 0, _stats = {} } = this;
    return deepClone({ _id: this.id, type, name, img, system, flags, sort, _stats });
  }
  async delete() {
    await this.actor.deleteEmbeddedDocuments("Item", [this.id]);
    return this;
  }
}

/** The part of PF2e's Statistic that the module uses. Outcomes are scripted; every call is recorded. */
class MockStatistic {
  outcomes = [];
  calls = [];
  constructor(actor, slug, { rank = 1, mod = 10, dc = 20 } = {}) {
    Object.assign(this, { actor, slug, rank, mod, dc: { value: dc }, check: { mod, roll: (args) => this.roll(args) } });
  }
  async roll(args = {}) {
    this.calls.push(args);
    const outcome = this.outcomes.length ? this.outcomes.shift() : "success";
    if (!outcome) return null;
    const { identifier, extraRollOptions = [], dc } = args;
    const roll = { total: 20, degreeOfSuccess: OUTCOMES.indexOf(outcome) };
    const message = await postCheck(this.actor, { identifier, outcome, options: extraRollOptions, dc, statistic: this.slug, rolls: [roll] });
    await args.callback?.(roll, outcome, message, args.event ?? null);
    return roll;
  }
}

/** Creates the chat message of a check, as the system does. Use `isReroll: true` for a Hero Point. */
export function postCheck(actor, { identifier, outcome, options = [], dc = null, statistic = "crafting", isReroll = false, rolls = [] }) {
  const context = { type: "skill-check", identifier, outcome, options, dc, actor: actor.id, isReroll, domains: [statistic] };
  return ChatMessage.create({ speaker: { actor: actor.id }, rolls, flags: { pf2e: { context } } });
}

class MockActor extends MockDocument {
  static documentName = "Actor";
  damageApplied = [];

  get class() {
    return this.itemTypes.class[0] ?? null;
  }
  get level() {
    return this.system.details.level.value;
  }
  get itemTypes() {
    const types = ["class", "feat", "action", "effect", "condition", "weapon", "armor", "shield", "equipment", "consumable"];
    return Object.fromEntries(types.map((type) => [type, this.items.filter((item) => item.type === type)]));
  }
  get conditions() {
    return { bySlug: (slug) => this.itemTypes.condition.filter((c) => c.slug === slug), active: this.itemTypes.condition };
  }
  get hasPlayerOwner() {
    return game.users.some((user) => !user.isGM && this.testUserPermission(user));
  }
  isOfType(...types) {
    return types.includes(this.type) || (types.includes("creature") && ["character", "npc", "familiar"].includes(this.type));
  }
  isAllyOf(other) {
    return this.alliance !== null && this !== other && this.alliance === other.alliance;
  }
  getStatistic(slug) {
    return this.skills[slug] ?? this.saves[slug] ?? null;
  }
  getRollOptions() {
    const effects = this.itemTypes.effect.map((e) => `self:effect:${e.slug.replace(/^effect-/, "")}`);
    return [...this.rollOptions, ...effects];
  }
  getRollData() {
    return { actor: this };
  }
  getActiveTokens(_linked, document = false) {
    return document ? this.tokens.map((t) => t.document) : this.tokens;
  }

  // Like PF2e: the value lives in the rule element source of an item, so a change fires updateItem.
  get #resourceRules() {
    return this.items.map((item) => ({ item, rule: item.system.rules.find((r) => r.key === "SpecialResource") })).filter((r) => r.rule);
  }
  getResource(slug) {
    const rule = this.#resourceRules.find((r) => r.rule.slug === slug)?.rule;
    if (!rule) return null;
    // Our compendium stores the maximum as a formula, which gives this.
    const max = Number.isInteger(rule.max) ? rule.max : 2 + (this.level >= 3) + (this.level >= 7) + (this.level >= 15);
    return { slug, label: slug, value: Math.min(rule.value ?? max, max), max };
  }
  async updateResource(slug, value) {
    const found = this.#resourceRules.find((r) => r.rule.slug === slug);
    if (!found) return;
    await Promise.resolve();
    const rules = deepClone(found.item.system.rules);
    rules.find((r) => r.slug === slug).value = Math.min(Math.max(value, 0), this.getResource(slug).max);
    await found.item.update({ "system.rules": rules });
  }

  render() {}
  async createEmbeddedDocuments(_type, sources, options = {}) {
    if (!this.isOwner) throw new Error(`${game.user.name} lacks permission to update ${this.uuid}`);
    const items = sources
      .map((source) => new MockItem({ ...source, id: undefined, ...(!options.keepId && { _id: undefined }) }, { parent: this }))
      .filter((item) => Hooks.call("preCreateItem", item, item.toObject(), options, game.user.id));
    for (const item of items) this.items.set(item.id, item.register());
    for (const item of items) Hooks.broadcast("createItem", item, options, game.user.id);
    return items;
  }
  async updateEmbeddedDocuments(_type, updates, options = {}) {
    return Promise.all(updates.map(({ _id, ...changes }) => this.items.get(_id)?.update(changes, options)));
  }
  async deleteEmbeddedDocuments(_type, ids, options = {}) {
    if (!this.isOwner) throw new Error(`${game.user.name} lacks permission to update ${this.uuid}`);
    const items = ids.map((id) => this.items.get(id));
    if (items.includes(undefined)) throw new Error("An item to delete does not exist");
    for (const item of items) {
      this.items.delete(item.id);
      registry.delete(item.uuid);
    }
    for (const item of items) Hooks.broadcast("deleteItem", item, options, game.user.id);
    return items;
  }

  async applyDamage(args) {
    this.damageApplied.push(args);
    return this;
  }
  getCondition(slug) {
    return this.conditions.bySlug(slug)[0] ?? null;
  }
  hasCondition(...slugs) {
    return slugs.some((slug) => this.getCondition(slug));
  }
  async increaseCondition(slug, { value = null } = {}) {
    const existing = this.getCondition(slug);
    if (existing) return existing.update({ "system.value.value": value });
    const [item] = await this.createEmbeddedDocuments("Item", [{ type: "condition", slug, system: { slug, value: { value } } }]);
    return item;
  }
  async decreaseCondition(slug) {
    await this.getCondition(slug)?.delete();
  }
  async toggleCondition(slug, { active = !this.hasCondition(slug) } = {}) {
    return active ? this.increaseCondition(slug) : this.decreaseCondition(slug);
  }
}

/** The "Overdrive" feature with the Charge resource. `max` is left out so that it follows the level. */
export const chargeFeature = (value = 0, max = null) => ({
  type: "feat",
  name: "Overdrive",
  slug: "overdrive",
  system: { category: "classfeature", rules: [{ key: "SpecialResource", slug: CHARGE_SLUG, value, max, renew: false }] },
  flags: { [MODULE_ID]: { action: "overdrive" } },
});

/**
 * @param {object} [options]
 * @param {number|null} [options.charge] null = not an inventor of this module
 * @param {string|string[]} [options.owner] ids of the users who own it (GMs always do)
 * @param {object[]} [options.items] `{type, slug, name, system, flags}`; `feats` is a shortcut for a list of slugs
 */
export function makeActor({
  id, name = "Inventor", type = "character", level = 1, charge = 0, max = null, class: classSlug = "inventor", classDC = 20,
  items = [], feats = [], owner = [], rollOptions = [], crafting = {}, system = {}, flags = {}, alliance = "party", ...extra
} = {}) {
  const actor = new MockActor({ id, name, type, alliance, rollOptions, tokens: [], ownership: { default: 0 }, items: new Collection() });
  for (const user of [owner].flat()) actor.ownership[user] = 3;
  actor.flags = mergeObject({ pf2e: {} }, flags);
  const defaults = { details: { level: { value: level } }, abilities: { int: { mod: 4 } }, attributes: {}, actions: [], resources: {} };
  actor.system = mergeObject(defaults, system);
  actor.skills = { crafting: new MockStatistic(actor, "crafting", crafting) };
  actor.saves = Object.fromEntries(["fortitude", "reflex", "will"].map((slug) => [slug, new MockStatistic(actor, slug)]));
  actor.classDC = classDC === null ? null : { slug: classSlug, dc: { value: classDC } };
  const sources = [
    ...(classSlug ? [{ type: "class", slug: classSlug, name: classSlug }] : []),
    ...(charge === null ? [] : [chargeFeature(charge, max)]),
    ...feats.map((slug) => ({ type: "feat", slug })),
    ...items,
  ];
  for (const source of sources) {
    const item = new MockItem(source, { parent: actor }).register();
    actor.items.set(item.id, item);
  }
  Object.assign(actor, extra);
  game.actors.set(actor.id, actor);
  return actor.register();
}

/** A placed token: returns the placeable, with `document` and `actor`. */
export function makeToken(actor, { id = randomID(), distance = 5, ...data } = {}) {
  const document = new MockDocument({ id, name: actor.name, actor, actorId: actor.id, ...data });
  Object.defineProperty(document, "uuid", { value: `Scene.scene.Token.${id}` });
  const token = { id, name: actor.name, actor, document, distanceTo: () => distance };
  document.object = token;
  actor.tokens.push(token);
  document.register();
  return token;
}

/* Combat ---------------------------------------------------------------------------------------------------------- */

class MockCombat extends MockDocument {
  static documentName = "Combat";
  get started() {
    return this.round > 0;
  }
  get combatant() {
    return this.turns[this.turn] ?? null;
  }
  get turns() {
    return this.combatants.contents.sort((a, b) => b.initiative - a.initiative);
  }
  addCombatant(actor, initiative) {
    const token = actor.tokens[0]?.document ?? null;
    const combatant = new MockDocument({ actor, actorId: actor.id, token, initiative, parent: this, combat: this, encounter: this });
    this.combatants.set(combatant.id, combatant);
    if (this.created) Hooks.callAll("createCombatant", combatant, {}, game.user.id);
    return combatant;
  }
  /** Moves the tracker like the Next Turn button: every client gets both hooks. */
  async setTurn(round, turn) {
    const state = () => ({ round: this.round, turn: this.turn, combatantId: this.combatant?.id ?? null });
    const prior = state();
    const changed = { ...(round !== this.round && { round }), ...(turn !== this.turn && { turn }) };
    Object.assign(this, { round, turn });
    Hooks.callAll("updateCombat", this, changed, {}, game.user.id);
    Hooks.callAll("combatTurnChange", this, prior, state());
  }
  async delete() {
    game.combats.delete(this.id);
    if (game.combat === this) game.combat = null;
    Hooks.callAll("deleteCombat", this, {}, game.user.id);
  }
  async deleteCombatant(actor) {
    const combatant = this.combatants.find((c) => c.actor === actor);
    this.combatants.delete(combatant.id);
    Hooks.callAll("deleteCombatant", combatant, {}, game.user.id);
  }
}

/** Creates an active encounter. Actors act in list order. `round: 0` means it has not started. */
export function makeCombat(actors, { round = 1, turn = round ? 0 : null, id } = {}) {
  const combat = new MockCombat({ id, round, turn, active: true, combatants: new Collection() }).register();
  actors.forEach((actor, index) => combat.addCombatant(actor, 30 - index));
  combat.created = true;
  game.combats.set(combat.id, combat);
  game.combat = combat;
  return combat;
}

/* Install --------------------------------------------------------------------------------------------------------- */

class MockUser extends MockDocument {
  static documentName = "User";
  targets = new Set();
  get isActiveGM() {
    return game.users.activeGM === this;
  }
  get isSelf() {
    return game.user === this;
  }
  /**
   * Runs the handler on this user's client. Data makes the same JSON round trip as in Foundry. Give a user `queries` when
   * a test loads the code a second time for their client.
   */
  async query(name, data) {
    const user = game.user;
    const handler = (this.queries ?? CONFIG.queries)[name];
    return clients.run([...otherClients(), this], () => handler(JSON.parse(JSON.stringify(data)), { user }));
  }
}

class Modifier {
  constructor(data) {
    Object.assign(this, data);
  }
}

const DEFAULT_USERS = [
  { id: "gm", name: "GM", isGM: true, active: true },
  { id: "player", name: "Player", isGM: false, active: true },
];

/**
 * Replaces every Foundry global with a fresh mock.
 * @param {object} [options]
 * @param {object} [options.settings] values of our settings, returned without registration
 * @param {object[]} [options.users] `{id, name, isGM, active, character}`
 * @param {string} [options.userId] the user of "this client"
 */
export function installFoundry({ settings = {}, users = DEFAULT_USERS, userId = users[0].id, worldTime = 0, pwol = false } = {}) {
  registry = new Map();
  const notifications = [];
  const messages = new Collection();
  const values = new Map(Object.entries(settings).map(([key, value]) => [`${MODULE_ID}.${key}`, value]));
  const configs = new Map();
  const hooks = new MockHooks();
  const notify = (type) => (message) => notifications.push({ type, message });

  const userCollection = new Collection(users.map((data) => [data.id, new MockUser({ character: null, active: true, isGM: false, ...data })]));
  Object.defineProperty(userCollection, "activeGM", { get: () => userCollection.find((u) => u.isGM && u.active) ?? null });
  const localize = (key, data) => (data ? `${key} ${JSON.stringify(data)}` : key);

  class ChatMessage extends MockDocument {
    static documentName = "ChatMessage";
    static getSpeaker({ actor, token } = {}) {
      return { actor: actor?.id ?? null, token: token?.id ?? null, alias: actor?.name ?? "" };
    }
    static applyMode(data) {
      return data;
    }
    static async create(data, options = {}) {
      const message = new ChatMessage({ rolls: [], whisper: [], author: game.user, ...deepClone(data) });
      if (!Hooks.call("preCreateChatMessage", message, data, options, game.user.id)) return undefined;
      message.register();
      messages.set(message.id, message);
      Hooks.broadcast("createChatMessage", message, options, game.user.id);
      return message;
    }
    get actor() {
      return game.actors.get(this.speaker?.actor) ?? null;
    }
    #item;
    constructor({ item = null, ...data }) {
      super(data);
      this.#item = item;
    }
    /** The item of the message, or one given in its data. */
    get item() {
      return this.#item ?? fromUuidSync(this.flags.pf2e?.origin?.uuid ?? "");
    }
    get isAuthor() {
      return this.author === game.user;
    }
    get isReroll() {
      return !!this.flags.pf2e?.context?.isReroll;
    }
    testUserPermission(user) {
      return user.isGM || this.author === user;
    }
  }

  let user = userCollection.get(userId);
  Object.assign(globalThis, {
    Hooks: hooks,
    ChatMessage,
    canvas: { tokens: { placeables: [] } },
    ui: { notifications: { info: notify("info"), warn: notify("warn"), error: notify("error") } },
    CONST: { DOCUMENT_OWNERSHIP_LEVELS: { NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 } },
    CONFIG: { queries: {}, PF2E: {}, Dice: { rolls: [] } },
    foundry: { utils: { getProperty, setProperty, mergeObject, deepClone, randomID, isEmpty }, applications: { api: {} } },
    fromUuid: async (uuid) => registry.get(uuid) ?? null,
    fromUuidSync: (uuid) => registry.get(uuid) ?? null,
    game: {
      /** The user of the client where the code runs at this moment. */
      get user() {
        return otherClients().at(-1) ?? user;
      },
      set user(value) {
        user = value;
      },
      users: userCollection,
      actors: new Collection(),
      combats: new Collection(),
      combat: null,
      messages,
      modules: new Map([[MODULE_ID, { id: MODULE_ID, active: true }]]),
      time: { worldTime, get serverTime() { return Date.now(); } },
      i18n: { lang: "en", localize, format: localize, has: () => true },
      settings: {
        register: (scope, key, config) => configs.set(`${scope}.${key}`, config),
        registerMenu: () => {},
        get: (scope, key) => values.get(`${scope}.${key}`) ?? deepClone(configs.get(`${scope}.${key}`)?.default),
        set: async (scope, key, value) => {
          values.set(`${scope}.${key}`, value);
          configs.get(`${scope}.${key}`)?.onChange?.(value);
          return value;
        },
      },
      pf2e: {
        Modifier,
        settings: { variants: { pwol: { enabled: pwol } }, automation: { removeEffects: true } },
        system: { sluggify: (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-") },
        ConditionManager: {
          getCondition: (slug) => ({ slug, toObject: () => ({ type: "condition", name: slug, slug, system: { slug, value: { value: null } } }) }),
        },
      },
    },
  });

  return {
    notifications,
    messages,
    hookLog: hooks.log,
    /** Number of times a hook was fired. */
    fired: (name) => hooks.log.filter(([hook]) => hook === name).length,
    /** Makes the following code run on another user's client. */
    asUser: (id) => (game.user = userCollection.get(id)),
    /** Runs a function on another user's client while the test goes on with its own. */
    onClientOf: (id, run) => clients.run([userCollection.get(id)], run),
  };
}

/**
 * Replaces project files by stubs. Call it before importing the code under test, with `await import()`.
 * @param {Record<string, Record<string, Function>>} stubs e.g. `{ "scripts/ui/card.js": { postCard: async () => {} } }`.
 *   The object may be changed between tests: the current function is called.
 */
export function stubModules(stubs) {
  globalThis.moduleStubs = stubs;
  registerHooks({
    resolve(specifier, context, next) {
      const path = specifier.startsWith(".") ? new URL(specifier, context.parentURL).pathname : "";
      const file = Object.keys(stubs).find((name) => path.endsWith(`/${name}`));
      return file ? { url: `stub:${file}`, shortCircuit: true } : next(specifier, context);
    },
    load(url, context, next) {
      if (!url.startsWith("stub:")) return next(url, context);
      const file = url.slice("stub:".length);
      const source = Object.keys(stubs[file])
        .map((name) => `export const ${name} = (...args) => globalThis.moduleStubs["${file}"].${name}(...args);`)
        .join("\n");
      return { format: "module", source, shortCircuit: true };
    },
  });
}

/** Lets pending promises that nobody awaits (hook handlers) finish. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
