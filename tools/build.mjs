/**
 * Builds the module: merges the language parts, compiles the compendiums and writes dist/.
 *   lang/<lang>.json, packs/<name>/     used by Foundry when it runs from this folder
 *   dist/<id>/, dist/<id>-<version>.zip, dist/module.json     the release
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";
import { PACKS } from "../scripts/constants.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const LANGUAGES = ["en", "pt-BR"];
/** What goes into the release. The rest is for development, or is read on GitHub, where its links and pictures work. */
const SHIPPED = ["module.json", "LICENSE", "NOTICE.md", "scripts", "styles", "templates", "lang", "packs", "assets", "triggers"];

const readJSON = (path) => JSON.parse(readFileSync(path, "utf8"));

/* Languages ------------------------------------------------------------------------------------------------------- */

/** `{a: {b: "x"}}` → `Map {"a.b" → "x"}` */
export function flatten(object, prefix = "") {
  const entries = Object.entries(object).flatMap(([key, value]) =>
    typeof value === "object" ? [...flatten(value, `${prefix}${key}.`)] : [[prefix + key, value]]);
  return new Map(entries);
}

function mergeInto(target, source, path, problems) {
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "object" && typeof (target[key] ?? {}) === "object") {
      mergeInto((target[key] ??= {}), value, `${path}${key}.`, problems);
    } else if (key in target) {
      problems.push(`duplicate key ${path}${key}`);
    } else {
      target[key] = value;
    }
  }
}

/**
 * Merges lang/parts/<lang>/*.json.
 * @returns {{languages: Record<string, object>, problems: string[]}} problems: duplicate keys, and keys that only some
 *   of the languages have
 */
export function mergeLanguages(root = ROOT) {
  const problems = [];
  const languages = {};
  for (const lang of LANGUAGES) {
    const folder = join(root, "lang/parts", lang);
    languages[lang] = {};
    for (const file of readdirSync(folder).sort()) {
      const found = [];
      mergeInto(languages[lang], readJSON(join(folder, file)), "", found);
      problems.push(...found.map((problem) => `lang/parts/${lang}/${file}: ${problem}`));
    }
  }
  const keys = Object.fromEntries(LANGUAGES.map((lang) => [lang, flatten(languages[lang])]));
  for (const lang of LANGUAGES) {
    for (const other of LANGUAGES) {
      for (const key of keys[other].keys()) if (!keys[lang].has(key)) problems.push(`${lang}: missing key ${key}`);
    }
  }
  return { languages, problems };
}

/* Zip ------------------------------------------------------------------------------------------------------------- */

const files = (folder, prefix = "") =>
  readdirSync(folder, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => (entry.isDirectory() ? files(join(folder, entry.name), `${prefix}${entry.name}/`) : [prefix + entry.name]));

/** 1 January 1980, the first date a zip can hold. File dates of the build mean nothing to the user. */
const DOS_DATE = 0x21;
const UTF8_NAMES = 0x0800;
const DEFLATE = 8;

/** A plain zip archive with the contents of `folder` at its root. @returns {Buffer} */
export function zip(folder) {
  const names = files(folder);
  const body = [];
  const directory = [];
  let offset = 0;
  for (const path of names) {
    const data = readFileSync(join(folder, path));
    const packed = deflateRawSync(data, { level: 9 });
    const name = Buffer.from(path);
    // These fields are the same in the local header and in the central directory.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(UTF8_NAMES, 2);
    common.writeUInt16LE(DEFLATE, 4);
    common.writeUInt16LE(DOS_DATE, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);

    const central = Buffer.alloc(14);
    central.writeUInt32LE(offset, 10);
    directory.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, central, name);

    const local = [Buffer.from("PK\x03\x04"), common, name, packed];
    body.push(...local);
    offset += local.reduce((sum, part) => sum + part.length, 0);
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, index, end]);
}

/* Build ----------------------------------------------------------------------------------------------------------- */

function buildLanguages() {
  const { languages, problems } = mergeLanguages();
  if (problems.length) throw new Error(`Language files do not match:\n  ${problems.join("\n  ")}`);
  for (const [lang, data] of Object.entries(languages)) {
    writeFileSync(join(ROOT, "lang", `${lang}.json`), `${JSON.stringify(data, null, 2)}\n`);
  }
  console.log(`Merged languages: ${LANGUAGES.join(", ")}`);
}

/** Compiles every folder of packs-src/. Foundry must not have the world open, because it locks the packs. */
async function buildPacks() {
  const { compilePack } = await import("@foundryvtt/foundryvtt-cli");
  for (const [key, name] of Object.entries(PACKS)) {
    const target = join(ROOT, "packs", name);
    rmSync(target, { recursive: true, force: true });
    await compilePack(join(ROOT, "packs-src", key), target, { recursive: true });
    console.log(`Compiled ${name}: ${readdirSync(join(ROOT, "packs-src", key)).length} documents`);
  }
}

function buildRelease() {
  const dist = join(ROOT, "dist");
  rmSync(dist, { recursive: true, force: true });
  const { id, version, esmodules, styles, languages, packs, license } = readJSON(join(ROOT, "module.json"));
  const target = join(dist, id);
  mkdirSync(target, { recursive: true });
  const parts = join(ROOT, "lang/parts");
  for (const name of SHIPPED) cpSync(join(ROOT, name), join(target, name), { recursive: true, filter: (source) => source !== parts });
  const named = [...esmodules, ...styles, ...[...languages, ...packs].map(({ path }) => path), license];
  const missing = named.filter((path) => !existsSync(join(target, path)));
  if (missing.length) throw new Error(`module.json names files that are not in the release: ${missing.join(", ")}`);
  const archive = zip(target);
  writeFileSync(join(dist, `${id}-${version}.zip`), archive);
  cpSync(join(ROOT, "module.json"), join(dist, "module.json"));
  console.log(`Wrote dist/${id}-${version}.zip (${Math.round(archive.length / 1024)} KB, ${files(target).length} files)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  buildLanguages();
  await buildPacks();
  buildRelease();
}
