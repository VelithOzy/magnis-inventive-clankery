/** Entry point: lets every file add its hooks, and gives macros and other modules the public API. */
import { HOOKS, MODULE_ID } from "./constants.js";
import { CATALOG } from "./core/catalog.js";
import * as gm from "./core/gm.js";
import * as lifecycle from "./core/lifecycle.js";
import * as settings from "./core/settings.js";
import * as state from "./core/state.js";
import * as area from "./flow/area.js";
import * as mines from "./flow/mines.js";
import * as mortar from "./flow/mortar.js";
import { rollOverdriveCheck } from "./flow/overdrive.js";
import * as reactions from "./flow/reactions.js";
import * as retooling from "./flow/retool.js";
import * as saves from "./flow/saves.js";
import * as strikes from "./flow/strikes.js";
import * as support from "./flow/support.js";
import { useAction } from "./flow/use.js";
import * as dailies from "./integrations/dailies.js";
import * as triggerEngine from "./integrations/trigger-engine.js";
import * as card from "./ui/card.js";
import * as chargeConsole from "./ui/console.js";
import * as sheet from "./ui/sheet.js";
import * as workshop from "./ui/workshop.js";

/** Settings come first, because everything else reads them. */
const PARTS = [
  settings, state, gm, lifecycle, saves, area, strikes, support, reactions, mortar, mines, retooling, card, chargeConsole, sheet,
  workshop, dailies, triggerEngine,
];

// Not inside a hook: Trigger Engine asks for our nodes during its own init, which may run before ours.
for (const part of PARTS) part.register();

Hooks.once("init", () => {
  game.modules.get(MODULE_ID).api = {
    getCharge: state.getCharge,
    modifyCharge: state.modifyCharge,
    setCharge: state.setCharge,
    useAction,
    rollOverdriveCheck,
    openConsole: (actor) => chargeConsole.ClankeryConsole.open(actor),
    retool: retooling.retool,
    restore: retooling.restore,
    undo: state.undo,
    CATALOG,
    HOOKS,
  };
});
