/**
 * Renders the module's windows with sample data.
 *   ?view=console|explore|empty|spend|fields|choice|card|sheet|workshop (several, comma separated)
 *   &theme=dark|light  &lang=en|pt-BR  &width=350  &charge=3  &level=9
 * The texts come from lang/<lang>.json: npm run build writes it from lang/parts.
 */
import { MODULE_ID, t } from "../../scripts/constants.js";
import { getEntry } from "../../scripts/core/catalog.js";
import * as rules from "../../scripts/core/rules.js";
import { installFoundry, makeActor, makeCombat, makeToken } from "../../tests/helpers/foundry.js";

const query = new URLSearchParams(location.search);
const option = (name, fallback) => query.get(name) ?? fallback;
const stage = document.getElementById("stage");
document.body.className = `theme-${option("theme", "dark")}`;

/* Foundry stand-ins ----------------------------------------------------------------------------------------------- */

const world = installFoundry({ settings: { motion: true } });

const lang = option("lang", "en");
const texts = await (await fetch(`../../lang/${lang}.json`)).json();
Object.assign(texts, {
  PF2E: { SavesReflex: "Reflex", Check: { Result: { Degree: { Check: {
    criticalFailure: "Critical failure", failure: "Failure", success: "Success", criticalSuccess: "Critical success" } } } } },
});
const localize = (key, data = {}) =>
  String(foundry.utils.getProperty(texts, key) ?? key).replace(/\{(\w+)\}/g, (match, name) => data[name] ?? match);
Object.assign(game.i18n, { lang, localize, format: localize });
Object.assign(CONFIG.PF2E, { saves: { reflex: "PF2E.SavesReflex" }, actionTraits: {}, traitsDescriptions: {} });
globalThis.canvas = { tokens: { controlled: [] } };
foundry.utils.debounce = (fn, delay) => {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
};
foundry.utils.expandObject = (flat) => foundry.utils.mergeObject({}, flat);
game.settings.settings = new Map();
const registerSetting = game.settings.register;
game.settings.register = (namespace, key, config) => {
  registerSetting(namespace, key, config);
  game.settings.settings.set(`${namespace}.${key}`, { namespace, key, ...config });
};

Handlebars.registerHelper({
  localize: (key, options) => localize(key, options.hash),
  checked: (value) => (value ? "checked" : ""),
  disabled: (value) => (value ? "disabled" : ""),
  not: (value) => !value,
  or: (...args) => args.slice(0, -1).some(Boolean),
});

class ApplicationV2 {
  constructor(options = {}) {
    this.options = { ...this.constructor.DEFAULT_OPTIONS, ...options };
    this.position = this.options.position;
  }
  async _onFirstRender() {}
  async _onRender() {}
  _onPosition() {}
  _onClose() {}
  async render(options = {}) {
    const context = await this._prepareContext(options);
    const { template } = this.constructor.PARTS.main;
    const markup = Handlebars.compile(await (await fetch(template.replace(`modules/${MODULE_ID}`, "../.."))).text())(context);
    const first = !this.element;
    if (first) this.element = frame(this.options, this.options.tag);
    if (options.window?.title) this.element.querySelector(".window-title").textContent = options.window.title;
    this.window = { header: this.element.querySelector(".window-header"), title: this.element.querySelector(".window-title") };
    const content = this.element.querySelector(".window-content");
    content.innerHTML = markup;
    stage.append(this.element);
    this.rendered = true;
    if (first) {
      this.element.addEventListener("click", (event) => {
        const target = event.target.closest("[data-action]");
        this.options.actions[target?.dataset.action]?.call(this, event, target);
      });
      await this._onFirstRender(context, options);
    }
    await this._onRender(context, options);
    return this;
  }
}

function frame({ window: { title, contentClasses = [] }, classes, position: { width, height } }, tag = "div") {
  const element = document.createElement(tag);
  element.className = `application ${classes.join(" ")}`;
  element.style.width = `${width}px`;
  if (height) element.style.height = `${height}px`;
  element.innerHTML = `<header class="window-header"><h1 class="window-title">${localize(title)}</h1>
    <button type="button" aria-label="Close"><i class="fa-solid fa-xmark"></i></button></header>
    <section class="window-content ${contentClasses.join(" ")}"></section>`;
  return element;
}

const DialogV2 = {
  wait({ content, buttons, render, ...options }) {
    return new Promise((resolve) => {
      const element = frame(options);
      const form = document.createElement("form");
      form.className = "dialog-form";
      content.className = "dialog-content";
      const footer = document.createElement("footer");
      footer.className = "form-footer";
      footer.innerHTML = buttons.map((b) => `<button type="button" data-action="${b.action}"><span>${b.label}</span></button>`).join("");
      form.append(content, footer);
      element.querySelector(".window-content").replaceWith(form);
      form.classList.add("window-content");
      form.style.padding = 0;
      const finish = (value) => (console.log("dialog", JSON.stringify(value)), element.remove(), resolve(value));
      footer.addEventListener("click", (event) => {
        const button = buttons.find((b) => b.action === event.target.closest("button")?.dataset.action);
        if (button) finish(button.callback?.() ?? button.action);
      });
      stage.append(element);
      render(null, { element, close: () => finish(null) });
    });
  },
};
Object.assign(foundry.applications.api, { ApplicationV2, HandlebarsApplicationMixin: (Parent) => Parent, DialogV2 });

/* Sample data ----------------------------------------------------------------------------------------------------- */

const level = Number(option("level", 9));
const charge = Number(option("charge", 3));
const ITEMS = [
  "fiddling-movement", "kinetic-strike", "assistive-gadgets", "explode", "megaton-strike", "megavolt", "clockwork-celerity",
  "celestial-cacophony", "searing-restoration", "overdrive-ally", "haphazard-repair",
];
const itemFor = (id) => ({ type: "action", slug: id, name: getEntry(id).name, flags: { [MODULE_ID]: { action: id } } });
const inventor = (items, data = {}) =>
  makeActor({ name: "Brakka Ironfoot", img: "portrait.svg", level, charge, items: items.map(itemFor),
    feats: ["weapon-innovation", "construct-innovation"], owner: "player", ...data });

const [{ ClankeryConsole }, dialog, card, sheet, { Workshop }, settings] = await Promise.all([
  import("../../scripts/ui/console.js"), import("../../scripts/ui/dialog.js"), import("../../scripts/ui/card.js"),
  import("../../scripts/ui/sheet.js"), import("../../scripts/ui/workshop.js"), import("../../scripts/core/settings.js"),
]);
settings.register();
card.register();
sheet.register();
Hooks.callAll("init");

/** "(6d6 + 6)[fire]" as "6d6 + 6 fire", as the action flow shows it. */
const damageText = (spent) => rules.damageFormula("explode", { level, spent, held: charge }).replace(/^\((.+)\)\[(\w+)\]$/, "$1 $2");

function openConsole(actor) {
  const width = Number(option("width", 350));
  ClankeryConsole.DEFAULT_OPTIONS.position = { width, height: Number(option("height", 680)) };
  return ClankeryConsole.open(actor);
}

const VIEWS = {
  async console() {
    const actor = inventor(ITEMS, { flags: { [MODULE_ID]: { undo: { label: "Explode" } } } });
    makeCombat([actor]);
    await actor.setFlag(MODULE_ID, "round", { key: `${game.combat.id}:1`, used: 1, crit: true });
    await openConsole(actor);
  },
  explore: () => openConsole(inventor(ITEMS, { charge: 0 })),
  empty: () => openConsole(inventor([], { charge: 0 })),
  spend() {
    const actor = inventor(["explode"]);
    const ctx = { actor, entry: getEntry("explode"), held: charge, max: rules.maxCharge(level), level };
    dialog.promptSpend(ctx, {
      options: rules.spendOptions(ctx.entry.spend, ctx),
      areas: (spent) => rules.areasFor("explode", { spent, breakthrough: level >= 7, revolutionary: level >= 15 }),
      performers: [{ id: "a", name: actor.name, img: "portrait.svg" }, { id: "b", name: "Sprocket", img: "portrait.svg" }],
      preview: (spent) => [{ label: t("Area.Damage"), value: damageText(spent) }],
      canRedundancies: level >= 7,
    });
  },
  fields() {
    const ctx = { actor: inventor([]), entry: getEntry("kinetic-strike"), held: charge, max: rules.maxCharge(level), level };
    const attacks = ["Warhammer +18 (melee, bludgeoning)", "+1 Striking Clan Dagger +18 (melee, slashing)"];
    dialog.promptSpend(ctx, {
      options: [0],
      fields: [
        { name: "attack", type: "select", label: t("Strikes.Field.attack"), options: attacks.map((label, value) => ({ value, label })), value: 1 },
        { name: "penalty", type: "select", label: t("Strikes.Field.penalty"), options: [0, 1, 2].map((value) => ({ value, label: t(`Strikes.Penalty.${value}`) })), value: 0, hint: t("Strikes.PenaltyHint") },
        { name: "free", type: "number", label: t("Mines.Free"), value: 1, min: 0, max: 4, hint: t("Mines.FreeHint", { available: 4 }) },
        { name: "overdrive", type: "checkbox", label: t("Mortar.WithOverdrive"), value: true },
      ],
      preview: () => [{ label: t("Strikes.Bonus"), value: `+${charge}` }],
    });
  },
  choice() {
    dialog.promptChoice({
      title: t("Companion.Title"),
      hint: t("Companion.Hint", { name: "Brakka Ironfoot" }),
      options: ["Sprocket", "Old Rustbucket, the Second of His Name"].map((label) => ({ value: label, label, img: "portrait.svg" })),
    });
  },
  async card() {
    const actor = inventor(["explode"]);
    const targets = ["Goblin Warrior", "Ogre Boss", "Hobgoblin Archer", "Hobgoblin sergeant with a long name", "Bugbear Thug"]
      .map((name) => makeToken(makeActor({ name, charge: null })).document.uuid);
    const message = await card.postCard({
      actor, item: actor.items.find((i) => i.slug === "explode"), entry: getEntry("explode"),
      body: `<p><a class="effect-area"><i class="fa-solid fa-dot-circle"></i>${dialog.areaLabel({ type: "emanation", distance: 10 })}</a></p>`,
      buttons: [{ action: "use-targets", label: t("Area.UseTargets"), icon: "fa-solid fa-crosshairs" }],
      saves: { statistic: "reflex", dc: 27, basic: true, entryId: "explode", targets, results: {} },
      spent: 2, held: 3,
    });
    const { results } = message.flags[MODULE_ID].saves;
    [["failure", 19], ["criticalFailure", 14], ["success", 28], ["criticalFailure", 11]].forEach(([outcome, total], i) =>
      foundry.utils.setProperty(results, targets[i], { outcome, total }));
    message.flags[MODULE_ID].done.push(`apply-damage:${targets[0]}`);
    showMessage(message);
  },
  sheet() {
    const actor = inventor(["explode"]);
    const root = document.createElement("div");
    root.innerHTML = `<div class="sidebar"><ol><li class="special-resource"><span class="label">Charge</span>
      <input type="text" data-resource="clankery-charge" value="${charge}"> / ${rules.maxCharge(level)}</li>
      <li class="special-resource"><span class="label">Other pool</span><input type="text" value="2"> / 4</li></ol></div>`;
    stage.append(root);
    Hooks.callAll("renderCharacterSheetPF2e", { actor }, [root]);
  },
  workshop: () => new Workshop({ position: { width: Number(option("width", 620)), height: Number(option("height", 720)) } }).render(),
};

function showMessage(message) {
  const element = document.createElement("li");
  element.className = "chat-message";
  element.dataset.messageId = message.id;
  element.innerHTML = `<header>${message.flavor}</header><div class="message-content">${message.content}</div>`;
  message.isContentVisible = true;
  stage.append(element);
  Hooks.callAll("renderChatMessageHTML", message, element);
}

for (const view of option("view", "console").split(",")) await VIEWS[view]();
console.log("ready", world.notifications);
