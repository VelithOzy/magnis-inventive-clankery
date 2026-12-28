/** The pressure gauge and the control shapes. Pure SVG strings, plus the needle swing. */
import { t } from "../constants.js";
import { setting } from "../core/settings.js";
import { html, raw } from "./html.js";

const START = -120;
const SWEEP = 240;

/** Degrees from the top of the dial for an amount of Charge. The scale runs from 0 to `max`. */
export function needleAngle(value, max) {
  if (!(max > 0)) return START;
  return START + (SWEEP * Math.min(Math.max(value, 0), max)) / max;
}

function point(radius, angle) {
  const radians = (angle * Math.PI) / 180;
  return `${(100 + radius * Math.sin(radians)).toFixed(2)} ${(100 - radius * Math.cos(radians)).toFixed(2)}`;
}

function arc(radius, from, to) {
  return `M${point(radius, from)}A${radius} ${radius} 0 ${to - from > 180 ? 1 : 0} 1 ${point(radius, to)}`;
}

/** Whole numbers from 1 to `max`: one tick each. */
export const scale = (max) => Array.from({ length: Math.max(0, max) }, (_, i) => i + 1);

/** "empty" without Charge, "full" at the maximum, else "charged". */
export function chargeState(value, max) {
  if (value <= 0) return "empty";
  return value >= max ? "full" : "charged";
}

/**
 * The gauge as markup.
 * @param {{value: number, max: number, variant?: "meter"|"dial"|"small"}} options
 *   "meter": the full instrument. "dial": the caller puts its own controls on the scale. "small": no numbers.
 */
export function gauge({ value, max, variant = "meter" }) {
  const full = needleAngle(max, max);
  const ticks = scale(max).map((n) => {
    const angle = needleAngle(n, max);
    return `M${point(60, angle)}L${point(74, angle)}`;
  });
  const numbers = scale(max).map((n) => {
    const [x, y] = point(87, needleAngle(n, max)).split(" ");
    return html`<text class="clankery-gauge__number" x="${x}" y="${y}">${n}</text>`;
  });
  const [stopX, stopY] = point(67, START - 9).split(" ");
  const role =
    variant === "dial"
      ? html`aria-hidden="true"`
      : html`role="meter" aria-label="${t("Gauge.Charge")}" aria-valuemin="0" aria-valuemax="${max}" aria-valuenow="${value}"`;
  return html`<div class="clankery-gauge clankery-gauge--${variant}" data-state="${chargeState(value, max)}"
      style="--angle: ${needleAngle(value, max)}deg" ${role}>
    <svg viewBox="0 0 200 200" aria-hidden="true">
      <path class="clankery-gauge__red" d="${arc(67, full - 20, full + 8)}"/>
      <path class="clankery-gauge__scale" d="${arc(74, START, full)}"/>
      <path class="clankery-gauge__ticks" d="${ticks.join("")}"/>
      <circle class="clankery-gauge__stop" r="3.5" cx="${stopX}" cy="${stopY}"/>
      ${variant === "meter" && numbers}
      ${variant !== "small" && html`<text class="clankery-gauge__value" x="100" y="162">${value}</text>`}
      <path class="clankery-gauge__needle" d="M100 32L104 96L103 126A5 5 0 0 1 97 126L96 96Z"/>
      <circle class="clankery-gauge__hub" cx="100" cy="100" r="9"/>
      <path class="clankery-gauge__slot" d="M95 100H105"/>
    </svg>
  </div>`;
}

/** Class for the root of a window: transitions are only declared under it. */
export const motionClass = () => (setting("motion") ? "clankery-motion" : "");

/** Moves the needle of a freshly rendered gauge from its previous value, through the CSS transition. */
export function swingNeedle(element, from, to, max) {
  if (from === to) return;
  element.style.setProperty("--angle", `${needleAngle(from, max)}deg`);
  element.getBoundingClientRect();
  element.style.setProperty("--angle", `${needleAngle(to, max)}deg`);
}

const SHAPES = {
  // Feeds: a lever on its bracket, thrown to the other side when used.
  feeds: `<path class="slot" d="M7 35V31A13 13 0 0 1 33 31V35Z"/>
    <g class="moving"><path class="arm" d="M20 30V9"/><circle class="knob" cx="20" cy="8" r="5.5"/></g><circle class="pivot" cx="20" cy="30" r="3.5"/>`,
  // Drains: a valve handwheel.
  drains: `<g class="moving"><circle class="wheel" cx="20" cy="20" r="14.5"/>
    <path class="spokes" d="M20 6V34M6 20H34"/></g><circle class="pivot" cx="20" cy="20" r="4.5"/>`,
  // Shares: two halves of a pipe coupling.
  shares: `<path class="pipe" d="M2 20H38"/><g class="moving"><rect class="flange" x="11" y="8" width="7" height="24" rx="1.5"/></g>
    <rect class="flange" x="22" y="8" width="7" height="24" rx="1.5"/>`,
  // Leaves the gauge alone: a push button.
  steady: `<circle class="plate" cx="20" cy="20" r="15"/><circle class="moving cap" cx="20" cy="20" r="9"/>`,
};

/** Shape of a control: it tells whether the action feeds, drains, shares or leaves Charge alone. */
export const controlShape = (kind) =>
  html`<svg class="clankery-shape clankery-shape--${kind}" viewBox="0 0 40 40" aria-hidden="true">${raw(SHAPES[kind])}</svg>`;

const GLYPHS = { 1: "1", 2: "2", 3: "3", free: "F", reaction: "R" };
const COST_LABELS = { 1: "One", 2: "Two", 3: "Three", free: "Free", reaction: "Reaction" };

/** The cost on the item itself, because a table may have edited it. Items without one use the cost of the catalog. */
function costOf(entry, item) {
  const { type, value } = item?.actionCost ?? {};
  return (type === "action" ? value : type) ?? entry.cost;
}

/** PF2e action symbol for the cost of an action, with its name for screen readers. Empty for passive entries. */
export function actionGlyph(entry, item) {
  const cost = costOf(entry, item);
  if (!GLYPHS[cost]) return raw("");
  return html`<span class="action-glyph" role="img" aria-label="${t(`Cost.${COST_LABELS[cost]}`)}">${GLYPHS[cost]}</span>`;
}

export const KINDS = Object.freeze(["feeds", "drains", "shares", "steady"]);

/** What using a catalog entry does to Charge. */
export function controlKind(entry) {
  if (entry.spend) return entry.unstable ? "drains" : "shares";
  return entry.overdrive ? "feeds" : "steady";
}
