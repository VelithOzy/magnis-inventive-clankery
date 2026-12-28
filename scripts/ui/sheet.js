/** Character sheet and item cards: small gauge, Use buttons, and the way to the console and to retooling. */
import { CHARGE_SLUG, MODES, MODULE_ID, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { automationMode, setting } from "../core/settings.js";
import { getCharge, isInventor } from "../core/state.js";
import { canRetool, retool } from "../flow/retool.js";
import { useAction } from "../flow/use.js";
import { ClankeryConsole } from "./console.js";
import { actionGlyph, gauge } from "./gauge.js";
import { html } from "./html.js";

/** Catalog entry of one of our items, or null. */
const entryOf = (item) => getEntry(item?.flags?.[MODULE_ID]?.action);

function useButton(item, classes) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = classes;
  button.innerHTML = html`<span>${t("Sheet.Use")}</span> ${actionGlyph(entryOf(item).cost)}`;
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    // The second click of a double click must not use the action again.
    if (event.detail <= 1) useAction(item.actor, entryOf(item).id, { event, item });
  });
  return button;
}

/** Puts a small gauge and a console button on the Charge row. The system's own field stays, with its listeners. */
function dressChargeRow(root, actor) {
  const row = root.querySelector(`input[data-resource="${CHARGE_SLUG}"]`)?.closest("li");
  if (!row || row.querySelector(".clankery-gauge")) return;
  row.classList.add("clankery", "clankery-resource");
  row.insertAdjacentHTML("afterbegin", gauge({ ...getCharge(actor), variant: "small" }));
  row.insertAdjacentHTML("beforeend", html`<button type="button" class="clankery-resource__open" aria-label="${t("Console.Open")}" data-tooltip>
    <i class="fa-solid fa-gauge-high" inert></i></button>`);
  row.querySelector(".clankery-resource__open").addEventListener("click", () => ClankeryConsole.open(actor));
}

/** Gives our actions a Use button that runs the module instead of only posting the item. */
function addUseButtons(root, actor) {
  for (const row of root.querySelectorAll(".tab.actions li.action[data-item-id]")) {
    const item = actor.items.get(row.dataset.itemId);
    const group = row.querySelector(".button-group");
    if (!group || !entryOf(item)?.handler) continue;
    group.querySelector(".use-action")?.remove();
    group.append(useButton(item, "use-action"));
  }
}

function onRenderSheet(sheet, $html) {
  const root = $html[0] ?? $html;
  const actor = sheet.actor;
  if (setting("sheetGauge") && isInventor(actor)) dressChargeRow(root, actor);
  if (actor.isOwner) addUseButtons(root, actor);
}

function onHeaderButtons(sheet, buttons) {
  const actor = sheet.actor;
  if (!actor.isOwner) return;
  if (isInventor(actor)) {
    buttons.unshift({
      class: "clankery-open", icon: "fa-solid fa-gauge-high", label: t("Sheet.Console"), onclick: () => ClankeryConsole.open(actor),
    });
  } else if (canRetool(actor)) {
    buttons.unshift({
      class: "clankery-retool", icon: "fa-solid fa-screwdriver-wrench", label: t("Sheet.Retool"), onclick: () => retool(actor, { notify: true }),
    });
  }
}

/** Adds a Use button to the system's item card when the item is ours. */
function onRenderMessage(message, root) {
  if (message.flags[MODULE_ID]?.card || message.rolls.length) return;
  const item = message.item;
  const entry = entryOf(item);
  if (!entry?.handler || !item.actor?.isOwner || automationMode(entry.id) === MODES.off) return;
  const buttons = document.createElement("div");
  buttons.className = "message-buttons clankery";
  buttons.append(useButton(item, "clankery-use"));
  root.querySelector(".message-content")?.append(buttons);
}

export function register() {
  Hooks.on("renderCharacterSheetPF2e", onRenderSheet);
  Hooks.on("getCreatureSheetPF2eHeaderButtons", onHeaderButtons);
  Hooks.on("renderChatMessageHTML", onRenderMessage);
}
