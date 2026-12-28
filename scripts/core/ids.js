/** Stable 16 character document ids, so compendium UUIDs are the same in the build tools and at runtime. */
import { MODULE_ID, PACKS } from "../constants.js";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** @param {string} key e.g. "clankery-feats:megavolt" */
export function stableId(key) {
  // Two independent 32-bit FNV-1a style streams, stretched to 16 characters.
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < key.length; i++) {
    a = Math.imul(a ^ key.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b + key.charCodeAt(i), 0x5bd1e995) >>> 0;
    b ^= b >>> 13;
  }
  let id = "";
  for (let i = 0; i < 16; i++) {
    a = Math.imul(a ^ (a >>> 15), 0x2c1b3c6d) >>> 0;
    b = Math.imul(b ^ (b >>> 12), 0x297a2d39) >>> 0;
    a = (a + b + i) >>> 0;
    id += ALPHABET[((a ^ (b >>> 7)) >>> 0) % ALPHABET.length];
  }
  return id;
}

export const packItemId = (pack, slug) => stableId(`${pack}:${slug}`);

/** @param {keyof typeof PACKS} packKey */
export function packUuid(packKey, slug, documentName = "Item") {
  const pack = PACKS[packKey];
  return `Compendium.${MODULE_ID}.${pack}.${documentName}.${packItemId(pack, slug)}`;
}

/** UUID of the compendium item of a catalog entry. */
export const entryUuid = (entry) => packUuid(entry.pack, entry.id);
/** UUID of the official PF2e item it replaces, or null. */
export const officialUuid = (entry) => (entry.official ? `Compendium.pf2e.${entry.official[0]}.Item.${entry.official[1]}` : null);
