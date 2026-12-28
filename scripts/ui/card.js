/**
 * Chat cards. The static part (title, stats, text) is stored in the message, so it stays readable without the module.
 * Buttons and save rows are drawn from the message flags on every client, according to what each user may do.
 */
import { MODULE_ID, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { actionGlyph, controlKind, controlShape } from "./gauge.js";
import { html, raw } from "./html.js";

const cardActions = new Map();

/** Registers what a card button does: `handler({message, data, actor, event, button})`. The handler checks permission. */
export function registerCardAction(name, handler) {
  cardActions.set(name, handler);
}

function flavorMarkup({ title, subtitle, entry, item }) {
  const { actionTraits = {}, featTraits = {}, traitsDescriptions = {} } = CONFIG.PF2E;
  const traits = item?.system.traits?.value ?? entry?.traits ?? [];
  return html`<h4 class="action"><strong>${title}</strong> ${entry && actionGlyph(entry, item)}
    ${subtitle && html`<span class="subtitle">${subtitle}</span>`}</h4>
    ${traits.length > 0 && html`<div class="tags paizo-style" data-tooltip-class="pf2e">${traits.map((slug) =>
      html`<span class="tag" data-slug="${slug}" data-tooltip="${traitsDescriptions[slug] ?? ""}">${game.i18n.localize(actionTraits[slug] ?? featTraits[slug] ?? slug)}</span>`)}</div>`}`;
}

function contentMarkup({ entry, spent, held, stats, body }) {
  return html`<div class="clankery clankery-card" ${entry && html`data-kind="${controlKind(entry)}"`}>
    ${spent > 0 && html`<p class="clankery-card__charge">${t("Card.Spent", { spent, held })}</p>`}
    ${stats.length > 0 && html`<dl class="clankery-card__stats">${stats.map(({ label, value }) =>
      html`<div><dt>${label}</dt><dd>${value}</dd></div>`)}</dl>`}
    ${body && html`<div class="clankery-card__body">${raw(body)}</div>`}
  </div>`;
}

/**
 * Posts a card. Contract: docs/ARCHITECTURE.md, ui/card.js.
 * @returns {Promise<ChatMessage>}
 */
export async function postCard({
  actor, token = null, item = null, entry = null, title = item?.name ?? entry?.name, subtitle = "", body = "", stats = [],
  buttons = [], saves = null, spent = 0, held = 0,
}) {
  const flags = {
    [MODULE_ID]: { card: true, actorUuid: actor.uuid, entryId: entry?.id ?? null, spent, held, buttons, saves, done: [] },
  };
  if (item) {
    const origin = item.getOriginData();
    flags.pf2e = { origin: { ...origin, rollOptions: [...origin.rollOptions, "origin:action:slug:use-action"] } };
  }
  return ChatMessage.create(ChatMessage.applyMode({
    speaker: ChatMessage.getSpeaker({ actor, token }),
    flavor: String(flavorMarkup({ title, subtitle, entry, item })),
    content: String(contentMarkup({ entry, spent, held, stats, body })),
    flags,
  }));
}

/* Live part ------------------------------------------------------------------------------------------------------- */

const mayUse = (audience, isOwner) => audience === "all" || game.user.isGM || (audience !== "gm" && isOwner);

function buttonMarkup({ action, label, icon }, index, done) {
  const used = done.includes(action);
  return html`<button type="button" class="clankery-button" data-clankery-action="${action}" data-index="${index}" ${used ? html`disabled` : ""}>
    ${icon && html`<i class="${used ? "fa-solid fa-check" : icon}" inert></i>`}<span>${label}</span>
  </button>`;
}

function saveRow(uuid, result, done) {
  const token = fromUuidSync(uuid);
  const mine = !!token?.actor?.isOwner;
  const name = !token ? t("Card.TargetGone") : mine || token.playersCanSeeName ? token.name : t("Card.UnknownTarget");
  const applied = done.includes(`apply-damage:${uuid}`);
  const button = (action, label) =>
    mine && html`<button type="button" class="clankery-button" data-clankery-action="${action}" data-target="${uuid}">${label}</button>`;
  const outcome = result && html`<span class="clankery-outcome" data-outcome="${result.outcome}">
    ${mine && html`<b>${result.total}</b>`} ${t(`PF2E.Check.Result.Degree.Check.${result.outcome}`)}</span>`;
  return html`<li class="clankery-saves__row">
    <span class="clankery-saves__name">${name}</span>
    ${outcome || button("roll-save", t("Card.RollSave"))}
    ${result && (applied ? html`<span class="clankery-applied"><i class="fa-solid fa-check" inert></i> ${t("Card.Applied")}</span>` : button("apply-damage", t("Card.Apply")))}
  </li>`;
}

function savesMarkup({ statistic, dc, basic, targets = [], results = {} }, done) {
  // Foundry splits the dots of a uuid used as a key, so the results are nested objects.
  const resultOf = (uuid) => foundry.utils.getProperty(results, uuid);
  const open = targets.filter((uuid) => !resultOf(uuid) && fromUuidSync(uuid)?.actor?.isOwner);
  const name = game.i18n.localize(CONFIG.PF2E.saves[statistic]);
  return html`<section class="clankery-saves">
    <header>
      <strong>${t(basic ? "Card.BasicSaveDC" : "Card.SaveDC", { save: name, dc })}</strong>
      ${open.length > 1 && html`<button type="button" class="clankery-button" data-clankery-action="roll-all-saves">${t("Card.RollAll")}</button>`}
    </header>
    ${targets.length > 0 && html`<ul>${targets.map((uuid) => saveRow(uuid, resultOf(uuid), done))}</ul>`}
  </section>`;
}

/** Buttons and save rows of a card for the current user. */
export function liveMarkup(flags) {
  const { buttons = [], saves, done = [], actorUuid } = flags;
  const isOwner = !!fromUuidSync(actorUuid)?.isOwner;
  const rows = buttons
    .map((button, index) => ({ button, index }))
    .filter(({ button }) => mayUse(button.audience ?? "owner", isOwner))
    .map(({ button, index }) => buttonMarkup(button, index, done));
  return html`${saves && savesMarkup(saves, done)}
    ${rows.length > 0 && html`<div class="clankery-card__buttons">${rows}</div>`}`;
}

async function onCardClick(event, message) {
  const button = event.target.closest("[data-clankery-action]");
  const handler = cardActions.get(button?.dataset.clankeryAction);
  if (!handler || button.disabled) return;
  const { clankeryAction, index, ...data } = button.dataset;
  const flags = message.flags[MODULE_ID];
  button.disabled = true;
  try {
    await handler({ message, data: { ...data, ...flags.buttons[index]?.data }, actor: fromUuidSync(flags.actorUuid), event, button });
  } finally {
    button.disabled = false;
  }
}

function renderCard(message, root) {
  const flags = message.flags[MODULE_ID];
  const card = flags?.card && root.querySelector(".clankery-card");
  if (!card) return;
  let live = card.querySelector(".clankery-card__live");
  if (!live) {
    const entry = getEntry(flags.entryId);
    if (entry) card.querySelector(".clankery-card__charge")?.insertAdjacentHTML("afterbegin", controlShape(controlKind(entry)));
    live = document.createElement("div");
    live.className = "clankery-card__live";
    card.append(live);
    card.addEventListener("click", (event) => onCardClick(event, message));
  }
  live.innerHTML = liveMarkup(flags);
}

export function register() {
  Hooks.on("renderChatMessageHTML", renderCard);
}
