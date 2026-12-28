/** The Charge console: gauge, damage bonus and every Charge action of one inventor. */
import { HOOKS, MODES, MODULE_ID, t } from "../constants.js";
import { overdriveResult, spendOptions, strikeBonus, unstableBonus } from "../core/rules.js";
import { automationMode, setting } from "../core/settings.js";
import { activeCombatant, getCharge, getRound, isInventor, modifyCharge, playerOf, undo } from "../core/state.js";
import { chooseCompanion } from "../flow/companion.js";
import { freeMines } from "../flow/mines.js";
import { checkRequirements, companionCandidates, getCompanion, getItem, isUnstable, ownedEntries } from "../flow/requirements.js";
import { canRetool, retool } from "../flow/retool.js";
import { useAction } from "../flow/use.js";
import { actionGlyph, controlKind, controlShape, gauge, KINDS, motionClass, swingNeedle } from "./gauge.js";

const { ApplicationV2, HandlebarsApplicationMixin } = globalThis.foundry?.applications?.api ?? {};
const Base = ApplicationV2 ? HandlebarsApplicationMixin(ApplicationV2) : class {};

const signed = (amount) => (amount < 0 ? `\u2212${-amount}` : `+${amount}`);

/** "+1", "−2" or "−1 to −3": how far the needle can move. Empty when it does not move. `room` is the most it can rise. */
function chargeRange(entry, kind, options, room) {
  if (kind === "feeds") {
    const best = Math.min(overdriveResult("criticalSuccess", { focused: entry.id === "charge" }).gain, room);
    if (best < 1) return "";
    return best > 1 ? t("Console.UpTo", { amount: signed(best) }) : signed(best);
  }
  const amounts = options.filter(Boolean);
  if (!amounts.length) return "";
  const [low, high] = [signed(-amounts[0]), signed(-amounts.at(-1))];
  return low === high ? low : t("Console.Range", { low, high });
}

/**
 * The usable actions of an actor, grouped by what they do to Charge.
 * @param {Actor} actor
 * @param {{held: number, max: number, checksLeft: number, virtual: boolean}} state With `virtual`, `held` is assumed
 *   and only unstable actions are listed, because nothing else works from an assumed Charge.
 */
export function actionGroups(actor, { held, max, checksLeft, virtual }) {
  const room = activeCombatant(actor) && checksLeft > 0 ? max - held : 0;
  const actions = ownedEntries(actor)
    .filter((entry) => entry.handler && (!virtual || isUnstable(entry)))
    .map((entry) => {
      const item = getItem(actor, entry);
      const kind = controlKind(entry);
      const mines = entry.spend?.kind === "mines" && !virtual ? freeMines(actor) : 0;
      const options = spendOptions(entry.spend, { held, max, freeMines: mines });
      const missing = checkRequirements(actor, entry, { virtual: virtual ? { held } : null });
      const reason = missing ?? (options.length ? null : t("Console.NoCharge"));
      const blocked = !!reason && automationMode(entry.id) !== MODES.off;
      const spent = kind === "feeds" && checksLeft <= 0;
      return {
        id: entry.id,
        itemId: item.id,
        name: item.name,
        kind,
        shape: controlShape(kind),
        glyph: actionGlyph(entry, item),
        range: chargeRange(entry, kind, options, room),
        blocked,
        spent,
        note: blocked ? reason : spent ? t("Console.WithoutCheck") : "",
      };
    });
  return KINDS.map((kind) => ({ kind, label: t(`Kind.${kind}`), actions: actions.filter((a) => a.kind === kind) }))
    .filter((group) => group.actions.length);
}

/**
 * The bonus that an unstable action gets. With `strictOrder` it is counted after paying at least 1 Charge, so this is the
 * best case.
 */
function unstableActionBonus(rule, held) {
  if (!setting("strictOrder")) return signed(rule(held));
  const best = rule(held - 1);
  return best ? t("Console.UpTo", { amount: signed(best) }) : signed(best);
}

/** Name of the companion for the button that changes it, or null when there is only one to choose. */
function companionLabel(actor) {
  if (companionCandidates(actor).length < 2) return null;
  return t("Console.Companion", { name: getCompanion(actor)?.name ?? t("Console.NoCompanion") });
}

/**
 * Everything the console template needs.
 * @param {Actor} actor
 * @param {number|null} assumed Charge to act as if holding, outside combat only
 */
export function consoleContext(actor, assumed = null) {
  const { value, max } = getCharge(actor);
  const inCombat = !!activeCombatant(actor);
  const round = getRound(actor);
  const virtual = !inCombat && assumed !== null;
  const held = virtual ? Math.min(assumed, max) : value;
  const undoLabel = actor.flags?.[MODULE_ID]?.undo?.label;
  return {
    held,
    max,
    virtual,
    inCombat,
    gauge: gauge({ value: held, max }),
    atMin: virtual || value <= 0,
    atMax: virtual || value >= max,
    // Assumed Charge counts only for the Strikes of unstable actions.
    strikeBonus: virtual ? unstableActionBonus(setting("unstableStrikes") ? unstableBonus : strikeBonus, held) : signed(strikeBonus(held)),
    strikesHint: t(virtual ? "Console.StrikesHintAssumed" : "Console.StrikesHint"),
    unstableBonus: unstableActionBonus(unstableBonus, held),
    unstableHint: t(setting("strictOrder") ? "Console.UnstableHintStrict" : "Console.UnstableHint"),
    lamps: inCombat && Number.isFinite(round.limit) ? Array.from({ length: round.limit }, (_, i) => ({ lit: i < round.used })) : [],
    checks: !inCombat
      ? t("Console.OutOfCombat")
      : Number.isFinite(round.limit)
        ? t("Console.Checks", { used: round.used, limit: round.limit })
        : t("Console.ChecksUnlimited", { used: round.used }),
    assumable: Array.from({ length: max }, (_, i) => ({ value: i + 1, selected: i + 1 === (assumed ?? Math.min(2, max)) })),
    groups: actionGroups(actor, { held, max, checksLeft: round.remaining, virtual }),
    canRetool: canRetool(actor),
    companion: companionLabel(actor),
    undo: undoLabel ? t("Console.UndoAction", { name: undoLabel }) : null,
  };
}

export class ClankeryConsole extends Base {
  static #instance = null;
  /** Combat in which the player closed the console by hand: it stays closed there. */
  static #dismissedIn = null;

  static DEFAULT_OPTIONS = {
    id: "clankery-console",
    classes: ["clankery", "clankery-console"],
    window: { title: "CLANKERY.Console.Title", icon: "fa-solid fa-gauge-high", resizable: true },
    position: { width: 350, height: 680 },
    actions: {
      use: ClankeryConsole.#onUse,
      adjust: ClankeryConsole.#onAdjust,
      details: ClankeryConsole.#onDetails,
      undo: ClankeryConsole.#onUndo,
      retool: ClankeryConsole.#onRetool,
      companion: ClankeryConsole.#onCompanion,
    },
  };

  static PARTS = {
    main: { template: `modules/${MODULE_ID}/templates/console.hbs`, scrollable: ["", ".clankery-bench"] },
  };

  /** Opens the console for an inventor: the given one, else the best guess for this user. */
  static async open(actor = defaultActor()) {
    if (!actor || !isInventor(actor)) return void ui.notifications.warn(t("Console.NoInventor"));
    this.#dismissedIn = null;
    this.#instance ??= new this({ position: { ...this.DEFAULT_OPTIONS.position, ...setting("consolePosition") } });
    const app = this.#instance;
    if (app.actor !== actor) Object.assign(app, { actor, assumed: null, shown: null });
    if (app.minimized) await app.maximize();
    await app.render({ force: true, window: { title: actor.name } });
    return app;
  }

  static async close() {
    await this.#instance?.close();
  }

  /** Closes the console if it shows this inventor, else opens it for them. */
  static toggle(actor = defaultActor()) {
    const app = this.#instance;
    return app?.rendered && (!actor || app.actor === actor) ? this.close() : this.open(actor);
  }

  /** Opens for an inventor played by this user when combat starts and on their turn. */
  static onTurnChange(combat, prior, current) {
    if (!setting("consoleOpen") || !combat.started || this.#dismissedIn === combat.id) return;
    const mine = combat.combatants.filter((c) => c.actor && isInventor(c.actor) && playerOf(c.actor)?.id === game.user.id);
    const next = mine.find((c) => c.id === current?.combatantId) ?? (prior?.round ? null : mine[0]);
    if (next && !(this.#instance?.rendered && this.#instance.actor === next.actor)) this.open(next.actor);
  }

  actor = null;
  /** Charge to act as if holding (exploration), or null. */
  assumed = null;
  /** Charge and maximum last drawn, so that the needle can swing from there. */
  shown = null;
  #hooks = [];
  #refresh = foundry.utils.debounce(() => this.rendered && (isInventor(this.actor) ? this.render() : this.close()), 60);
  #savePosition = foundry.utils.debounce(() => {
    const { left, top, width, height } = this.position;
    game.settings.set(MODULE_ID, "consolePosition", { left, top, width, height });
  }, 400);

  async _prepareContext() {
    if (activeCombatant(this.actor)) this.assumed = null;
    return consoleContext(this.actor, this.assumed);
  }

  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    const watch = (name, action) => this.#hooks.push([name, Hooks.on(name, action)]);
    // Actor updates bring the round counter and the undo step; combat updates bring the turn.
    for (const name of [HOOKS.chargeChanged, "createItem", "updateItem", "deleteItem", "updateActor", "createCombatant", "deleteCombatant"]) {
      watch(name, (doc) => (doc === this.actor || doc.actor === this.actor) && this.#refresh());
    }
    for (const name of ["updateCombat", "deleteCombat"]) watch(name, this.#refresh);
    watch("targetToken", (user) => user === game.user && this.#refresh());
    watch("deleteActor", (doc) => doc === this.actor && this.close());
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    this.element.classList.toggle("clankery-motion", !!motionClass());
    this.#dressHeader();
    if (this.shown && this.shown.max === context.max) {
      swingNeedle(this.element.querySelector(".clankery-gauge"), this.shown.held, context.held, context.max);
    }
    this.shown = { held: context.held, max: context.max };
    for (const input of this.element.querySelectorAll(".clankery-assume [name]")) {
      input.addEventListener("change", () => this.#assume());
    }
  }

  _onPosition(position) {
    super._onPosition(position);
    if (this.rendered && !this.minimized) this.#savePosition();
  }

  _onClose(options) {
    super._onClose(options);
    for (const [name, id] of this.#hooks) Hooks.off(name, id);
    this.#hooks = [];
    this.shown = null;
    // Escape closes every window, so only a direct close counts as "not in this fight".
    if (!options.closeKey) ClankeryConsole.#dismissedIn = game.combat?.id ?? null;
  }

  #dressHeader() {
    const { header, title } = this.window;
    let portrait = header.querySelector(".clankery-portrait");
    if (!portrait) {
      portrait = Object.assign(header.ownerDocument.createElement("img"), { className: "clankery-portrait", alt: "" });
      title.before(portrait);
    }
    portrait.src = this.actor.img;
  }

  #assume() {
    const on = this.element.querySelector("[name=assume]").checked;
    this.assumed = on ? Number(this.element.querySelector("[name=assumed]").value) : null;
    this.render();
  }

  static async #onUse(event, target) {
    // The second click of a double click must not use the action again. A blocked action still goes through:
    // useAction checks again and tells what is missing.
    if (event.detail > 1) return;
    await useAction(this.actor, target.dataset.entry, { event, virtual: this.assumed === null ? null : { held: this.assumed } });
  }

  static async #onAdjust(event, target) {
    await modifyCharge(this.actor, Number(target.dataset.amount), { force: true });
  }

  static #onDetails(event, target) {
    this.actor.items.get(target.dataset.item)?.sheet.render(true);
  }

  static async #onUndo() {
    await undo(this.actor);
  }

  static async #onRetool() {
    await retool(this.actor, { notify: true });
  }

  static async #onCompanion() {
    await chooseCompanion(this.actor);
  }
}

/** The inventor this user most likely means: selected token, whose turn it is, own character, any owned one. */
function defaultActor() {
  const candidates = [canvas?.tokens?.controlled[0]?.actor, game.combat?.combatant?.actor, game.user.character, ...game.actors];
  return candidates.find((actor) => actor?.isOwner && isInventor(actor)) ?? null;
}

export function register() {
  Hooks.once("init", () => {
    game.keybindings.register(MODULE_ID, "toggleConsole", {
      name: "CLANKERY.Console.Toggle",
      hint: "CLANKERY.Console.ToggleHint",
      editable: [{ key: "KeyO", modifiers: ["Control", "Shift"] }],
      onDown: () => {
        ClankeryConsole.toggle();
        return true;
      },
    });
  });
  Hooks.on("getSceneControlButtons", (controls) => {
    if (!controls.tokens) return;
    controls.tokens.tools.clankeryConsole = {
      name: "clankeryConsole",
      title: "CLANKERY.Console.Toggle",
      icon: "fa-solid fa-gauge-high",
      order: Object.keys(controls.tokens.tools).length,
      button: true,
      visible: !!defaultActor(),
      onChange: () => ClankeryConsole.toggle(),
    };
  });
  Hooks.on("combatTurnChange", (combat, prior, current) => ClankeryConsole.onTurnChange(combat, prior, current));
}
