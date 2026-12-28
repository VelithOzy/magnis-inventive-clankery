/**
 * Writes the item sources in packs-src/{features,feats,actions,effects} from scripts/core/catalog.js and the tables
 * below, so that costs, traits and formulas have one home. Macros and the guide are written by hand.
 * Run `npm run generate` after changing the catalog or this file.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHARGE_KEY, CHARGE_SLUG, MODULE_ID, MODULE_TITLE, PACKS } from "../scripts/constants.js";
import { entries, getEntry } from "../scripts/core/catalog.js";
import {
  allyOverdriveEffect, companionOverdriveEffect, geobukseonEffect, megatonEffect, quickenedEffect, searingImmunityEffect,
  speedPenaltyEffect,
} from "../scripts/core/effects.js";
import { entryUuid, packItemId, packUuid, stableId } from "../scripts/core/ids.js";
import { MAX_CHARGE_FORMULA } from "../scripts/core/rules.js";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const VERSIONS = { core: "14.371", system: "8.7.2", migration: 0.961 };

const official = (pack, id) => `Compendium.pf2e.${pack}.Item.${id}`;

/* Class ----------------------------------------------------------------------------------------------------------- */

/**
 * Class features by level. Text = one of our entries, list = an official feature that the variant does not change.
 * The innovation comes before Overdrive, whose grants depend on it.
 */
const CLASS_FEATURES = [
  [1, ["Innovation", "jIAgXe2FetAKBwt7", "icons/commodities/tech/bulb.webp"]],
  [1, "overdrive"],
  [1, "explode-feature"],
  [1, ["Peerless Inventor", "JH6um0St37UrjLNG", "systems/pf2e/icons/features/classes/peerless-inventor.webp"]],
  [1, ["Shield Block", "eZNCckLzbH3GyncH", "icons/equipment/shield/round-wooden-boss-gold-brown.webp"]],
  [3, "expert-overdrive"],
  [3, ["Reconfigure", "J46wcNqKXvtokBD1", "systems/pf2e/icons/features/classes/reconfigure.webp"]],
  [5, ["Inventor Weapon Expertise", "0NyPgi6UACMTmAGE", "systems/pf2e/icons/features/classes/weapon-expertise.webp"]],
  [7, ["Breakthrough Innovation", "78HIjRbGoONMpF31", "systems/pf2e/icons/features/classes/breakthrough-innovation.webp"]],
  [7, "master-overdrive"],
  [7, ["Reflex Expertise", "TUOeATt52P43r5W0", "icons/magic/symbols/symbol-lightning-bolt.webp"]],
  [7, ["Weapon Specialization", "9EqIasqfI8YIM3Pt", "systems/pf2e/icons/features/classes/weapon-specialization.webp"]],
  [9, ["Inventive Expertise", "mQVC1iDyNi2tfsF8", "systems/pf2e/icons/features/classes/inventive-expertise.webp"]],
  [9, ["Offensive Boost", "F8oXHnu9iNTcpXbJ", "systems/pf2e/icons/features/classes/offensive-boost.webp"]],
  [11, ["Churning Mind", "VSbNezLoWtWRDok7", "icons/commodities/tech/cog-brass.webp"]],
  [11, ["Medium Armor Expertise", "FCEp9jjxxgRJDJV3", "icons/equipment/chest/breastplate-quilted-brown.webp"]],
  [13, ["Complete Reconfiguration", "j0klWHkH3AxUAgok", "systems/pf2e/icons/features/classes/complete-reconfiguration.webp"]],
  [13, ["Inventor Weapon Mastery", "mJpPaoVlNmTK47x1", "systems/pf2e/icons/features/classes/weapon-mastery.webp"]],
  [13, ["Perception Expertise", "JCqACxgrm5ixX0Jy", "icons/creatures/eyes/human-single-blue.webp"]],
  [15, ["Greater Weapon Specialization (Level 15)", "Z7HX6TeFsaup7Dx9", "icons/skills/melee/hand-grip-sword-orange.webp"]],
  [15, "legendary-overdrive"],
  [15, ["Revolutionary Innovation", "tXbadIT3LzwuSR19", "systems/pf2e/icons/features/classes/revolutionary-innovation.webp"]],
  [17, ["Anvil's Hardness", "O04RZa20X6fcbLAy", "icons/skills/trades/smithing-anvil-silver-red.webp"]],
  [17, ["Inventive Mastery", "Uu8VnpAo3XZZEKPd", "systems/pf2e/icons/features/classes/inventive-mastery.webp"]],
  [19, ["Infinite Invention", "rOaLbipkComjc6qh", "systems/pf2e/icons/features/classes/infinite-invention.webp"]],
  [19, ["Medium Armor Mastery", "cGMSYAErbUG5E8X2", "icons/equipment/chest/breastplate-collared-steel.webp"]],
];

const every = (start, step) => ({ value: Array.from({ length: 20 }, (_, i) => i + 1).filter((l) => l >= start && (l - start) % step === 0) });

function classSystem() {
  const features = CLASS_FEATURES.map(([level, feature]) => {
    if (typeof feature === "string") {
      const entry = getEntry(feature);
      return { uuid: entryUuid(entry), name: entry.name, img: DETAILS[feature].img, level };
    }
    const [name, id, img] = feature;
    return { uuid: official("classfeatures", id), name, img, level };
  });
  return {
    items: Object.fromEntries(features.map((feature) => [stableId(feature.uuid).slice(0, 5), feature])),
    keyAbility: { value: ["int"], selected: null },
    hp: 8,
    perception: 1,
    savingThrows: { fortitude: 2, reflex: 1, will: 2 },
    attacks: { simple: 1, martial: 1, advanced: 0, unarmed: 1, other: { name: "", rank: 0 } },
    defenses: { unarmored: 1, light: 1, medium: 1, heavy: 0 },
    spellcasting: 0,
    trainedSkills: { value: ["crafting"], additional: 3 },
    ancestryFeatLevels: every(1, 4),
    classFeatLevels: { value: [1, ...every(2, 2).value] },
    generalFeatLevels: every(3, 4),
    skillFeatLevels: every(2, 2),
    skillIncreaseLevels: every(3, 2),
    traits: { rarity: "uncommon", otherTags: [] },
    // Default damage type of Explode. Modifications such as Variable Core change it.
    rules: [{ key: "ActiveEffectLike", mode: "override", path: "flags.system.inventor.explode", priority: 49, value: "fire" }],
  };
}

/* Rule elements --------------------------------------------------------------------------------------------------- */

const camel = (slug) => slug.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());

/** Which innovation brings which Overdrive action. */
const KINETICS = {
  "kinetic-maneuver": "armor-innovation",
  "kinetic-strike": "weapon-innovation",
  "command-construct": "construct-innovation",
  "load-light-mortar": "light-mortar-innovation",
};
const KINETICS_OPTION = "clankery:expanded-kinetics";
const chosenKinetics = (slug) => `${KINETICS_OPTION}:${slug}`;

/** A grant that also appears when its predicate becomes true later. The system needs the flag to find it again. */
const grantAction = (slug, predicate = ["self:type:character"]) => ({
  key: "GrantItem", flag: camel(slug), uuid: packUuid("actions", slug), predicate, reevaluateOnUpdate: true,
});

const chargeRules = (max) => [
  { key: "SpecialResource", slug: CHARGE_SLUG, label: "CLANKERY.ItemText.Charge", max, value: 0, renew: false },
  // Runs before the effects that add Charges already spent on a pending Strike.
  { key: "ActiveEffectLike", mode: "override", path: "flags.system.clankery.held", priority: 5, value: 0 },
  {
    key: "FlatModifier",
    selector: "strike-damage",
    slug: "overdrive",
    value: `@actor.system.resources.${CHARGE_KEY}.value + @actor.flags.system.clankery.held`,
    hideIfDisabled: true,
    predicate: [
      { or: [
        { gte: [`{actor|system.resources.${CHARGE_KEY}.value}`, 1] },
        { gte: ["{actor|flags.system.clankery.held}", 1] },
      ] },
    ],
  },
  grantAction("fiddling-movement"),
];

const craftingRank = (value) => [{ key: "ActiveEffectLike", mode: "upgrade", path: "system.skills.crafting.rank", value }];

const RULES = {
  overdrive: [
    ...chargeRules(MAX_CHARGE_FORMULA),
    ...Object.entries(KINETICS).map(([slug, innovation]) =>
      grantAction(slug, [`feature:${innovation}`, { not: chosenKinetics(slug) }])),
    grantAction("launch-light-mortar", ["feature:light-mortar-innovation"]),
  ],
  "explode-feature": [grantAction("explode")],
  "expert-overdrive": craftingRank(2),
  "master-overdrive": craftingRank(3),
  "legendary-overdrive": craftingRank(4),
  "archetype-overdrive": [
    ...chargeRules(2),
    // Hides the flat check reminders that Inventor Dedication adds to unstable actions.
    { key: "RollOption", option: "self:effect:unstable-check-failure" },
  ],
  "expanded-kinetics": [
    {
      key: "ChoiceSet",
      flag: "kinetics",
      prompt: "CLANKERY.ItemText.ExpandedKineticsPrompt",
      rollOption: KINETICS_OPTION,
      choices: Object.entries(KINETICS).map(([slug, innovation]) => ({
        value: packUuid("actions", slug),
        predicate: [{ not: `feature:${innovation}` }, { not: chosenKinetics(slug) }],
      })),
    },
    { key: "GrantItem", flag: "kinetics", uuid: "{item|flags.system.rulesSelections.kinetics}", allowDuplicate: false },
  ],
  "magical-sensors": [
    { key: "GrantItem", flag: "recognizeSpell", uuid: official("feats-srd", "MjQyTcV8Jiv1Jtln"), allowDuplicate: false },
  ],
  "full-automation": [
    { key: "GrantItem", uuid: official("conditionitems", "nlCjDvLMf2EkV2dl"), inMemoryOnly: true },
    {
      key: "ItemAlteration",
      itemType: "condition",
      mode: "add",
      property: "description",
      predicate: ["item:granter:id:{item|id}"],
      value: [{ text: "CLANKERY.ItemText.FullAutomationQuickened" }],
    },
  ],
};

/* Item details ---------------------------------------------------------------------------------------------------- */

const ONE_INNOVATION = "armor, construct, or weapon innovation";

/** Image and, for feats, the prerequisites line and other fields that the catalog does not need. */
const DETAILS = {
  overdrive: { img: "systems/pf2e/icons/features/classes/overdrive.webp" },
  "explode-feature": { img: "systems/pf2e/icons/features/classes/explode.webp", slug: "explode" },
  "expert-overdrive": { img: "systems/pf2e/icons/features/classes/expert-overdrive.webp" },
  "master-overdrive": { img: "systems/pf2e/icons/features/classes/master-overdrive.webp" },
  "legendary-overdrive": { img: "systems/pf2e/icons/features/classes/legendary-overdrive.webp" },

  "fiddling-movement": { img: "icons/skills/movement/figure-running-gray.webp" },
  "kinetic-maneuver": { img: "icons/skills/melee/unarmed-punch-fist-yellow-red.webp" },
  "kinetic-strike": { img: "icons/skills/melee/strike-hammer-destructive-blue.webp" },
  "command-construct": { img: "icons/creatures/magical/construct-iron-stomping-yellow.webp" },
  "load-light-mortar": { img: "icons/weapons/thrown/bomb-fuse-black-grey.webp" },
  "launch-light-mortar": { img: "icons/weapons/artillery/cannon-engraved-gold.webp" },
  explode: { img: "icons/magic/fire/explosion-mushroom-nuke-orange.webp" },

  "assistive-gadgets": { img: "icons/commodities/tech/claw-mechanical.webp" },
  charge: { img: "icons/commodities/tech/battery-coil-tesla.webp" },
  "magical-sensors": {
    img: "icons/commodities/tech/antenna-powered-purple.webp",
    prerequisites: ["trained in Arcana, Nature, Occultism, or Religion"],
  },
  "explosive-leap": { img: "icons/skills/movement/feet-bladed-boots-fire.webp" },
  "haphazard-repair": { img: "icons/tools/hand/wrench-iron-grey.webp" },
  "oil-fire": { img: "icons/magic/fire/flame-burning-hand-orange.webp", prerequisites: ["armor innovation"] },
  "searing-restoration": { img: "icons/magic/life/heart-area-circle-red-green.webp" },
  "wukong-extension": { img: "icons/weapons/staves/staff-simple.webp", prerequisites: ["weapon innovation"] },
  "duo-dragon-kick": { img: "icons/skills/movement/feet-spurred-boots-brown.webp", prerequisites: ["construct innovation"] },
  "megaton-strike": { img: "icons/skills/melee/strike-hammer-destructive-orange.webp", prerequisites: [ONE_INNOVATION] },
  "clockwork-celerity": { img: "icons/commodities/tech/watch.webp", prerequisites: [ONE_INNOVATION] },
  "siege-celerity": { img: "icons/commodities/tech/wheel-wooden.webp", prerequisites: ["Munitions Master Dedication"] },
  megavolt: { img: "icons/magic/lightning/bolt-strike-forked-blue.webp" },
  "silk-bracelet": { img: "icons/creatures/webs/web-spider-glowing-pink.webp" },
  "xidao-sea-mine-drop": { img: "icons/weapons/thrown/bomb-spiked-purple.webp", prerequisites: ["Diving Armor"] },
  "guardian-lion-roar": { img: "icons/magic/sonic/scream-wail-shout-teal.webp" },
  "recoiling-relocation": { img: "icons/commodities/tech/platform-spring.webp", prerequisites: ["Munitions Master Dedication"] },
  "distracting-explosion": { img: "icons/magic/fire/explosion-embers-evade-silhouette.webp", prerequisites: ["offensive boost"] },
  "electrify-armor": { img: "icons/commodities/tech/plating-metal-armor-piston.webp", prerequisites: ["armor innovation"] },
  "geobukseon-retaliation": { img: "icons/magic/fire/barrier-shield-explosion-yellow.webp", prerequisites: ["armor innovation"] },
  "celestial-cacophony": { img: "icons/magic/light/explosion-star-glow-silhouette.webp", prerequisites: ["weapon innovation"] },
  "deep-freeze": { img: "icons/magic/water/projectiles-ice-explosion.webp" },
  "negate-damage": { img: "icons/magic/defensive/shield-barrier-deflect-gold.webp", prerequisites: ["armor innovation"] },
  "dual-form-kinetics": { img: "icons/commodities/tech/metal-joint.webp", prerequisites: ["Dual-Form Weapon"] },
  "overdrive-ally": { img: "icons/commodities/tech/cable-end.webp", prerequisites: ["Overdrive"] },
  "shared-overdrive": { img: "icons/magic/control/energy-stream-link-teal.webp", prerequisites: ["Overdrive Ally"] },
  "ubiquitous-overdrive": { img: "icons/environment/people/group.webp", prerequisites: ["Shared Overdrive"] },
  "gigaton-strike": { img: "icons/magic/sonic/explosion-impact-shock-wave.webp", prerequisites: ["Megaton Strike"] },
  gigavolt: { img: "icons/commodities/tech/tube-chamber-lightning.webp", prerequisites: ["Megavolt"] },
  "unstable-redundancies": { img: "icons/commodities/tech/cylinder-blue.webp", frequency: { max: 1, per: "PT10M" } },
  "full-automation": { img: "icons/commodities/tech/cog-gold.webp" },
  // Every innovation but your own.
  "expanded-kinetics": { img: "icons/commodities/tech/metal-pistons.webp", maxTakable: 3 },
  "endless-capacitors": { img: "icons/commodities/tech/coil-tesla-large.webp" },
};

/* Effects --------------------------------------------------------------------------------------------------------- */

const COUNTER = "@item.badge.value";
const counter = (min, max) => ({ type: "counter", value: min, min, max });

/**
 * Effects to drag by hand when a table does not use the automation. The Charge spent is the counter on the effect.
 * Built from the same factories as the automatic ones, without the flags that make the module act on them.
 */
function manualEffects() {
  const bonus = (slug) => ({ key: "FlatModifier", selector: "strike-damage", slug, value: COUNTER });
  const slower = (value) => ({ key: "FlatModifier", selector: "all-speeds", type: "status", value });
  const define = (source, { name = source.name, slug = source.system.slug, badge = null, rules = source.system.rules, text = null } = {}) => {
    const { until } = source.flags[MODULE_ID];
    const { duration } = source.system;
    return {
      ...source,
      name: `Effect: ${name}`,
      system: {
        ...source.system,
        ...(text && { description: { value: `<p>@Localize[CLANKERY.Effect.${text}]</p>` } }),
        slug,
        badge,
        rules,
        // The module ends the automatic ones itself. These have to end on their own.
        duration: duration.unit === "unlimited" ? { ...duration, unit: "encounter" } : duration,
        level: { value: 1 },
        traits: { value: [] },
      },
      flags: until ? { [MODULE_ID]: { until } } : {},
    };
  };
  return [
    define(companionOverdriveEffect({ value: 1 }), {
      name: "Construct Overdrive", slug: "effect-construct-overdrive", badge: counter(1, 5),
      rules: [{ key: "RollOption", option: "self:effect:overdrive-success" }, bonus("overdrive")],
    }),
    define(allyOverdriveEffect({ value: 1 }), { badge: counter(1, 5), rules: [bonus("overdrive-ally")] }),
    define(allyOverdriveEffect({ value: 1, shared: true }), { badge: counter(1, 5), rules: [bonus("overdrive-ally")] }),
    define(megatonEffect({ spent: 1, cost: 1 }), {
      text: "megaton-manual", badge: counter(1, 5),
      rules: [{ key: "DamageDice", selector: "strike-damage", slug: "megaton-strike", diceNumber: COUNTER }],
    }),
    define(speedPenaltyEffect({ feet: 10, name: "Silk Bracelet" }), {
      badge: counter(2, 5), rules: [slower(`-(5 * ${COUNTER})`)],
    }),
    // Counter = how bad the save was: 1 success, 2 failure, 3 critical failure.
    define(speedPenaltyEffect({ feet: 5, name: "Deep Freeze" }), {
      badge: counter(1, 3),
      rules: [
        slower(`-(5 * ${COUNTER})`),
        { key: "GrantItem", uuid: official("conditionitems", "xYTAsEpcJE1Ccni3"), inMemoryOnly: true, predicate: [{ gte: ["parent:badge:value", 3] }] },
      ],
    }),
    define(geobukseonEffect({ spent: 3 }), {
      badge: counter(3, 5),
      rules: [
        { key: "FlatModifier", selector: "ac", type: "circumstance", value: 4 },
        { key: "Resistance", type: "physical", value: COUNTER },
      ],
    }),
    define(quickenedEffect({ kind: "clockwork-celerity" })),
    define(quickenedEffect({ kind: "siege-celerity" })),
    define(searingImmunityEffect(), { name: "Searing Restoration Immunity" }),
  ];
}

/* Assembly -------------------------------------------------------------------------------------------------------- */

const COSTS = {
  1: ["action", 1], 2: ["action", 2], 3: ["action", 3], free: ["free", null], reaction: ["reaction", null], passive: ["passive", null],
};

/** @returns {{file: string, source: object}} a compendium source and its path below packs-src/ */
function document(packKey, id, { type, name, img, system, flags = {} }) {
  const pack = PACKS[packKey];
  const _id = packItemId(pack, id);
  const { slug = id, description = { value: `@Localize[CLANKERY.Item.${id}]` }, ...rest } = system;
  return {
    file: `${packKey}/${id}.json`,
    source: {
      _id,
      _key: `!items!${_id}`,
      type,
      name,
      img,
      system: {
        slug,
        description,
        publication: { title: MODULE_TITLE, authors: "VelithOzy", remaster: true },
        ...rest,
        _migration: { version: VERSIONS.migration, previous: null },
      },
      effects: [],
      flags,
      _stats: {
        coreVersion: VERSIONS.core,
        systemId: "pf2e",
        systemVersion: VERSIONS.system,
        compendiumSource: packUuid(packKey, id),
      },
    },
  };
}

function catalogItem(entry) {
  const { img, slug = entry.id, prerequisites = [], frequency, maxTakable = 1 } = DETAILS[entry.id];
  const [actionType, actions] = COSTS[entry.cost];
  const shared = {
    slug,
    rules: RULES[entry.id] ?? [],
    actionType: { value: actionType },
    actions: { value: actions },
    ...(frequency ? { frequency } : {}),
  };
  const traits = entry.traits.filter((trait) => trait !== "uncommon");
  const data = { name: entry.name, img, flags: { [MODULE_ID]: { action: entry.id } } };
  if (entry.pack === "actions") {
    const category = entry.save ? "offensive" : "interaction";
    return document("actions", entry.id, { ...data, type: "action", system: { ...shared, category, traits: { value: traits, otherTags: [] } } });
  }
  return document(entry.pack, entry.id, {
    ...data,
    type: "feat",
    system: {
      ...shared,
      category: entry.pack === "features" ? "classfeature" : "class",
      level: { value: entry.level },
      prerequisites: { value: prerequisites.map((value) => ({ value })) },
      onlyLevel1: false,
      maxTakable,
      traits: { rarity: entry.traits.includes("uncommon") ? "uncommon" : "common", value: traits, otherTags: [] },
    },
  });
}

/** Items without a catalog entry: the class, and the drag-in feature for multiclass inventors. */
function extraItems() {
  const { source: overdrive } = catalogItem(getEntry("overdrive"));
  return [
    document("features", "inventor", {
      type: "class",
      name: "Inventor (Retooled)",
      img: "systems/pf2e/icons/classes/inventor.webp",
      system: classSystem(),
    }),
    document("features", "archetype-overdrive", {
      ...overdrive,
      name: "Overdrive (Multiclass)",
      system: {
        ...overdrive.system,
        slug: "archetype-overdrive",
        description: undefined,
        rules: RULES["archetype-overdrive"],
        level: { value: 2 },
        prerequisites: { value: [{ value: "Inventor Dedication" }] },
      },
    }),
  ];
}

/** Every generated source. @returns {{file: string, source: object}[]} */
export function generate() {
  return [
    ...entries().map(catalogItem),
    ...extraItems(),
    ...manualEffects().map((effect) => document("effects", effect.system.slug, effect)),
  ];
}

export const serialize = (source) => `${JSON.stringify(source, null, 2)}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = join(ROOT, "packs-src");
  for (const key of ["features", "feats", "actions", "effects"]) {
    rmSync(join(target, key), { recursive: true, force: true });
    mkdirSync(join(target, key), { recursive: true });
  }
  const documents = generate();
  for (const { file, source } of documents) writeFileSync(join(target, file), serialize(source));
  console.log(`Wrote ${documents.length} items to packs-src/`);
}
