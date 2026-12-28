import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { findLeaks } from "../tools/leakcheck.mjs";

const TOOL = fileURLToPath(new URL("../tools/leakcheck.mjs", import.meta.url));
const OWNER = { name: "VelithOzy", email: "1+VelithOzy@users.noreply.github.com" };

// The samples are put together here, so that this file passes the check itself.
const EMAIL = ["someone", "example.org"].join("@");
const TOKEN = `ghp_${"a1".repeat(18)}`;
const HOMES = [
  ["C:", "Users", "someone", "file.txt"].join("\\"),
  ["d:", "users", "someone"].join("\\\\"),
  ["C:", "Users", "someone"].join("/"),
  ["", "c", "Users", "someone"].join("/"),
  ["", "home", "someone"].join("/"),
  ["file://", "home", "someone"].join("/"),
];

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "leakcheck-"));
  git(["init", "--quiet"]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function git(args, { author = OWNER, committer = author } = {}) {
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(root, ".git", "no-config"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: committer.name,
    GIT_COMMITTER_EMAIL: committer.email,
  };
  execFileSync("git", args, { cwd: root, env, stdio: "ignore" });
}

function write(path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function commit(message, people) {
  git(["add", "--all"]);
  git(["commit", "--quiet", "--allow-empty", "--message", message], people);
}

const withoutHash = (leaks) => leaks.map((leak) => leak.replace(/^(commit|blob) [\da-f]+/, "$1"));

test("clean repository, with and without commits", () => {
  write("a.js", "const formula = `2d6+@actor.level`;\n// https://github.com/users/VelithOzy https://example.org/home/page\n");
  assert.deepEqual(findLeaks(root), []);
  commit(`Add a\n\nCo-Authored-By: Claude <${["noreply", "anthropic.com"].join("@")}>`);
  assert.deepEqual(findLeaks(root), []);
});

test("e-mail addresses, except those that hide a person", () => {
  write("a.md", `one\ntwo ${EMAIL}\n${OWNER.email}\n`);
  assert.deepEqual(findLeaks(root), ["a.md:2: e-mail address"]);
});

test("the font license may name its author", () => {
  write("assets/fonts/OFL.txt", `${EMAIL}\n${HOMES[0]}\n`);
  assert.deepEqual(findLeaks(root), ["assets/fonts/OFL.txt:2: path of a home folder"]);
});

for (const home of HOMES) {
  test(`home folder ${home.replace("someone", "<name>")}`, () => {
    write("a.json", `{ "path": "${home}" }`);
    assert.deepEqual(findLeaks(root), ["a.json:1: path of a home folder"]);
  });
}

test("private keys and access tokens", () => {
  write("key.pem", `${"-".repeat(5)}BEGIN OPENSSH PRIVATE KEY${"-".repeat(5)}\n`);
  write("run.sh", `export TOKEN=${TOKEN}\n`);
  assert.deepEqual(findLeaks(root), ["key.pem:1: private key", "run.sh:1: access token"]);
});

test("extra terms, in file names too", () => {
  write("Secret-Plan.md", "nothing\nthe SECRET plan\n");
  assert.deepEqual(findLeaks(root), []);
  assert.deepEqual(findLeaks(root, { terms: [" secret", ""] }), [
    "Secret-Plan.md: private term in the file name",
    "Secret-Plan.md:2: private term",
  ]);
});

test("ignored files are left out, tracked and new files are not", () => {
  write(".gitignore", "dist/\n");
  write("dist/a.txt", EMAIL);
  write("tracked.txt", EMAIL);
  git(["add", "--all"]);
  write("new.txt", EMAIL);
  assert.deepEqual(findLeaks(root).sort(), ["new.txt:1: e-mail address", "tracked.txt:1: e-mail address"]);
  rmSync(join(root, "tracked.txt"));
  assert.deepEqual(findLeaks(root), ["new.txt:1: e-mail address"]);
});

test("a file that only older commits have", () => {
  write("docs/old notes.txt", `fine\n${TOKEN}\n`);
  write("assets/fonts/OFL.txt", EMAIL);
  commit("Add notes");
  assert.deepEqual(withoutHash(findLeaks(root)), ["docs/old notes.txt:2: access token", "blob docs/old notes.txt:2: access token"]);

  rmSync(join(root, "docs"), { recursive: true });
  commit("Remove notes");
  assert.deepEqual(withoutHash(findLeaks(root)), ["blob docs/old notes.txt:2: access token"]);
  assert.deepEqual(findLeaks(root, { commits: false }), []);
});

test("a version of a file that was corrected later", () => {
  write("a.md", `one\n${EMAIL}\n`);
  commit("Add a");
  write("a.md", "one\ntwo\n");
  commit("Correct a");
  assert.deepEqual(withoutHash(findLeaks(root)), ["blob a.md:2: e-mail address"]);
});

test("the old name of a file that was renamed", () => {
  write("Secret-Plan.md", "a plan\n");
  commit("Add a plan");
  git(["mv", "Secret-Plan.md", "plan.md"]);
  commit("Rename");
  assert.deepEqual(findLeaks(root, { terms: ["secret"] }), ["Secret-Plan.md: private term in the file name"]);
  assert.deepEqual(findLeaks(root, { terms: ["secret"], commits: false }), []);
});

test("authors, committers and messages of commits", () => {
  commit(`Fix\n\nSent by ${EMAIL}`);
  assert.deepEqual(withoutHash(findLeaks(root)), ["commit message:3: e-mail address"]);
  assert.deepEqual(findLeaks(root, { commits: false }), []);
});

test("a commit by somebody else", () => {
  const stranger = { name: "Someone", email: EMAIL };
  commit("One", { author: stranger, committer: OWNER });
  commit("Two", { author: OWNER, committer: stranger });
  assert.deepEqual(withoutHash(findLeaks(root)).sort(), [
    "commit: e-mail address of the author",
    "commit: e-mail address of the committer",
    "commit: the author is not VelithOzy",
    "commit: the committer is not VelithOzy",
  ]);
});

test("an annotated tag has a tagger and a message, a light tag has neither", () => {
  commit("One");
  git(["tag", "light"]);
  git(["tag", "--annotate", "v1", "--message", `First\n\nThanks to ${EMAIL}`], { author: { name: "Someone", email: EMAIL } });
  assert.deepEqual(findLeaks(root), [
    "tag v1: the tagger is not VelithOzy",
    "tag v1: e-mail address of the tagger",
    "tag v1 message:3: e-mail address",
  ]);
});

test("tags are published with all of their commits, other branches are not", () => {
  commit("One");
  git(["checkout", "--quiet", "-b", "other"]);
  write("a.txt", EMAIL);
  commit("Two");
  git(["checkout", "--quiet", "-"]);
  assert.deepEqual(findLeaks(root), []);
  git(["tag", "v1", "other"]);
  assert.deepEqual(withoutHash(findLeaks(root)), ["blob a.txt:1: e-mail address"]);
});

test("a merge on the website of GitHub", () => {
  commit("Merge", { author: OWNER, committer: { name: "GitHub", email: ["noreply", "github.com"].join("@") } });
  assert.deepEqual(findLeaks(root), []);
});

test("command line: exit code, place of each problem, and never the text itself", () => {
  const run = (env = {}, ...args) =>
    spawnSync(process.execPath, [TOOL, ...args], { cwd: root, encoding: "utf8", env: { ...process.env, LEAK_TERMS: "", ...env } });

  write("a.md", "a private word\n");
  assert.equal(run().status, 0);

  const found = run({ LEAK_TERMS: "other, Private" });
  assert.equal(found.status, 1);
  assert.equal(found.stderr, "a.md:1: private term\n");

  commit(`Mail ${EMAIL}`);
  const history = run();
  assert.equal(history.status, 1);
  assert.ok(!history.stderr.includes(EMAIL));
  assert.equal(run({}, "--files").status, 0);
});
