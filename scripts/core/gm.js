/** Runs a named operation on a document: here if this user owns it, else on the active GM's client. */
import { MODULE_ID, t } from "../constants.js";
import { isInventor } from "./state.js";

const QUERY = `${MODULE_ID}.run`;
const TIMEOUT = 20_000;
const operations = new Map();

/**
 * @param {string} name
 * @param {(data: object, context: {user: User, actor: Actor}) => Promise<any>} run the result must survive JSON
 * @param {object} options
 * @param {(data: object, context: {actor: Actor, source: Actor}) => boolean} [options.allow] may this inventor cause the
 *   change to this actor? Runs on the GM's client, which has already checked that the sender owns the inventor. Without it
 *   the operation only runs for owners
 */
export function registerOp(name, run, { allow = null } = {}) {
  operations.set(name, { run, allow });
}

/**
 * @param {Actor} actor the actor to change
 * @param {string} op
 * @param {{sourceUuid?: string}} [data] plain data. `sourceUuid`, the inventor who acts, is needed to reach the GM
 * @returns {Promise<any>} the result, or null if it could not run
 */
export async function runAsOwner(actor, op, data = {}) {
  if (actor.isOwner) return operations.get(op).run(data, { user: game.user, actor });

  const gm = game.users.activeGM;
  if (!gm) {
    ui.notifications.warn(t("GM.None"));
    return null;
  }
  try {
    return await gm.query(QUERY, { op, actorUuid: actor.uuid, data }, { timeout: TIMEOUT });
  } catch (error) {
    console.error(`${MODULE_ID} | ${op}`, error);
    ui.notifications.error(t("GM.Failed"));
    return null;
  }
}

async function handleQuery({ op, actorUuid, data }, { user }) {
  const operation = operations.get(op);
  const actor = await fromUuid(actorUuid);
  const source = await fromUuid(data.sourceUuid ?? "");
  const known = actor && isInventor(source) && source.testUserPermission(user, "OWNER");
  if (!known || !operation?.allow?.(data, { actor, source })) {
    console.warn(`${MODULE_ID} | refused ${op} from ${user.name}`);
    return null;
  }
  return (await operation.run(data, { user, actor })) ?? null;
}

export function register() {
  Hooks.once("init", () => {
    CONFIG.queries[QUERY] = handleQuery;
  });
}
