/**
 * Looks for private data in everything git would publish: tracked and new files, and all that a push of the current
 * branch and of the tags contains, which is every version of every file, every commit and every annotated tag.
 * Prints where each problem is, but never the text itself, because CI logs are public.
 *
 *   node tools/leakcheck.mjs            files and history of the repository in the current folder
 *   node tools/leakcheck.mjs --files    files only
 *   LEAK_TERMS="one,two"                more words to look for, in upper or lower case
 *
 * "blob 1a2b3c4 notes.md:2" is line 2 of a version of notes.md that some commit has. `git log --find-object=1a2b3c4`
 * finds the commits. Deleting the file is not enough then: the history has to be rewritten before a push.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const OWNER = "VelithOzy";
/** Who may sign what. GitHub signs what is merged on its website. */
const PEOPLE = { author: [OWNER], committer: [OWNER, "GitHub"], tagger: [OWNER] };

/** What a push publishes, for git log and rev-list. A new repository has no HEAD yet. */
const PUBLISHED = ["--ignore-missing", "HEAD", "--tags"];

const EMAIL = /[\w.%+-]*\w@(?:[a-z\d-]+\.)+[a-z]{2,}/gi;
const PUBLIC_EMAIL = /@users\.noreply\.github\.com$|^noreply@(?:anthropic|github)\.com$/i;
/** The license of a font names its designer and has to stay as it is. */
const FONTS = "assets/fonts/";

const HOME_FOLDERS = [/\b[a-z]:[\\/]+users[\\/]+[^\\/\s]/i, /\/Users\/\w/, /(?<![\w.])\/home\/\w/];
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY/;
const TOKENS = [
  /\bgh[opsur]_[A-Za-z\d]{30}/,
  /\bgithub_pat_\w{20}/,
  /\bglpat-[\w-]{20}/,
  /\bnpm_[A-Za-z\d]{36}/,
  /\bfvttp_[\w-]{10}/,
  /\bsk-[\w-]{20}/,
  /\bxox[a-z]-[\w-]{10}/,
  /\b(?:AKIA|ASIA)[A-Z\d]{16}/,
  /\bAIza[\w-]{35}/,
  /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\./,
];

/** What one line gives away. */
function problemsIn(line, { path, terms }) {
  const problems = [];
  const emails = path.startsWith(FONTS) ? [] : (line.match(EMAIL) ?? []);
  if (emails.some((email) => !PUBLIC_EMAIL.test(email))) problems.push("e-mail address");
  if (HOME_FOLDERS.some((pattern) => pattern.test(line))) problems.push("path of a home folder");
  if (PRIVATE_KEY.test(line)) problems.push("private key");
  if (TOKENS.some((pattern) => pattern.test(line))) problems.push("access token");
  const lower = line.toLowerCase();
  if (terms.some((term) => lower.includes(term))) problems.push("private term");
  return problems;
}

const scan = (path, text, terms) =>
  text.split("\n").flatMap((line, index) => problemsIn(line, { path, terms }).map((problem) => `${path}:${index + 1}: ${problem}`));

const git = (root, args, input) => execFileSync("git", args, { cwd: root, input, maxBuffer: 2 ** 30 });
/** Runs a git command whose output is a list that ends each entry with a zero byte. */
const gitList = (root, ...args) => git(root, args).toString().split("\0").filter(Boolean);

const scanNames = (paths, terms) =>
  paths.flatMap((path) => problemsIn(path, { path, terms }).map((problem) => `${path}: ${problem} in the file name`));

function scanFiles(root, paths, terms) {
  return paths.flatMap((path) => {
    const file = join(root, path);
    // A deleted file stays in the list until the deletion is staged.
    return statSync(file, { throwIfNoEntry: false })?.isFile() ? scan(path, readFileSync(file, "utf8"), terms) : [];
  });
}

/** Commits, annotated tags and versions of files, each once and with the text that git stores. */
function* publishedObjects(root) {
  const list = git(root, ["rev-list", "--objects", ...PUBLISHED]);
  const data = git(root, ["cat-file", "--batch=%(objecttype) %(objectname) %(objectsize) %(rest)"], list);
  for (let start = 0; start < data.length; ) {
    const header = data.indexOf("\n", start);
    const [type, hash, size, ...name] = data.toString("utf8", start, header).split(" ");
    const end = header + 1 + Number(size);
    if (type !== "tree") yield { type, hash: hash.slice(0, 7), name: name.join(" "), text: data.toString("utf8", header + 1, end) };
    start = end + 1;
  }
}

function scanHistory(root, terms) {
  return [...publishedObjects(root)].flatMap(({ type, hash, name, text }) => {
    if (type === "blob") return scan(name, text, terms).map((leak) => `blob ${hash} ${leak}`);
    const place = type === "tag" ? `tag ${name}` : `commit ${hash}`;
    // The first empty line ends the header and starts the message.
    const message = text.indexOf("\n\n") + 2;
    const people = [...text.slice(0, message).matchAll(/^(author|committer|tagger) (.*) <(.*)>/gm)];
    return [
      ...people.flatMap(([, role, person, email]) => [
        ...(PEOPLE[role].includes(person) ? [] : [`${place}: the ${role} is not ${OWNER}`]),
        ...problemsIn(email, { path: place, terms }).map((problem) => `${place}: ${problem} of the ${role}`),
      ]),
      ...scan(`${place} message`, text.slice(message), terms),
    ];
  });
}

/**
 * @param {string} root top folder of a git repository
 * @param {object} [options]
 * @param {string[]} [options.terms] private words, in any case
 * @param {boolean} [options.commits] also look at the history
 * @returns {string[]} one line for each problem, "file:line: what"
 */
export function findLeaks(root, { terms = [], commits = true } = {}) {
  const words = terms.map((term) => term.trim().toLowerCase()).filter(Boolean);
  const files = [...new Set(gitList(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"))];
  // The history lists every content once, with one of its names. This finds the other names, such as those before a rename.
  const names = commits ? gitList(root, "log", "-z", "-m", "--no-renames", "--name-only", "--format=", ...PUBLISHED) : [];
  return [
    ...scanNames([...new Set([...files, ...names])], words),
    ...scanFiles(root, files, words),
    ...(commits ? scanHistory(root, words) : []),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const leaks = findLeaks(root, { terms: (process.env.LEAK_TERMS ?? "").split(","), commits: !process.argv.includes("--files") });
  for (const leak of leaks) console.error(leak);
  console.log(leaks.length ? `${leaks.length} possible leaks` : "No private data found");
  process.exitCode = leaks.length ? 1 : 0;
}
