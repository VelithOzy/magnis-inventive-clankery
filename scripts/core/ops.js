/** Applies the consequences of a saving throw (see consequences() in rules.js) to the target. */
import { conditionEffect, speedPenaltyEffect } from "./effects.js";

/** Adds an effect, replacing the one that an earlier use of the same action left behind. */
async function addEffect(actor, source) {
  const old = actor.itemTypes.effect.filter((effect) => effect.slug === source.system.slug).map((effect) => effect.id);
  if (old.length) await actor.deleteEmbeddedDocuments("Item", old);
  await actor.createEmbeddedDocuments("Item", [source]);
}

/** One function per operation. Forced movement ("push") is not here: the table moves the token. */
const APPLY = {
  async persistent(actor, { formula, damageType }) {
    const condition = game.pf2e.ConditionManager.getCondition("persistent-damage").toObject();
    condition.system.persistent = { formula, damageType, dc: 15 };
    await actor.createEmbeddedDocuments("Item", [condition]);
  },
  /** Only the grab of the inventor ends. A condition that does not say who caused it counts as the inventor's. */
  async "end-grab"(actor, _op, { originUuid }) {
    for (const slug of ["grabbed", "restrained"]) {
      const holder = actor.getCondition(slug)?.origin?.uuid ?? originUuid;
      if (holder === originUuid) await actor.decreaseCondition(slug, { forceRemove: true });
    }
  },
  "speed-penalty": (actor, op, origin) => addEffect(actor, speedPenaltyEffect({ ...op, ...origin })),
  condition: (actor, op, origin) => addEffect(actor, conditionEffect({ ...op, ...origin })),
};

/**
 * Runs on the client of someone who owns the target, because only they roll its save.
 * @param {Actor} targetActor
 * @param {object[]} ops the list from rules.consequences()
 * @param {{sourceActor: Actor, entry: object}} cause
 */
export async function applyConsequences(targetActor, ops, { sourceActor, entry }) {
  const origin = { name: entry.name, originUuid: sourceActor.uuid };
  for (const data of ops) await APPLY[data.op]?.(targetActor, data, origin);
}
