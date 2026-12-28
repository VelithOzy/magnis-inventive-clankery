/** Which construct companion belongs to an inventor, when more than one could. */
import { MODULE_ID, t } from "../constants.js";
import { promptChoice } from "../ui/dialog.js";
import { companionCandidates, getCompanion } from "./requirements.js";

/** Ends the Overdrive that a construct got as the companion. lifecycle.js only looks at the companion of the moment. */
export async function endSharedOverdrive(companion) {
  const shared = companion?.isOwner
    ? companion.itemTypes.effect.filter((effect) => effect.flags[MODULE_ID]?.effect === "companion-overdrive")
    : [];
  if (shared.length) await companion.deleteEmbeddedDocuments("Item", shared.map((effect) => effect.id));
}

/** Asks which construct is the companion and remembers it. Closing the window changes nothing. */
export async function chooseCompanion(actor) {
  const uuid = await promptChoice({
    title: t("Companion.Title"),
    hint: t("Companion.Hint", { name: actor.name }),
    options: companionCandidates(actor).map((other) => ({ value: other.uuid, label: other.name, img: other.img })),
  });
  const old = getCompanion(actor);
  if (!uuid || uuid === old?.uuid) return;
  await endSharedOverdrive(old);
  await actor.setFlag(MODULE_ID, "companion", uuid);
}

/** Asks only when several constructs qualify and none was chosen before. */
export async function ensureCompanion(actor) {
  if (!getCompanion(actor) && companionCandidates(actor).length > 1) await chooseCompanion(actor);
}
