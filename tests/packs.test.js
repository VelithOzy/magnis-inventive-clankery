import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inflateRawSync } from "node:zlib";
import { CHARGE_KEY, CHARGE_SLUG } from "../scripts/constants.js";
import { entries, getEntry } from "../scripts/core/catalog.js";
import { entryUuid, officialUuid } from "../scripts/core/ids.js";
import { consequences, damageFormula, maxCharge, mineFormula, searingFormula, silkPenalty, unstableBonus } from "../scripts/core/rules.js";
import { flatten, mergeLanguages, zip } from "../tools/build.mjs";
import { validate } from "../tools/validate.mjs";

const readJSON = (path) => JSON.parse(readFileSync(path, "utf8"));
const item = (path) => readJSON(`packs-src/${path}.json`);
const texts = { en: readJSON("lang/parts/en/items.json").CLANKERY.Item, "pt-BR": readJSON("lang/parts/pt-BR/items.json").CLANKERY.Item };
const inline = (text) => text.match(/@(?:Damage|Check|Template|UUID|Localize)\[(?:[^[\]]|\[[^\]]*\])*\]/g) ?? [];

/* Formulas -------------------------------------------------------------------------------------------------------- */

/** Works out a number the way Roll does: `ternary(gte(@actor.level,5),2,1)`. */
function calculate(formula, { level, charge }) {
  const expression = formula
    .replaceAll("@actor.level", level)
    .replaceAll(`@actor.system.resources.${CHARGE_KEY}.value`, charge);
  assert.doesNotMatch(expression, /@/, `unknown roll data in ${formula}`);
  return new Function("ternary", "gte", "max", "floor", `return ${expression}`)((test, a, b) => (test ? a : b), (a, b) => a >= b, Math.max, Math.floor);
}

/** The `@Damage` formulas of an item with numbers instead of roll data, in the notation of rules.js. */
function damageOf(id, state) {
  const resolve = (instance) => {
    const flat = /^\(\((.+)\)(d\d+)\+(.+)\)(\[.+\])$/.exec(instance);
    const plain = /^\((.+)\)(d\d+)?(\[.+\])$/.exec(instance);
    if (flat) return `(${calculate(flat[1], state)}${flat[2]} + ${calculate(flat[3], state)})${flat[4]}`;
    if (plain) return `${calculate(plain[1], state)}${plain[2] ?? ""}${plain[3]}`;
    return instance;
  };
  return inline(texts.en[id])
    .filter((text) => text.startsWith("@Damage["))
    .map((text) => text.slice("@Damage[".length, -1).split("|")[0].split(/(?<=\]),/).map(resolve).join(","));
}

function everyState(check) {
  for (let level = 1; level <= 20; level++) {
    for (let charge = 0; charge <= maxCharge(level); charge++) check({ level, charge }, Math.max(1, charge));
  }
}

test("damage on the item cards follows the rules at every level and amount of Charge", () => {
  everyState((state, n) => {
    const { level } = state;
    const expected = (id, spent = n) => damageFormula(id, { level, spent, held: spent, type: "@actor.flags.system.inventor.explode" });
    for (const id of ["explode", "megavolt", "guardian-lion-roar", "deep-freeze"]) {
      assert.equal(damageOf(id, state)[0], expected(id), `${id} at level ${level} with ${n}`);
    }
    assert.equal(damageOf("geobukseon-retaliation", state)[0], expected("geobukseon-retaliation", Math.max(3, n)));
    assert.equal(damageOf("celestial-cacophony", state)[0], expected("celestial-cacophony"));
    assert.equal(damageOf("searing-restoration", state)[0], searingFormula({ level, spent: n, bonus: unstableBonus(n) }));
    assert.equal(damageOf("xidao-sea-mine-drop", state)[0], mineFormula({ level }));
    // Persistent damage of the results of a save, in the order of the text.
    const persistent = (id, outcome, spent = n) => {
      const { formula, damageType } = consequences(id, outcome, { spent, bonus: unstableBonus(spent) }).find(({ op }) => op === "persistent");
      return `${/d/.test(formula) ? `(${formula})` : formula}[persistent,${damageType}]`;
    };
    assert.deepEqual(damageOf("oil-fire", state), ["success", "failure", "criticalFailure"].map((outcome) => persistent("oil-fire", outcome)));
    assert.equal(damageOf("silk-bracelet", state)[0], persistent("silk-bracelet", "failure", Math.max(2, n)));
    assert.equal(damageOf("celestial-cacophony", state)[1], persistent("celestial-cacophony-ground", "failure"));
  });
});

test("the Charge resource has the maximum of every level and starts empty", () => {
  const rule = item("features/overdrive").system.rules.find(({ key }) => key === "SpecialResource");
  assert.equal(rule.slug, CHARGE_SLUG);
  assert.equal(rule.value, 0);
  assert.equal(rule.renew, false);
  for (let level = 1; level <= 20; level++) assert.equal(calculate(rule.max, { level, charge: 0 }), maxCharge(level));
});

test("the manual Silk Bracelet effect has the penalty of the rules", () => {
  const { system } = item("effects/effect-silk-bracelet");
  const rule = system.rules.find(({ key }) => key === "FlatModifier");
  for (let spent = system.badge.min; spent <= system.badge.max; spent++) {
    assert.equal(calculate(rule.value.replaceAll("@item.badge.value", spent), {}), -silkPenalty(spent));
  }
});

/* Content --------------------------------------------------------------------------------------------------------- */

test("the validator finds no problem", () => assert.deepEqual(validate(), []));

test("the class has every official feature, with ours in place of the ones that change", () => {
  const features = Object.values(item("features/inventor").system.items);
  const changed = entries().filter(({ pack }) => pack === "features");
  for (const entry of changed) {
    assert.equal(features.find(({ uuid }) => uuid === entryUuid(entry))?.level, entry.level, entry.id);
    assert.ok(!features.some(({ uuid }) => uuid === officialUuid(entry)), `${entry.id} is not granted twice`);
  }
  assert.equal(features.length, 26);
});

test("actions are granted by the innovation that has them", () => {
  const grants = item("features/overdrive").system.rules.filter(({ key }) => key === "GrantItem");
  const granted = (option) => grants
    .filter(({ predicate }) => predicate.every((term) => term === "self:type:character" || term === option || typeof term === "object"))
    .map(({ uuid }) => entries().find((entry) => entryUuid(entry) === uuid).id);
  assert.deepEqual(granted("feature:armor-innovation"), ["fiddling-movement", "kinetic-maneuver"]);
  assert.deepEqual(granted("feature:weapon-innovation"), ["fiddling-movement", "kinetic-strike"]);
  assert.deepEqual(granted("feature:construct-innovation"), ["fiddling-movement", "command-construct"]);
  assert.deepEqual(granted("feature:light-mortar-innovation"), ["fiddling-movement", "load-light-mortar", "launch-light-mortar"]);
  // PF2e rejects a re-evaluated grant without a predicate, and finds the granted item through the flag.
  assert.ok(grants.every(({ predicate, flag, reevaluateOnUpdate }) => predicate.length && flag && reevaluateOnUpdate));
});

test("items carry what the catalog says", () => {
  for (const { id, name, pack, level, traits, cost } of entries()) {
    const source = item(`${pack}/${id}`);
    assert.equal(source.name, name);
    const { value, rarity = "common" } = source.system.traits; // actions have no rarity
    assert.deepEqual([...value, ...(rarity === "common" ? [] : [rarity])].toSorted(), traits.toSorted(), id);
    if (pack !== "actions") assert.equal(source.system.level.value, level, id);
    assert.equal(source.system.actions.value, Number(cost) || null, id);
  }
  assert.equal(getEntry("explode-feature").official[0], "classfeatures");
});

test("both languages have the same inline links, balanced markup and no em dash", () => {
  for (const [id, english] of Object.entries(texts.en)) {
    const portuguese = texts["pt-BR"][id];
    assert.deepEqual(inline(portuguese).toSorted(), inline(english).toSorted(), id);
    for (const text of [english, portuguese]) {
      assert.doesNotMatch(text, /\u2014/, id);
      for (const [open, close] of ["[]", "{}", "()"]) assert.equal(text.split(open).length, text.split(close).length, `${id}: ${open}${close}`);
      const tags = [];
      for (const [, slash, tag] of text.matchAll(/<(\/?)(\w+)[^>]*>/g)) {
        if (slash) assert.equal(tags.pop(), tag, id);
        else if (!["hr", "br"].includes(tag)) tags.push(tag);
      }
      assert.deepEqual(tags, [], id);
    }
  }
});

test("the link of every Overdrive check says which action it belongs to", () => {
  // Haphazard Repair rolls Crafting to Repair, which is no Overdrive check.
  const expected = new Map(entries().filter(({ overdrive }) => overdrive).map(({ id }) => [id, id]));
  for (const id of ["overdrive", "archetype-overdrive"]) expected.set(id, "overdrive");
  for (const [language, { CLANKERY }] of Object.entries(mergeLanguages().languages)) {
    const marked = new Map();
    for (const [id, text] of Object.entries(CLANKERY.Item)) {
      const links = String(text).match(/@Check\[crafting[^\]]*\]/g) ?? [];
      const options = links.map((link) => /\|options:clankery:overdrive-check,clankery:source:([\w-]+)\]$/.exec(link)?.[1]).filter(Boolean);
      if (options.length) marked.set(id, options.join());
    }
    assert.deepEqual([...marked].sort(), [...expected].sort(), language);
  }
});

test("feats name what the rules ask for, and no more", () => {
  const uncommon = entries().filter(({ traits }) => traits.includes("uncommon")).map(({ id }) => id);
  assert.equal(uncommon.length, 5);
  for (const id of uncommon) {
    assert.match(texts.en[id], /<strong>Access<\/strong>/, id);
    assert.match(texts["pt-BR"][id], /<strong>Acesso<\/strong>/, id);
  }
  // These work with a construct that has the minion trait, so both texts must say what it does.
  for (const { id } of entries().filter(({ minion }) => minion)) {
    assert.match(texts.en[id], /construct/i, id);
    assert.match(texts["pt-BR"][id], /construto/i, id);
  }
  const byInnovation = entries()
    .filter(({ id, pack }) => pack === "feats" && item(`feats/${id}`).system.prerequisites.value.some(({ value }) => value.includes("or weapon innovation")))
    .map(({ id }) => id);
  assert.deepEqual(byInnovation.toSorted(), ["clockwork-celerity", "megaton-strike"]);
});

test("texts use one word for one thing", () => {
  const parts = (lang) => readdirSync(`lang/parts/${lang}`).map((name) => `lang/parts/${lang}/${name}`);
  const check = (files, wrong) => {
    for (const file of files) {
      for (const [pattern, right] of wrong) {
        const [found] = readFileSync(file, "utf8").match(pattern) ?? [];
        assert.equal(found, undefined, `${file}: "${found}" should be "${right}"`);
      }
    }
  };
  const count = [/\b(?:[2-9]|\{\w+\}) Charge\b(?! action)/, "2 Charges"];
  check([...parts("en"), "packs-src/guide/manual-en.json", "README.md", "docs/RULINGS.md", "docs/TRIGGERS.md"], [
    count,
    [/\boverdrive actions?\b/, "Overdrive action"],
  ]);
  check([...parts("pt-BR"), "packs-src/guide/manual-pt-br.json"], [
    count,
    [/[Aa]ç(?:ão|ões) de overdrive\b/, "ação de Overdrive"],
    [/\bcart(?:a|as|ão|ões)\b/i, "card"],
    [/\bflat checks?\b/i, "teste simples"],
    [/\b(?:seu|o|um|do|ao|outro) constructs?\b/, "construto"],
    [/\bmanômetro\b/i, "medidor"],
  ]);
});

/* Build ----------------------------------------------------------------------------------------------------------- */

function temporaryFolder(context) {
  const folder = mkdtempSync(join(tmpdir(), "clankery-"));
  context.after(() => rmSync(folder, { recursive: true }));
  return folder;
}

test("language parts are merged, and duplicate or missing keys are reported", (context) => {
  const root = temporaryFolder(context);
  const write = (lang, name, data) => {
    mkdirSync(join(root, "lang/parts", lang), { recursive: true });
    writeFileSync(join(root, "lang/parts", lang, name), JSON.stringify({ CLANKERY: data }));
  };
  write("en", "a.json", { Area: { one: "1" } });
  write("en", "b.json", { Area: { two: "2" } });
  write("pt-BR", "a.json", { Area: { one: "um" } });
  write("pt-BR", "b.json", { Area: { two: "dois" } });
  assert.deepEqual(mergeLanguages(root), {
    languages: { en: { CLANKERY: { Area: { one: "1", two: "2" } } }, "pt-BR": { CLANKERY: { Area: { one: "um", two: "dois" } } } },
    problems: [],
  });
  write("pt-BR", "b.json", { Area: { one: "outro", three: "tres" } });
  assert.deepEqual(mergeLanguages(root).problems, [
    "lang/parts/pt-BR/b.json: duplicate key CLANKERY.Area.one",
    "en: missing key CLANKERY.Area.three",
    "pt-BR: missing key CLANKERY.Area.two",
  ]);
});

test("the archive holds every file with its path from the root", (context) => {
  const root = temporaryFolder(context);
  mkdirSync(join(root, "sub/deep"), { recursive: true });
  const content = { "a.txt": "short", "sub/deep/b.json": "x".repeat(5000), "sub/empty": "" };
  for (const [path, text] of Object.entries(content)) writeFileSync(join(root, path), text);

  const archive = zip(root);
  const end = archive.length - 22;
  let offset = archive.readUInt32LE(end + 16);
  const found = {};
  for (let i = 0; i < archive.readUInt16LE(end + 10); i++) {
    const length = archive.readUInt16LE(offset + 28);
    const name = archive.toString("utf8", offset + 46, offset + 46 + length);
    const start = archive.readUInt32LE(offset + 42) + 30 + length;
    found[name] = inflateRawSync(archive.subarray(start, start + archive.readUInt32LE(offset + 20))).toString();
    offset += 46 + length;
  }
  assert.deepEqual(found, content);
});

test("module.json names files and folders that the build creates", () => {
  const manifest = readJSON("module.json");
  const folders = readdirSync("packs-src");
  assert.deepEqual(manifest.packs.map(({ path }) => path).toSorted(), folders.map((name) => `packs/clankery-${name}`).toSorted());
  assert.deepEqual(manifest.languages.map(({ path }) => path), ["lang/en.json", "lang/pt-BR.json"]);
  assert.ok(manifest.download.endsWith(`/v${manifest.version}/${manifest.id}-${manifest.version}.zip`));
  const keys = flatten(mergeLanguages().languages.en);
  const { label, description } = manifest.flags[manifest.id]["pf2e-homebrew"].featTraits.overdrive;
  assert.ok(keys.has(label) && keys.has(description));
});

test("the preview page has a stand-in for every Node module of the mock", () => {
  const needed = [...readFileSync("tests/helpers/foundry.js", "utf8").matchAll(/from "(node:\w+)"/g)].map(([, name]) => name);
  const [, map] = readFileSync("tools/preview/index.html", "utf8").match(/<script type="importmap">(.*?)<\/script>/s);
  assert.ok(needed.length);
  assert.deepEqual(needed.filter((name) => !JSON.parse(map).imports[name]), []);
});
