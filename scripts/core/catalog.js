/**
 * Every action, feat and feature the module knows about. Pure data: no Foundry globals.
 *
 * Fields
 *  id        stable key, also the item slug in our compendiums (`flags[MODULE_ID].action` on the item)
 *  name      English name, never translated (same convention as PF2e tables that keep English rule names)
 *  pack      "features" | "feats" | "actions": where our item lives
 *  level     feat or feature level
 *  cost      "1" | "2" | "3" | "free" | "reaction" | "passive"
 *  traits    PF2e trait slugs printed on our item
 *  overdrive true if using it is followed by an Overdrive check
 *  unstable  true if it has (or is ruled to have) the unstable trait
 *  spend     null or a rule for core/rules.js spendOptions()
 *  innovation  null, or the innovations that qualify: "armor" | "weapon" | "construct" | "mortar"
 *  needs     requirement keys checked by flow/requirements.js
 *  minion    true if a construct companion may perform it
 *  handler   key of the flow handler that carries out the effects
 *  save      { statistic, basic } for actions with a saving throw
 *  official  [compendium pack id, _id] of the PF2e item it replaces, or null for new content
 *  icon      Font Awesome class for the console
 */

const CF = "classfeatures";
const FEAT = "feats-srd";
const ACT = "actionspf2e";

const range = (min = 1) => ({ kind: "range", min });

const define = (id, name, data) =>
  Object.freeze({
    id,
    name,
    pack: "feats",
    level: 1,
    cost: "passive",
    traits: ["inventor"],
    overdrive: false,
    unstable: false,
    spend: null,
    innovation: null,
    needs: [],
    minion: false,
    handler: null,
    save: null,
    official: null,
    icon: "fa-solid fa-gear",
    ...data,
  });

const LIST = [
  // Class features -------------------------------------------------------------------------------------------------
  define("overdrive", "Overdrive", { pack: "features", official: [CF, "oP5zM5Yu41xcx3iu"], icon: "fa-solid fa-gauge-high" }),
  define("explode-feature", "Explode", { pack: "features", official: [CF, "pEm1RTNuzzQVKkR0"] }),
  define("expert-overdrive", "Expert Overdrive", { pack: "features", level: 3, official: [CF, "YMKxN56w617BYwu4"] }),
  define("master-overdrive", "Master Overdrive", { pack: "features", level: 7, official: [CF, "SXv9bJFbntDOMRIL"] }),
  define("legendary-overdrive", "Legendary Overdrive", { pack: "features", level: 15, official: [CF, "o1omL2LdHvjEwh3P"] }),

  // Overdrive actions ----------------------------------------------------------------------------------------------
  define("fiddling-movement", "Fiddling Movement", {
    pack: "actions", cost: "1", traits: ["inventor", "manipulate", "overdrive", "traversal"], overdrive: true,
    needs: ["overdrive-left"], handler: "fiddling-movement", icon: "fa-solid fa-person-running",
  }),
  define("kinetic-maneuver", "Kinetic Maneuver", {
    pack: "actions", cost: "1", traits: ["inventor", "overdrive"], overdrive: true, innovation: ["armor"],
    handler: "kinetic-maneuver", icon: "fa-solid fa-hand-fist",
  }),
  define("kinetic-strike", "Kinetic Strike", {
    pack: "actions", cost: "1", traits: ["inventor", "overdrive"], overdrive: true, innovation: ["weapon"],
    handler: "kinetic-strike", icon: "fa-solid fa-hammer",
  }),
  define("command-construct", "Command Construct", {
    pack: "actions", cost: "1", traits: ["auditory", "concentrate", "inventor", "overdrive"], overdrive: true,
    innovation: ["construct"], handler: "command-construct", icon: "fa-solid fa-robot",
  }),
  define("load-light-mortar", "Load Light Mortar", {
    pack: "actions", cost: "1", traits: ["inventor", "manipulate", "overdrive"], overdrive: true, innovation: ["mortar"],
    handler: "load-light-mortar", icon: "fa-solid fa-bomb",
  }),
  define("launch-light-mortar", "Launch Light Mortar", {
    pack: "actions", cost: "1", traits: ["attack", "inventor"], innovation: ["mortar"], handler: "launch-light-mortar",
    save: { statistic: "reflex", basic: true }, icon: "fa-solid fa-burst",
  }),
  define("assistive-gadgets", "Assistive Gadgets", {
    level: 1, cost: "1", traits: ["inventor", "manipulate", "overdrive"], overdrive: true,
    needs: ["overdrive-left"], handler: "assistive-gadgets", icon: "fa-solid fa-handshake-angle",
  }),
  define("charge", "Charge", {
    level: 12, cost: "1", traits: ["inventor", "manipulate", "overdrive"], overdrive: true,
    needs: ["overdrive-left"], handler: "charge", icon: "fa-solid fa-battery-full",
  }),
  define("magical-sensors", "Magical Sensors", {
    level: 8, cost: "passive", overdrive: true, handler: "magical-sensors", icon: "fa-solid fa-satellite-dish",
  }),

  // Unstable actions -----------------------------------------------------------------------------------------------
  define("explode", "Explode", {
    pack: "actions", cost: "2", traits: ["fire", "inventor", "manipulate", "unstable"], unstable: true, spend: range(),
    minion: true, handler: "area-damage", save: { statistic: "reflex", basic: true }, official: [ACT, "naKVqd8POxcnGclz"],
    icon: "fa-solid fa-explosion",
  }),
  define("explosive-leap", "Explosive Leap", {
    level: 1, cost: "1", traits: ["fire", "inventor", "move", "unstable"], unstable: true, spend: range(), minion: true,
    handler: "explosive-leap", official: [FEAT, "UVsMJwHpQHjVZLTK"], icon: "fa-solid fa-rocket",
  }),
  define("haphazard-repair", "Haphazard Repair", {
    level: 1, cost: "1", traits: ["inventor", "unstable"], unstable: true, spend: { kind: "full-up-to", amount: 3 },
    needs: ["full-charge"], handler: "haphazard-repair", official: [FEAT, "zxaE7C1NCGqZR8aU"], icon: "fa-solid fa-screwdriver-wrench",
  }),
  define("oil-fire", "Oil Fire", {
    level: 2, cost: "1", traits: ["fire", "inventor", "manipulate", "unstable"], unstable: true, spend: range(),
    innovation: ["armor"], needs: ["grabbed-foe"], handler: "save-effect", save: { statistic: "reflex", basic: false },
    official: [FEAT, "cexPKeX0kBKGd2TR"], icon: "fa-solid fa-oil-can",
  }),
  define("searing-restoration", "Searing Restoration", {
    level: 2, cost: "1", traits: ["fire", "healing", "inventor", "manipulate", "unstable"], unstable: true, spend: range(),
    minion: true, handler: "searing-restoration", official: [FEAT, "obGGzuPcgO5Xiz6P"], icon: "fa-solid fa-heart-pulse",
  }),
  define("wukong-extension", "Wukong Extension", {
    level: 2, cost: "1", traits: ["inventor", "manipulate", "uncommon", "unstable"], unstable: true, spend: range(2),
    innovation: ["weapon"], handler: "unstable-strike", official: [FEAT, "aJBnBvbwqxQRhNZF"], icon: "fa-solid fa-arrows-left-right",
  }),
  define("duo-dragon-kick", "Duo Dragon Kick", {
    level: 4, cost: "2", traits: ["inventor", "unstable"], unstable: true, spend: range(), innovation: ["construct"],
    needs: ["companion-adjacent"], handler: "duo-dragon-kick", official: [FEAT, "wOb5YGq1EcRn3lwl"], icon: "fa-solid fa-dragon",
  }),
  define("megaton-strike", "Megaton Strike", {
    level: 4, cost: "2", traits: ["inventor", "unstable"], unstable: true, spend: range(),
    innovation: ["armor", "construct", "weapon"], minion: true, handler: "unstable-strike", official: [FEAT, "BEqXsP6UqARzpEFD"],
    icon: "fa-solid fa-gavel",
  }),
  define("clockwork-celerity", "Clockwork Celerity", {
    level: 6, cost: "free", traits: ["inventor", "manipulate", "unstable"], unstable: true,
    spend: { kind: "fixed", amount: 2 }, innovation: ["armor", "construct", "weapon"], handler: "celerity",
    official: [FEAT, "dxUbA1dUEcVHnU5s"], icon: "fa-solid fa-stopwatch",
  }),
  define("siege-celerity", "Siege Celerity", {
    level: 6, cost: "free", traits: ["archetype", "manipulate", "unstable"], unstable: true,
    spend: { kind: "fixed", amount: 2 }, innovation: ["mortar"], handler: "celerity", official: [FEAT, "vp6Di3mj2zq1xsBg"],
    icon: "fa-solid fa-stopwatch",
  }),
  define("megavolt", "Megavolt", {
    level: 6, cost: "2", traits: ["electricity", "inventor", "manipulate", "unstable"], unstable: true, spend: range(),
    minion: true, handler: "area-damage", save: { statistic: "reflex", basic: true }, official: [FEAT, "hlX7jYoS1s6srZC2"],
    icon: "fa-solid fa-bolt",
  }),
  define("silk-bracelet", "Silk Bracelet", {
    level: 6, cost: "2", traits: ["inventor", "manipulate", "uncommon", "unstable"], unstable: true, spend: range(2),
    minion: true, handler: "unstable-strike", save: { statistic: "fortitude", basic: false }, official: [FEAT, "bI0PWJ4c3AOcFDWN"],
    icon: "fa-solid fa-spider",
  }),
  define("xidao-sea-mine-drop", "Xidao Sea Mine Drop", {
    level: 6, cost: "2", traits: ["inventor", "uncommon", "unstable"], unstable: true, spend: { kind: "mines" },
    innovation: ["armor"], needs: ["underwater"], handler: "sea-mines", save: { statistic: "reflex", basic: true },
    official: [FEAT, "Tlo7Ln13l5wvgVtZ"], icon: "fa-solid fa-land-mine-on",
  }),
  define("guardian-lion-roar", "Guardian Lion Roar", {
    level: 8, cost: "2", traits: ["auditory", "inventor", "sonic", "unstable"], unstable: true, spend: range(),
    minion: true, handler: "area-damage", save: { statistic: "fortitude", basic: true }, official: [FEAT, "cgHpgpUeZdMXyCY4"],
    icon: "fa-solid fa-volume-high",
  }),
  define("recoiling-relocation", "Recoiling Relocation", {
    level: 8, cost: "free", traits: ["archetype", "flourish", "unstable"], unstable: true, spend: range(),
    innovation: ["mortar"], handler: "recoiling-relocation", official: [FEAT, "PZb9yNbDzqd0QiVk"], icon: "fa-solid fa-truck-fast",
  }),
  define("distracting-explosion", "Distracting Explosion", {
    level: 10, cost: "reaction", traits: ["inventor", "manipulate"], unstable: true, spend: { kind: "none-or-all" },
    needs: ["offensive-boost"], minion: true, handler: "unstable-strike", official: [FEAT, "XPTSCUoA8c4o9RgQ"],
    icon: "fa-solid fa-burst",
  }),
  define("electrify-armor", "Electrify Armor", {
    level: 10, cost: "1", traits: ["inventor", "manipulate", "unstable"], unstable: true, spend: range(),
    innovation: ["armor"], needs: ["wearing-innovation"], handler: "electrify-armor", official: [FEAT, "LvmYfUGX3uDCpIHY"],
    icon: "fa-solid fa-shield-halved",
  }),
  define("geobukseon-retaliation", "Geobukseon Retaliation", {
    level: 10, cost: "reaction", traits: ["fire", "inventor", "modification", "uncommon", "unstable"], unstable: true,
    spend: range(3), innovation: ["armor"], handler: "geobukseon-retaliation", save: { statistic: "reflex", basic: true },
    official: [FEAT, "WcvscJpQhbTiefwn"], icon: "fa-solid fa-shield",
  }),
  define("celestial-cacophony", "Celestial Cacophony", {
    level: 12, cost: "3", traits: ["fire", "inventor", "manipulate", "sonic", "uncommon", "unstable", "visual"],
    unstable: true, spend: range(), innovation: ["weapon"], handler: "area-damage",
    save: { statistic: "fortitude", basic: true }, official: [FEAT, "zWbPmIQfv9VTYwwH"], icon: "fa-solid fa-wand-sparkles",
  }),
  define("deep-freeze", "Deep Freeze", {
    level: 12, cost: "2", traits: ["cold", "inventor", "manipulate", "unstable"], unstable: true, spend: range(),
    minion: true, handler: "area-damage", save: { statistic: "reflex", basic: true }, official: [FEAT, "jNzjecRGyyAqkkrm"],
    icon: "fa-solid fa-snowflake",
  }),
  define("negate-damage", "Negate Damage", {
    level: 18, cost: "reaction", traits: ["inventor", "unstable"], unstable: true, spend: range(), innovation: ["armor"],
    handler: "negate-damage", official: [FEAT, "J8HLcsOkAcXfTxYy"], icon: "fa-solid fa-ban",
  }),
  define("dual-form-kinetics", "Dual-Form Kinetics", {
    level: 6, cost: "passive", overdrive: true, unstable: true, spend: { kind: "choices", amounts: [0, 2, 4] },
    innovation: ["weapon"], handler: "dual-form-kinetics", icon: "fa-solid fa-shuffle",
  }),

  // Actions that share Charge (spend it, but are not unstable) -----------------------------------------------------
  define("overdrive-ally", "Overdrive Ally", {
    level: 8, cost: "1", traits: ["inventor", "manipulate"], spend: range(), handler: "overdrive-ally",
    official: [FEAT, "NBvhmNqneeok7ZOr"], icon: "fa-solid fa-people-arrows",
  }),
  define("shared-overdrive", "Shared Overdrive", {
    level: 12, cost: "1", spend: range(), handler: "overdrive-ally", official: [FEAT, "U0XX0Mm2MbZcuNK2"], icon: "fa-solid fa-link",
  }),
  define("ubiquitous-overdrive", "Ubiquitous Overdrive", {
    level: 20, cost: "1", spend: { kind: "range", min: 1, full: true }, needs: ["full-charge"],
    handler: "ubiquitous-overdrive", official: [FEAT, "85boZA8KRMu4rihN"], icon: "fa-solid fa-users-gear",
  }),

  // Passive feats --------------------------------------------------------------------------------------------------
  define("gigaton-strike", "Gigaton Strike", {
    level: 8, save: { statistic: "fortitude", basic: false }, official: [FEAT, "Q21KzuubUBBkoges"], icon: "fa-solid fa-angles-right",
  }),
  define("gigavolt", "Gigavolt", { level: 12, official: [FEAT, "lv8jRWK7bv7dR6SM"], icon: "fa-solid fa-cloud-bolt" }),
  define("unstable-redundancies", "Unstable Redundancies", {
    level: 14, cost: "free", official: [FEAT, "5zeKULjKDkiIenhu"], icon: "fa-solid fa-boxes-stacked",
  }),
  define("full-automation", "Full Automation", { level: 20, official: [FEAT, "6yJxUx0W2hwHckNi"], icon: "fa-solid fa-gears" }),
  define("expanded-kinetics", "Expanded Kinetics", { level: 4, icon: "fa-solid fa-diagram-project" }),
  define("endless-capacitors", "Endless Capacitors", { level: 20, icon: "fa-solid fa-infinity" }),
];

/** @type {Readonly<Record<string, ReturnType<typeof define>>>} */
export const CATALOG = Object.freeze(Object.fromEntries(LIST.map((entry) => [entry.id, entry])));
export const entries = () => LIST;
export const getEntry = (id) => CATALOG[id] ?? null;

/** Entries a player can trigger from the console or a chat card. The GM sets the automation level of each one. */
export const usable = () => LIST.filter((e) => e.handler);
