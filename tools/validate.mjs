/** Checks compendium sources, links and language keys. Prints every problem and exits with 1 if there is any. */
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MODULE_ID, PACKS } from "../scripts/constants.js";
import { entries, getEntry } from "../scripts/core/catalog.js";
import { entryUuid, officialUuid } from "../scripts/core/ids.js";
import { flatten, LANGUAGES, mergeLanguages } from "./build.mjs";
import { generate } from "./generate.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** PF2e items we link to besides those in the catalog. Every id was looked up in the PF2e 8.7.2 source. */
const PF2E = {
  classes: { "30qVs46dVNflgQNx": "Inventor" },
  classfeatures: {
    O04RZa20X6fcbLAy: "Anvil's Hardness",
    "78HIjRbGoONMpF31": "Breakthrough Innovation",
    VSbNezLoWtWRDok7: "Churning Mind",
    j0klWHkH3AxUAgok: "Complete Reconfiguration",
    Z7HX6TeFsaup7Dx9: "Greater Weapon Specialization",
    rOaLbipkComjc6qh: "Infinite Invention",
    jIAgXe2FetAKBwt7: "Innovation",
    mQVC1iDyNi2tfsF8: "Inventive Expertise",
    Uu8VnpAo3XZZEKPd: "Inventive Mastery",
    "0NyPgi6UACMTmAGE": "Inventor Weapon Expertise",
    mJpPaoVlNmTK47x1: "Inventor Weapon Mastery",
    FCEp9jjxxgRJDJV3: "Medium Armor Expertise",
    cGMSYAErbUG5E8X2: "Medium Armor Mastery",
    F8oXHnu9iNTcpXbJ: "Offensive Boost",
    JH6um0St37UrjLNG: "Peerless Inventor",
    JCqACxgrm5ixX0Jy: "Perception Expertise",
    J46wcNqKXvtokBD1: "Reconfigure",
    TUOeATt52P43r5W0: "Reflex Expertise",
    tXbadIT3LzwuSR19: "Revolutionary Innovation",
    eZNCckLzbH3GyncH: "Shield Block",
    "9EqIasqfI8YIM3Pt": "Weapon Specialization",
  },
  actionspf2e: {
    HCl3pzVefiv9ZKQW: "Aid",
    Dt6B1slsBy8ipJu9: "Disarm",
    qYdreGwopQ1ODgC6: "Engineer's Efficiency",
    PMbdMWc2QroouFGD: "Grapple",
    XMcnh4cSI32tljXa: "Hide",
    pvQ5rY2zrtPI614F: "Interact",
    d5I6018Mci2SWokk: "Leap",
    "3D9kGfwg4LUZBR9A": "Overdrive",
    bT3skovyLUtP22ME: "Repair",
    lOE4yjUnETTdaf2T: "Reposition",
    "7blmbDrQFNfdT731": "Shove",
    VMozDqMMuK5kpoX4: "Sneak",
    Bcxarzksqt9ezrs6: "Stride",
    VjxZFuUXrCU94MWR: "Strike",
    ge56Lu1xXVFYUnLP: "Trip",
  },
  conditionitems: {
    kWc1fhmv9LBiTuei: "Grabbed",
    eIcWbB5o3pP6OIMe: "Immobilized",
    AJh5ex99aV6VTggg: "Off-Guard",
    nlCjDvLMf2EkV2dl: "Quickened",
    xYTAsEpcJE1Ccni3: "Slowed",
  },
  "feats-srd": { MjQyTcV8Jiv1Jtln: "Recognize Spell" },
  "feat-effects": { "1XlJ9xLzL19GHoOL": "Effect: Overdrive", olpkQDGDzmYZCvQH: "Effect: Unstable Check Failure" },
};
const PF2E_TRAITS = [
  "archetype", "attack", "auditory", "cold", "concentrate", "electricity", "fire", "flourish", "healing", "inventor",
  "manipulate", "modification", "move", "sonic", "traversal", "unstable", "visual",
];
/** Items with no catalog entry, because nothing is used or automated through them. */
const WITHOUT_ENTRY = ["inventor", "archetype-overdrive"];
const DOCUMENT_KEYS = { macros: "macros", guide: "journal" };
const DOCUMENT_NAMES = { macros: "Macro", guide: "JournalEntry" };

const readText = (path) => readFileSync(join(ROOT, path), "utf8");
const readJSON = (path) => JSON.parse(readText(path));
const matches = (text, pattern) => [...text.matchAll(pattern)];

function filesIn(folder, extension) {
  return readdirSync(join(ROOT, folder), { recursive: true })
    .map((file) => `${folder}/${file.replaceAll("\\", "/")}`)
    .filter((file) => file.endsWith(extension));
}

const readPacks = () => Object.keys(PACKS).flatMap((key) =>
  filesIn(`packs-src/${key}`, ".json").map((file) => ({ key, file, source: readJSON(file), text: readText(file) })));

/* Checks ---------------------------------------------------------------------------------------------------------- */

function checkIds(documents, report) {
  const seen = new Map();
  for (const { key, file, source } of documents) {
    const { _id: id, pages = [] } = source;
    if (seen.has(id)) report(file, `has the same id as ${seen.get(id)}`);
    seen.set(id, file);
    const root = DOCUMENT_KEYS[key] ?? "items";
    if (source._key !== `!${root}!${id}`) report(file, `_key must be !${root}!${id}`);
    for (const page of pages) {
      if (page._key !== `!${root}.pages!${id}.${page._id}`) report(file, `wrong _key on page ${page.name}`);
    }
    for (const each of [id, ...pages.map((page) => page._id)]) {
      if (!/^[A-Za-z0-9]{16}$/.test(each)) report(file, `id is not 16 letters and digits: ${each}`);
    }
    if (new Set(pages.map((page) => page._id)).size < pages.length) report(file, "two pages have the same id");
  }
}

function checkGenerated(documents, report) {
  const expected = new Map(generate().map(({ file, source }) => [file, source]));
  for (const { key, file, source } of documents) {
    if (key in DOCUMENT_KEYS) continue;
    const name = file.replace("packs-src/", "");
    if (JSON.stringify(expected.get(name)) !== JSON.stringify(source)) report(file, "is not up to date: run npm run generate");
    expected.delete(name);
  }
  for (const name of expected.keys()) report(`packs-src/${name}`, "is missing: run npm run generate");
}

function checkCatalog(documents, report) {
  const items = documents.filter(({ key }) => ["features", "feats", "actions"].includes(key));
  const found = new Set();
  for (const { key, file, source } of items) {
    const id = basename(file, ".json");
    if (WITHOUT_ENTRY.includes(id)) continue;
    const entry = getEntry(id);
    if (!entry) report(file, "has no catalog entry");
    else if (entry.pack !== key) report(file, `belongs in packs-src/${entry.pack}`);
    else if (source.flags[MODULE_ID]?.action !== id) report(file, `needs flags.${MODULE_ID}.action = "${id}"`);
    found.add(id);
  }
  for (const { id } of entries()) if (!found.has(id)) report("scripts/core/catalog.js", `${id} has no item in packs-src`);
}

function checkTraits(documents, report) {
  const homebrew = Object.keys(readJSON("module.json").flags[MODULE_ID]["pf2e-homebrew"].featTraits);
  const known = [...PF2E_TRAITS, ...homebrew];
  for (const { file, source } of documents) {
    for (const trait of source.system?.traits?.value ?? []) if (!known.includes(trait)) report(file, `unknown trait ${trait}`);
  }
}

function checkLinks(documents, texts, report) {
  const known = new Set(entries().flatMap((entry) => [entryUuid(entry), officialUuid(entry)]));
  for (const { key, source } of documents) {
    known.add(`Compendium.${MODULE_ID}.${PACKS[key]}.${DOCUMENT_NAMES[key] ?? "Item"}.${source._id}`);
  }
  for (const [pack, items] of Object.entries(PF2E)) for (const id of Object.keys(items)) known.add(`Compendium.pf2e.${pack}.Item.${id}`);
  for (const [file, text] of texts) {
    for (const [uuid] of matches(text, /Compendium\.[\w-]+\.[\w-]+\.\w+\.\w+/g)) if (!known.has(uuid)) report(file, `unknown link ${uuid}`);
  }
}

/** Keys written in full, `t("Area.Key")` and `t(\`Area.${value}\`)`, of which only the start can be checked. */
function checkKeys(texts, keys, report) {
  const all = [...keys];
  const areas = new Set(all.filter((key) => key.startsWith("CLANKERY.")).map((key) => key.split(".")[1]));
  // A key may also name a group, such as "CLANKERY.Settings".
  const exists = (key) => keys.has(key) || all.some((other) => other.startsWith(`${key}.`));
  for (const [file, text] of texts) {
    const used = matches(text, /\b(?:CLANKERY|trigger-engine\.pf2e-trigger)(?:\.[\w-]+)+(?![\w$.{-])/g).map(([key]) => key);
    if (file.endsWith(".js")) {
      used.push(...matches(text, /"([A-Z]\w+)((?:\.[\w-]+)+)"/g).filter(([, area]) => areas.has(area)).map(([, area, rest]) => `CLANKERY.${area}${rest}`));
      used.push(...matches(text, /\bt\("((?!CLANKERY\.|PF2E\.)[^"]+)"/g).map(([, key]) => `CLANKERY.${key}`));
      for (const [, start] of matches(text, /(?:\bt\(`(?!CLANKERY\.|PF2E\.)|\bCLANKERY\.)([\w.-]*)\$\{/g)) {
        if (!all.some((key) => key.startsWith(`CLANKERY.${start}`))) report(file, `no key starts with CLANKERY.${start}`);
      }
    }
    for (const key of new Set(used)) if (!exists(key)) report(file, `missing key ${key}`);
  }
}

/** @returns {string[]} every problem found */
export function validate() {
  const { languages, problems: languageProblems } = mergeLanguages();
  const problems = new Set(languageProblems);
  const report = (file, message) => problems.add(`${file}: ${message}`);

  const documents = readPacks();
  checkIds(documents, report);
  checkGenerated(documents, report);
  checkCatalog(documents, report);
  checkTraits(documents, report);

  const read = (files) => files.map((file) => [file, readText(file)]);
  const packs = documents.map(({ file, text }) => [file, text]);
  const scripts = read(filesIn("scripts", ".js"));
  const parts = read(LANGUAGES.flatMap((lang) => filesIn(`lang/parts/${lang}`, ".json")));
  checkLinks(documents, [...packs, ...scripts, ...parts, ...read(filesIn("triggers", ".json"))], report);
  checkKeys([...packs, ...scripts, ...parts, ...read(["module.json", ...filesIn("templates", ".hbs")])], new Set(flatten(languages.en).keys()), report);
  return [...problems];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = validate();
  for (const problem of problems) console.error(problem);
  console.log(problems.length ? `${problems.length} problems` : "No problems found");
  process.exitCode = problems.length ? 1 : 0;
}
