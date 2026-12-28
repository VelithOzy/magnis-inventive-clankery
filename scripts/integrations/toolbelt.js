/** PF2e Toolbelt's Target Helper: save rows for every target on our cards and damage messages. */
import { MODULE_ID } from "../constants.js";

const TOOLBELT_ID = "pf2e-toolbelt";

/** True when PF2e Toolbelt is active and this world turned its Target Helper on (it is off by default). */
export function targetHelperActive() {
  return !!game.toolbelt?.getToolSetting("targetHelper", "enabled");
}

/**
 * Message flags that make Target Helper show the targets, and a save button for each one.
 * @param {object} data
 * @param {Actor} data.actor the actor who forces the save
 * @param {Item} [data.item]
 * @param {(TokenDocument|string)[]} data.targets token documents or their uuids
 * @param {{statistic: string, dc: number, basic?: boolean}|null} [data.save] left out when there is no saving throw
 * @param {string[]} [data.options] roll options of the save
 * @param {string[]} [data.traits]
 * @returns {{"pf2e-toolbelt": {targetHelper: object}}} spread it into the `flags` of the message
 */
export function buildTargetHelperFlags({ actor, item, targets, save = null, options = [], traits = [] }) {
  const targetHelper = {
    author: actor.uuid,
    targets: targets.map((target) => target.uuid ?? target),
    options,
    traits,
    private: false,
  };
  if (item) targetHelper.item = item.uuid;
  // "null" is the key Toolbelt uses for the save of anything that is not a spell variant.
  if (save) targetHelper.saveVariants = { null: { statistic: save.statistic, dc: save.dc, basic: !!save.basic } };
  return { [TOOLBELT_ID]: { targetHelper } };
}

/**
 * Listens to the saves rolled in Target Helper on our messages. Toolbelt creates no chat message for them and tells
 * only the client that rolled, so the callback also runs on that client alone.
 * @param {(save: {message: ChatMessage, token: TokenDocument, outcome: string, total: number, reroll: boolean}) => void} callback
 */
export function onToolbeltSave(callback) {
  const listen = (hook, reroll) =>
    Hooks.on(`${TOOLBELT_ID}.${hook}`, ({ message, target, data }) => {
      if (!message.flags[MODULE_ID]) return;
      callback({ message, token: target, outcome: data.success, total: data.value, reroll });
    });
  listen("rollSave", false);
  listen("rerollSave", true);
}
