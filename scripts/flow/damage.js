/** What the handlers share: the data of a card, damage that is not part of a Strike, and areas with a basic save. */
import { MODES, MODULE_ID, t } from "../constants.js";
import { entryUuid } from "../core/ids.js";
import { chargeCost, unstableBonus } from "../core/rules.js";
import { setting } from "../core/settings.js";
import { buildTargetHelperFlags, targetHelperActive } from "../integrations/toolbelt.js";
import { postCard } from "../ui/card.js";
import { html, raw } from "../ui/html.js";
import { getItem, isUnstable } from "./requirements.js";
import { currentTargets, saveOptions, traitOptions } from "./saves.js";

/** The part of the context that every card shows. */
export const cardOf = ({ actor, token, item, entry, spent, held }) => ({ actor, token, item, entry, spent, held });

/** The item to show on a card: the actor's own, else the one in the compendium. */
export const itemFor = async (actor, entry) => getItem(actor, entry) ?? fromUuid(entryUuid(entry));

/* Bonus of held Charge -------------------------------------------------------------------------------------------- */

/** The Charge that will count for the bonus with these choices of the dialog. use.js freezes the real number later. */
export function expectedHeld({ entry, held }, spent, state) {
  if (entry.unstable && !isUnstable(entry)) return 0;
  return setting("strictOrder") ? held - chargeCost(spent, state) : held;
}

/** The unstable bonus of the rolls that get it only by a table ruling: healing, persistent damage and later damage. */
export const ruledBonus = (held) => (setting("unstableBonusAll") ? unstableBonus(held) : 0);

/** "(6d6 + 10)[fire]" as "6d6 + 10 fire". */
export const readable = (formula) =>
  formula
    .split(/,(?=[(\d])/)
    .map((part) => part.replace(/^\((.+)\)(?=\[)/, "$1").replace(/\[(.+)\]$/, " $1"))
    .join(" + ");

/* Inline links ---------------------------------------------------------------------------------------------------- */

/** Inline link with the traits of the item, which the system cannot find when the item is not on the actor. */
export function link(type, content, item, options = []) {
  const parts = [content, `traits:${item.system.traits.value.join(",")}`];
  if (options.length) parts.push(`options:${options.join(",")}`);
  return `@${type}[${parts.join("|")}]`;
}
export const saveLink = ({ statistic, basic }, dc, item) =>
  link("Check", `${statistic}|dc:${dc}${basic ? "|basic" : ""}`, item, basic ? ["area-effect"] : []);

/* Damage rolls ---------------------------------------------------------------------------------------------------- */

/**
 * Rolls a formula with the damage class of the system, so that the message gets its buttons.
 * @param {string} formula
 * @param {object} data
 * @param {object} data.speaker
 * @param {string} data.title
 * @param {string} [data.note] trusted HTML under the title
 * @param {object} data.flags `pf2e.context` tells the buttons which options, resistances and weaknesses count
 */
export async function rollFormula(formula, { speaker, title, note = "", flags }) {
  const DamageRoll = CONFIG.Dice.rolls.find((Roll) => Roll.name === "DamageRoll");
  const roll = await new DamageRoll(formula, {}, { rollerId: game.user.id }).evaluate();
  await roll.toMessage({ speaker, flavor: String(html`<h4 class="action"><strong>${title}</strong></h4>${raw(note)}`), flags });
}

/**
 * Rolls damage or healing that is not part of a Strike.
 * @param {object} data
 * @param {Actor} data.actor who deals it
 * @param {TokenDocument|null} [data.token]
 * @param {Item} data.item
 * @param {object} data.entry
 * @param {string} data.formula
 * @param {"damage"|"healing"} [data.kind]
 * @param {string[]} [data.options] more roll options
 * @param {string} [data.note] trusted HTML under the title
 * @param {object} [data.flags]
 */
export function postDamage({ actor, token = null, item, entry, formula, kind = "damage", options = [], note = "", flags = {} }) {
  const traits = item.system.traits.value;
  const domains = [kind, `inline-${kind}`];
  const rollOptions = new Set([
    ...actor.getRollOptions(domains),
    ...item.getRollOptions("item"),
    ...traitOptions(traits),
    ...options,
    `self:action:slug:${entry.id}`,
    ...traits.map((trait) => `self:action:trait:${trait}`),
  ]);
  const context = {
    type: "damage-roll",
    sourceType: "save",
    actor: actor.id,
    token: token?.id ?? null,
    target: null,
    domains,
    options: [...rollOptions].sort(),
    traits,
    notes: [],
    outcome: null,
  };
  return rollFormula(formula, {
    speaker: ChatMessage.getSpeaker({ actor, token }),
    title: item.name,
    note,
    flags: { pf2e: { context, origin: item.getOriginData() }, ...flags },
  });
}

/* Areas ----------------------------------------------------------------------------------------------------------- */

/**
 * Posts the card of an area with the basic saving throw of its entry. Full automation also rolls the damage and adds a
 * row for each target of the user. Otherwise the card has links.
 * @param {object} card what cardOf() returns. Its `actor` is whoever carries out the action
 * @param {object} data
 * @param {string} data.mode
 * @param {string} data.formula
 * @param {number} data.dc
 * @param {string} data.template trusted HTML with the area
 * @param {string} [data.notes] trusted HTML at the end
 * @param {object[]} [data.buttons]
 * @param {Actor} [data.inventor] who used the action, if somebody else carries it out
 */
export async function postArea(card, { mode, formula, dc, template, notes = "", buttons = [], inventor = card.actor }) {
  const { actor, token, item, entry, spent, held } = card;
  const { save } = entry;
  if (mode === MODES.charge) {
    const damage = `<p>${link("Damage", formula, item, ["area-damage", "area-effect"])}</p>`;
    await postCard({ ...card, body: `${template}${damage}<p>${saveLink(save, dc, item)}</p>${notes}`, buttons });
    return;
  }

  const targets = currentTargets().map((target) => target.uuid);
  // Target Helper draws the rows on the damage message, so the card shows none.
  const helper = targetHelperActive();
  const useTargets = { action: "use-targets", label: t("Area.UseTargets"), icon: "fa-solid fa-crosshairs" };
  const message = await postCard({
    ...card,
    body: template + notes,
    buttons: helper ? buttons : [useTargets, ...buttons],
    saves: { ...save, dc, entryId: entry.id, spent, targets: helper ? [] : targets, results: {}, sourceUuid: inventor.uuid },
  });
  const rows = { actor, item, targets, save: { ...save, dc }, options: saveOptions({ entry, item, basic: true }), traits: item.system.traits.value };
  await postDamage({
    actor, token, item, entry, formula,
    options: ["area-damage", "area-effect"],
    note: helper ? template : "",
    flags: {
      // The Apply buttons of the card look for this message.
      [MODULE_ID]: { cardId: message.id, actorUuid: inventor.uuid, entryId: entry.id, spent, held },
      ...(helper && buildTargetHelperFlags(rows)),
    },
  });
}
