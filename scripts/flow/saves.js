/** Saving throws on cards: rolls them, keeps the results, and applies damage and riders once per target. */
import { MODULE_ID, OUTCOMES, t } from "../constants.js";
import { getEntry } from "../core/catalog.js";
import { registerOp, runAsOwner } from "../core/gm.js";
import { applyConsequences } from "../core/ops.js";
import { consequences } from "../core/rules.js";
import { createQueue } from "../core/state.js";
import { onToolbeltSave } from "../integrations/toolbelt.js";
import { registerCardAction } from "../ui/card.js";

const CLAIM = `${MODULE_ID}.claim`;
/** Followed by the id of the card and the uuid of the target token, so that a reroll finds its row too. */
const SAVE = `${MODULE_ID}.save.`;
const TIMEOUT = 20_000;
const MULTIPLIERS = { criticalSuccess: 0, success: 0.5, failure: 1, criticalFailure: 2 };
/** Kinds of effects that a saving throw can leave on a target. */
const RIDERS = ["speed-penalty", "condition"];

const inOrder = createQueue();
const cardFlags = (message) => message.flags[MODULE_ID];
const targetActor = (uuid) => fromUuidSync(uuid)?.actor ?? null;
/** Foundry splits the dots of a token uuid used as a key, so results are nested objects. */
const resultFor = ({ saves }, uuid) => foundry.utils.getProperty(saves.results ?? {}, uuid) ?? null;

/** What caused the save. `saves` can name its own entry and inventor, when they differ from those of the card. */
const causeOf = ({ saves, entryId, spent, actorUuid }) => ({
  entry: getEntry(saves?.entryId ?? entryId),
  spent: saves?.spent ?? spent,
  bonus: saves?.bonus ?? 0,
  sourceActor: fromUuidSync(saves?.sourceUuid ?? actorUuid),
});

/** Roll options that tell the system which traits an action has. */
export const traitOptions = (traits) => [...traits, ...traits.map((trait) => `item:trait:${trait}`)];

/** Token documents that this user targets and that can roll a save. */
export const currentTargets = () =>
  [...game.user.targets].map((token) => token.document).filter((token) => token.actor?.isOfType("creature", "hazard", "vehicle"));

/* Text ------------------------------------------------------------------------------------------------------------ */

const conditionName = (slug, value) => [t(CONFIG.PF2E.conditionTypes[slug]), value].filter(Boolean).join(" ");
const DESCRIBE = {
  persistent: ({ formula, damageType }) => `@Damage[(${formula})[persistent,${damageType}]]`,
  "end-grab": () => t("Area.EndGrab"),
  "speed-penalty": ({ feet }) => t("Area.SpeedPenalty", { feet }),
  condition: ({ slug, value, until }) => t(until ? "Area.ConditionTurn" : "Area.ConditionRound", { name: conditionName(slug, value) }),
  push: ({ feet }) => t("Area.Push", { feet }),
};

/**
 * A list of what each degree of success does besides damage, for the body of a card.
 * @param {string} id an id that rules.consequences() knows
 * @param {number} spent
 * @param {number} [bonus] see consequences()
 * @returns {string} trusted HTML, empty when nothing happens
 */
export function consequenceList(id, spent, bonus = 0) {
  const items = OUTCOMES.toReversed()
    .map((outcome) => ({ outcome, list: consequences(id, outcome, { spent, bonus }) }))
    .filter(({ list }) => list.length)
    .map(({ outcome, list }) => {
      const effects = list.map((data) => DESCRIBE[data.op](data)).join(", ");
      return `<li><strong>${t(`PF2E.Check.Result.Degree.Check.${outcome}`)}:</strong> ${effects}</li>`;
    });
  return items.length ? `<ul>${items.join("")}</ul>` : "";
}

/* Claims ---------------------------------------------------------------------------------------------------------- */

/** The one client that writes results and claims, because two people may click at the same moment. */
const keeperOf = (message) => game.users.activeGM ?? message.author;

async function writeClaim({ messageId, action, target }, { user }) {
  const message = game.messages.get(messageId);
  if (!message) return false;
  const { saves, actorUuid } = cardFlags(message);
  if (target && !saves.targets.includes(target)) return false;
  const subject = target ? targetActor(target) : fromUuidSync(actorUuid);
  if (!subject?.testUserPermission(user, "OWNER")) return false;
  const key = target ? `${action}:${target}` : action;
  return inOrder(message, async () => {
    const { done } = cardFlags(message);
    if (done.includes(key)) return false;
    await message.update({ [`flags.${MODULE_ID}.done`]: [...done, key] });
    return true;
  });
}

/**
 * Reserves a step of a card that may happen only once.
 * @param {ChatMessage} message
 * @param {string} action the card action
 * @param {string} [target] token uuid, for a step that each target takes once
 * @returns {Promise<boolean>} false if it was already done or nobody could record it
 */
export async function claim(message, action, target = null) {
  const keeper = keeperOf(message);
  if (!keeper?.active) {
    ui.notifications.warn(t("GM.None"));
    return false;
  }
  const data = { messageId: message.id, action, target };
  if (keeper.isSelf) return writeClaim(data, { user: game.user });
  try {
    return await keeper.query(CLAIM, data, { timeout: TIMEOUT });
  } catch (error) {
    console.error(`${MODULE_ID} | ${action}`, error);
    ui.notifications.error(t("GM.Failed"));
    return false;
  }
}

/* Rolling --------------------------------------------------------------------------------------------------------- */

/** Roll options of a save against an action. */
export function saveOptions({ entry, basic, item }) {
  const traits = item?.system.traits?.value ?? entry.traits;
  // Every basic save of the module is against an area.
  return [...traitOptions(traits), ...(basic ? ["area-effect", "damaging-effect"] : []), `origin:action:slug:${entry.id}`];
}

/** Rolls the save of one target. The result reaches the card through recordSave. */
async function rollSave(message, uuid, event = null) {
  const flags = cardFlags(message);
  const token = fromUuidSync(uuid);
  if (!flags.saves.targets.includes(uuid) || !token?.actor?.isOwner || resultFor(flags, uuid)) return;

  const { statistic: slug, dc, basic } = flags.saves;
  const { entry } = causeOf(flags);
  const { item, actor: origin } = message;
  const statistic = token.actor.getStatistic(slug);
  if (!statistic) {
    ui.notifications.warn(t("Area.NoSave", { name: token.name, save: t(CONFIG.PF2E.saves[slug]) }));
    return;
  }
  const skipByDefault = !game.user.settings.showCheckDialogs;
  await statistic.roll({
    identifier: `${SAVE}${message.id}.${uuid}`,
    token,
    origin,
    item,
    dc: { label: t("PF2E.InlineCheck.DCWithName", { name: item?.name ?? entry.name }), value: dc },
    extraRollOptions: saveOptions({ entry, basic, item }),
    // Like the system: Shift turns the preference around.
    skipDialog: event ? skipByDefault !== event.shiftKey : true,
  });
}

async function rollAllSaves({ message }) {
  const flags = cardFlags(message);
  const open = flags.saves.targets.filter((uuid) => targetActor(uuid)?.isOwner && !resultFor(flags, uuid));
  // A GM first rolls for everyone who has no player. Another click rolls for the rest.
  const unplayed = game.user.isGM ? open.filter((uuid) => !targetActor(uuid).hasPlayerOwner) : [];
  for (const uuid of unplayed.length ? unplayed : open) await rollSave(message, uuid);
}

/**
 * Copies the result of a save from its chat message to the card. It listens to messages and not to the roll, because a
 * target can belong to a player who may not write the card, and a Hero Point replaces the message later.
 */
async function recordSave(message) {
  const context = message.flags.pf2e?.context;
  if (!context?.identifier?.startsWith(SAVE)) return;
  const [cardId, ...path] = context.identifier.slice(SAVE.length).split(".");
  const uuid = path.join(".");
  const card = game.messages.get(cardId);
  if (!card || !keeperOf(card)?.isSelf) return;

  await inOrder(card, async () => {
    const flags = cardFlags(card);
    const { outcome } = context;
    const expected = flags.saves.targets.includes(uuid) && targetActor(uuid)?.testUserPermission(message.author, "OWNER");
    if (!expected || !OUTCOMES.includes(outcome) || (resultFor(flags, uuid) && !message.isReroll)) return;
    await card.update({ [`flags.${MODULE_ID}.saves.results.${uuid}`]: { outcome, total: message.rolls[0].total } });
  });
}

/* Applying -------------------------------------------------------------------------------------------------------- */

const applyRiders = (actor, outcome, cause) =>
  applyConsequences(actor, consequences(cause.entry.id, outcome, cause), cause);

/** Same steps as the damage buttons of the system, so resistances and weaknesses see the same roll options. */
async function applyBasicDamage(token, { actor: origin, item, rolls, flags }, outcome) {
  const multiplier = MULTIPLIERS[outcome];
  if (!multiplier) return;
  const { options } = flags.pf2e.context;
  const originOptions = options.filter((option) => option.startsWith("self:")).map((option) => option.replace("self:", "origin:"));
  if (origin?.alliance && token.actor.alliance) {
    originOptions.push(origin.alliance === token.actor.alliance ? "origin:ally" : "origin:enemy");
  }
  const target = token.actor.getContextualClone(originOptions);
  const general = options.filter((option) => !/^(?:self|target)(?::|$)/.test(option));
  const rollOptions = new Set([...general, ...originOptions, ...target.getSelfRollOptions()]);
  await target.applyDamage({ damage: rolls[0].alter(multiplier, 0), token, item, rollOptions });
}

async function applyToTarget({ message, data: { target: uuid } }) {
  const flags = cardFlags(message);
  const token = fromUuidSync(uuid);
  const result = resultFor(flags, uuid);
  if (!result || !token?.actor?.isOwner) return;

  const damage = game.messages.contents.findLast((other) => cardFlags(other)?.cardId === message.id);
  if (flags.saves.basic && !damage) {
    ui.notifications.warn(t("Area.NoDamageRoll"));
    return;
  }
  if (!(await claim(message, "apply-damage", uuid))) return;
  if (flags.saves.basic) await applyBasicDamage(token, damage, result.outcome);
  await applyRiders(token.actor, result.outcome, causeOf(flags));
}

/** Toolbelt rolls the save and applies the damage. The riders are ours. */
async function onHelperSave({ message, token: { actor }, outcome, reroll }) {
  const cause = causeOf(cardFlags(message));
  if (reroll) {
    const old = actor.itemTypes.effect.filter(
      (effect) => effect.name === cause.entry.name && RIDERS.includes(effect.flags[MODULE_ID]?.effect),
    );
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((effect) => effect.id));
  }
  await applyRiders(actor, outcome, cause);
}

/* Targets --------------------------------------------------------------------------------------------------------- */

async function addTargets({ targets, sourceUuid }, { actor: message }) {
  return inOrder(message, async () => {
    const flags = cardFlags(message);
    if (!flags?.saves || causeOf(flags).sourceActor?.uuid !== sourceUuid) return null;
    await message.update({ [`flags.${MODULE_ID}.saves.targets`]: [...new Set([...flags.saves.targets, ...targets])] });
    return true;
  });
}

async function useTargets({ message }) {
  const targets = currentTargets().map((token) => token.uuid);
  if (!targets.length) {
    ui.notifications.warn(t("Area.NoTargets"));
    return;
  }
  await runAsOwner(message, "card-targets", { targets, sourceUuid: causeOf(cardFlags(message)).sourceActor.uuid });
}

export function register() {
  registerOp("card-targets", addTargets, { allow: ({ targets }) => Array.isArray(targets) && targets.every(targetActor) });
  registerCardAction("roll-save", ({ message, data, event }) => rollSave(message, data.target, event));
  registerCardAction("roll-all-saves", rollAllSaves);
  registerCardAction("apply-damage", applyToTarget);
  registerCardAction("use-targets", useTargets);
  onToolbeltSave(onHelperSave);
  Hooks.once("init", () => {
    CONFIG.queries[CLAIM] = writeClaim;
  });
  Hooks.on("createChatMessage", recordSave);
}
