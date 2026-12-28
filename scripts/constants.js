/** Shared identifiers. Pure module: no Foundry globals at import time. */
export const MODULE_ID = "magnis-inventive-clankery";
export const MODULE_TITLE = "Magni's Inventive Clankery";
/** Slug of the PF2e SpecialResource that stores Charge, and its key in `actor.system.resources`. */
export const CHARGE_SLUG = "clankery-charge";
export const CHARGE_KEY = "clankeryCharge";
/** Localization root. */
export const I18N = "CLANKERY";

export const PACKS = Object.freeze({
  features: "clankery-features",
  feats: "clankery-feats",
  actions: "clankery-actions",
  effects: "clankery-effects",
  macros: "clankery-macros",
  guide: "clankery-guide",
});

/** Hooks fired with Hooks.callAll. Arguments are documented in docs/ARCHITECTURE.md. */
export const HOOKS = Object.freeze({
  chargeChanged: `${MODULE_ID}.chargeChanged`,
  chargeGained: `${MODULE_ID}.chargeGained`,
  chargeSpent: `${MODULE_ID}.chargeSpent`,
  overdriveStarted: `${MODULE_ID}.overdriveStarted`,
  overdriveEnded: `${MODULE_ID}.overdriveEnded`,
  overdriveCheck: `${MODULE_ID}.overdriveCheck`,
  unstableUsed: `${MODULE_ID}.unstableUsed`,
  turnPrompt: `${MODULE_ID}.turnPrompt`,
});

export const OUTCOMES = Object.freeze(["criticalFailure", "failure", "success", "criticalSuccess"]);

/** Automation levels, from least to most. */
export const MODES = Object.freeze({ off: "off", charge: "charge", full: "full" });

/** i18n helpers that also work in tests, where `game` may not exist. */
export function t(key, data) {
  const full = key.startsWith(`${I18N}.`) || key.startsWith("PF2E.") ? key : `${I18N}.${key}`;
  const i18n = globalThis.game?.i18n;
  if (!i18n) return full;
  return i18n.localize(full, data);
}
