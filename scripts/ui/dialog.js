/** Prompts: how much Charge to spend on an action, and one-click choices. */
import { t } from "../constants.js";
import { chargeCost } from "../core/rules.js";
import { gauge, motionClass, needleAngle, scale } from "./gauge.js";
import { html } from "./html.js";

/** "20-foot line" for `{type: "line", distance: 20}`. */
export const areaLabel = ({ type, distance }) => t(`Area.${type}`, { distance });

function normalize({ options = [0], areas = () => [], performers = [], fields = [], preview = () => [], canRedundancies = false }) {
  return { options, areas, performers, fields, preview, canRedundancies };
}

/** Dial with one radio button per legal amount, set on the scale of the gauge. */
function dialMarkup({ options, max }) {
  const stops = [0, ...scale(max)].filter((n) => n > 0 || options.includes(0));
  return html`<fieldset class="clankery-dial">
    <legend>${t("Spend.Amount")}</legend>
    ${gauge({ value: options[0], max, variant: "dial" })}
    ${stops.map((n) => {
      const legal = options.includes(n);
      return html`<label class="clankery-dial__stop" style="--stop: ${needleAngle(n, max)}deg" ${legal ? "" : html`data-off`}>
        <input type="radio" name="spent" value="${n}" ${n === options[0] ? html`checked` : ""} ${legal ? "" : html`disabled`}>
        <span>${n}</span>
      </label>`;
    })}
  </fieldset>`;
}

/** Row of options that look like stamped plates. `name` groups the radio buttons. */
function plates(legend, name, entries, selected) {
  return html`<fieldset class="clankery-plates">
    <legend>${legend}</legend>
    ${entries.map(({ label, img }, i) => html`<label class="clankery-plate">
      <input type="radio" name="${name}" value="${i}" ${i === selected ? html`checked` : ""}>
      ${img && html`<img src="${img}" alt="">`}<span>${label}</span>
    </label>`)}
  </fieldset>`;
}

function fieldMarkup({ name, type, label, hint, options = [], value, min, max }) {
  const id = `clankery-field-${name}`;
  const input = {
    checkbox: () => html`<input type="checkbox" id="${id}" name="field.${name}" ${value ? html`checked` : ""}>`,
    number: () => html`<input type="number" id="${id}" name="field.${name}" value="${value}" step="1"
      ${min === undefined ? "" : html`min="${min}"`} ${max === undefined ? "" : html`max="${max}"`}>`,
    select: () => html`<select id="${id}" name="field.${name}">${options.map((option) =>
      html`<option value="${String(option.value)}" ${option.value === value ? html`selected` : ""}>${option.label}</option>`)}</select>`,
  }[type]();
  return html`<div class="clankery-field clankery-field--${type}">
    <label for="${id}">${label}</label>${input}${hint && html`<p class="clankery-hint">${hint}</p>`}
  </div>`;
}

/** Content of the spend dialog. The parts that follow the chosen amount are filled by `refresh`. */
export function spendMarkup(ctx, config) {
  const { options, performers, fields, canRedundancies } = normalize(config);
  return html`<div class="clankery-spend">
    <div class="clankery-spend__top">
      ${options.length > 1 && dialMarkup({ options, max: ctx.max })}
      <dl class="clankery-preview" aria-live="polite"></dl>
    </div>
    <div data-part="areas"></div>
    ${performers.length > 1 && plates(t("Spend.Performer"), "performer", performers.map(({ name, img }) => ({ label: name, img })), 0)}
    ${fields.map(fieldMarkup)}
    ${canRedundancies && html`<label class="clankery-check" data-part="redundancies">
      <input type="checkbox" name="redundancies"><span>${t("Spend.Redundancies")}</span>
    </label>`}
  </div>`;
}

const clamp = (value, min = -Infinity, max = Infinity) => Math.min(Math.max(value, min), max);

function fieldValue({ name, type, options, value, min, max }, data) {
  const key = `field.${name}`;
  if (type === "checkbox") return data.has(key);
  if (type === "number") return data.get(key) === "" ? value : clamp(Number(data.get(key)), min, max);
  return options.find((option) => String(option.value) === data.get(key))?.value ?? null;
}

/** What the player has chosen so far. `data` is the FormData of the dialog. */
export function readSpend(data, config) {
  const { options, areas, fields } = normalize(config);
  const spent = Number(data.get("spent") ?? options[0]);
  return {
    spent,
    redundancies: spent > 1 && data.has("redundancies"),
    areaIndex: clamp(Number(data.get("area") ?? 0), 0, Math.max(0, areas(spent).length - 1)),
    performerIndex: Number(data.get("performer") ?? 0),
    fields: Object.fromEntries(fields.map((field) => [field.name, fieldValue(field, data)])),
  };
}

/** Preview lines: those of the action, a lone area, and the Charge that remains. */
export function previewLines(ctx, config, state) {
  const { options, areas, preview } = normalize(config);
  const list = areas(state.spent);
  const lines = [...(preview(state.spent, state) ?? [])];
  if (list.length === 1) lines.push({ label: t("Spend.Area"), value: areaLabel(list[0]) });
  if (options.at(-1) > 0) {
    const left = ctx.held - chargeCost(state.spent, state);
    lines.push({ label: t("Spend.Left"), value: t("Spend.LeftOf", { left, max: ctx.max }) });
  }
  return lines;
}

const confirmLabel = (spent) => (spent > 0 ? t("Spend.Confirm", { amount: spent }) : t("Spend.Use"));

/** Opens a DialogV2 around our markup. Enter confirms from any field and Escape cancels. */
function openDialog({ markup, title, classes = [], width = 420, buttons, onRender }) {
  const content = document.createElement("div");
  content.innerHTML = markup;
  return foundry.applications.api.DialogV2.wait({
    classes: ["clankery", "clankery-dialog", motionClass(), ...classes].filter(Boolean),
    window: { title },
    position: { width },
    content,
    buttons,
    rejectClose: false,
    render: (_event, dialog) => {
      const root = dialog.element;
      root.addEventListener("keydown", (event) => {
        const confirm = event.key === "Enter" && !event.target.closest("button") && root.querySelector("button[data-action=confirm]");
        if (event.key !== "Escape" && !confirm) return;
        event.preventDefault();
        event.stopPropagation();
        if (confirm) confirm.click();
        else dialog.close();
      });
      onRender(root, dialog);
    },
  });
}

/**
 * Asks how to use an action. Contract: docs/ARCHITECTURE.md, ui/dialog.js.
 * Nothing is asked when the action spends no Charge and leaves no choice open.
 * @returns {Promise<null | {spent: number, redundancies: boolean, areaIndex: number, performerIndex: number, fields: object}>}
 */
export async function promptSpend(ctx, config) {
  const { options, areas, performers, fields, canRedundancies } = normalize(config);
  let state = readSpend(new FormData(), config);
  for (const { name, value } of fields) state.fields[name] = value;
  const nothingToAsk = options.length === 1 && options[0] === 0 && areas(0).length < 2 && performers.length < 2 && !fields.length;
  if (nothingToAsk) return state;

  const refresh = (root, amountChanged) => {
    if (amountChanged) {
      const list = areas(state.spent);
      root.querySelector("[data-part=areas]").innerHTML =
        list.length > 1 ? plates(t("Spend.Area"), "area", list.map((area) => ({ label: areaLabel(area) })), state.areaIndex) : "";
      const dial = root.querySelector(".clankery-gauge");
      if (dial) {
        dial.style.setProperty("--angle", `${needleAngle(state.spent, ctx.max)}deg`);
        dial.querySelector(".clankery-gauge__value").textContent = state.spent;
      }
      if (canRedundancies) root.querySelector("[data-part=redundancies]").hidden = state.spent < 2;
      const confirm = root.querySelector("button[data-action=confirm]");
      (confirm.querySelector("span") ?? confirm).textContent = confirmLabel(state.spent);
    }
    root.querySelector(".clankery-preview").innerHTML =
      html`${previewLines(ctx, config, state).map(({ label, value }) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`)}`;
  };

  const choice = await openDialog({
    markup: spendMarkup(ctx, config),
    title: ctx.item?.name ?? ctx.entry.name,
    buttons: [
      { action: "confirm", label: confirmLabel(state.spent), default: true, callback: () => state },
      { action: "cancel", label: t("Spend.Cancel"), callback: () => false },
    ],
    onRender: (root) => {
      const form = root.querySelector("form");
      const update = () => {
        const previous = state.spent;
        state = readSpend(new FormData(form), config);
        refresh(root, state.spent !== previous);
      };
      form.addEventListener("input", update);
      refresh(root, true);
      requestAnimationFrame(() => root.querySelector(".dialog-content :is(input:checked, input, select)")?.focus());
    },
  });
  // Cancel gives false: DialogV2 turns a null from a callback into the name of the button.
  return choice || null;
}

/**
 * Asks for one of several options; a click on one settles it.
 * @param {{title: string, hint?: string, options: {value: *, label: string, img?: string, hint?: string}[]}} data
 * @returns {Promise<*>} the chosen value, or null
 */
export async function promptChoice({ title, hint, options }) {
  let chosen = null;
  await openDialog({
    title,
    width: 360,
    markup: html`<div class="clankery-choices">
      ${hint && html`<p class="clankery-hint">${hint}</p>`}
      ${options.map((option, i) => html`<button type="button" class="clankery-choice" data-index="${i}">
        ${option.img && html`<img src="${option.img}" alt="">`}
        <span><strong>${option.label}</strong>${option.hint && html`<small>${option.hint}</small>`}</span>
      </button>`)}
    </div>`,
    buttons: [{ action: "cancel", label: t("Spend.Cancel") }],
    onRender: (root, dialog) => {
      const choices = [...root.querySelectorAll(".clankery-choice")];
      for (const button of choices) {
        button.addEventListener("click", () => {
          chosen = options[button.dataset.index].value;
          dialog.close();
        });
      }
      requestAnimationFrame(() => choices[0]?.focus());
    },
  });
  return chosen;
}
