import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALL_AGENTS, canonicalDir, conflictMessage, findConflicts, installSkills, keepChosen, parseAddArgs, listSkills, planInstall, resolveSkills, targetDirs } from "../lib/add.mjs";

const scratch = () => mkdtempSync(join(tmpdir(), "add-test-"));

function makeRoot(dir) {
  const skill = (provider, name, body = name) => {
    mkdirSync(join(dir, provider, ".claude-plugin"), { recursive: true });
    writeFileSync(join(dir, provider, ".claude-plugin", "plugin.json"), "{}");
    mkdirSync(join(dir, provider, ".claude", "skills", name, "refs"), { recursive: true });
    writeFileSync(join(dir, provider, ".claude", "skills", name, "SKILL.md"), body);
    writeFileSync(join(dir, provider, ".claude", "skills", name, "refs", "a.md"), "ref");
  };
  skill("pstack", "tdd", "pstack tdd");
  skill("pstack", "how");
  skill("9arm", "scrutinize");
  skill("mattpocock", "tdd", "mattpocock tdd");
  mkdirSync(join(dir, "pstack", ".claude", "skills", "not-a-skill"));
  return dir;
}

test("listSkills lists the folders with a SKILL.md", () => {
  const root = makeRoot(scratch());
  assert.deepEqual(listSkills(root, "pstack"), ["how", "tdd"]);
});

test("resolveSkills takes a whole provider or one skill", () => {
  const root = makeRoot(scratch());
  assert.deepEqual(
    resolveSkills(root, ["pstack", "9arm/scrutinize"]).map(({ provider, skill }) => `${provider}/${skill}`),
    ["pstack/how", "pstack/tdd", "9arm/scrutinize"],
  );
  assert.equal(resolveSkills(root, ["9arm/scrutinize"])[0].src, join(root, "9arm", ".claude", "skills", "scrutinize"));
});

test("resolveSkills drops repeats", () => {
  const root = makeRoot(scratch());
  assert.equal(resolveSkills(root, ["pstack", "pstack/how"]).length, 2);
});

test("resolveSkills refuses unknown providers and skills", () => {
  const root = makeRoot(scratch());
  assert.throws(() => resolveSkills(root, ["nope"]), /Unknown skillset: nope/);
  assert.throws(() => resolveSkills(root, ["pstack/nope"]), /pstack has no skill nope/);
  assert.throws(() => resolveSkills(root, ["../pstack"]), /Unknown skillset/);
});

test("resolveSkills keeps two skills with the same name, findConflicts lists them", () => {
  const root = makeRoot(scratch());
  const skills = resolveSkills(root, ["pstack", "mattpocock"]);
  assert.equal(skills.length, 3);
  assert.deepEqual(findConflicts(skills), [{ name: "tdd", providers: ["pstack", "mattpocock"] }]);
  assert.deepEqual(findConflicts(resolveSkills(root, ["pstack", "9arm"])), []);
});

test("keepChosen keeps one provider for each conflict and all other skills", () => {
  const root = makeRoot(scratch());
  const skills = resolveSkills(root, ["pstack", "mattpocock"]);
  assert.deepEqual(
    keepChosen(skills, { tdd: "mattpocock" }).map(({ provider, skill }) => `${provider}/${skill}`),
    ["pstack/how", "mattpocock/tdd"],
  );
});

test("conflictMessage tells the user how to choose", () => {
  assert.equal(
    conflictMessage({ name: "tdd", providers: ["pstack", "mattpocock"] }),
    "tdd is in pstack and mattpocock. Choose one, for example mattpocock/tdd",
  );
});

test("targetDirs gives the project folder of each agent, once", () => {
  const dirs = targetDirs(["claude", "codex", "opencode", "cursor", "pi"], { global: false, cwd: "/p", env: {} });
  assert.deepEqual(dirs, ["/p/.claude/skills", "/p/.agents/skills"]);
});

test("targetDirs gives the global folder of each agent", () => {
  const env = { HOME: "/h" };
  const dir = (agent, extra = {}) => targetDirs([agent], { global: true, cwd: "/p", env: { ...env, ...extra }, home: "/h" });
  assert.deepEqual(dir("claude"), ["/h/.claude/skills"]);
  assert.deepEqual(dir("claude", { CLAUDE_CONFIG_DIR: "/c" }), ["/c/skills"]);
  assert.deepEqual(dir("codex"), ["/h/.agents/skills"]);
  assert.deepEqual(dir("pi"), ["/h/.agents/skills"]);
  assert.deepEqual(dir("cursor"), ["/h/.cursor/skills"]);
  assert.deepEqual(dir("opencode"), ["/h/.config/opencode/skills"]);
  assert.deepEqual(dir("opencode", { XDG_CONFIG_HOME: "/x" }), ["/x/opencode/skills"]);
});

test("targetDirs refuses an unknown agent", () => {
  assert.throws(() => targetDirs(["vim"], { global: false, cwd: "/p", env: {} }), /Unknown agent: vim/);
});

test("INSTALL_AGENTS has a value and a label for each agent", () => {
  assert.deepEqual(INSTALL_AGENTS.map((agent) => agent.value), ["claude", "codex", "opencode", "cursor", "pi"]);
});

test("planInstall marks the skills that are already there", () => {
  const dir = scratch();
  const root = makeRoot(join(dir, "root"));
  mkdirSync(join(dir, "dest", "how"), { recursive: true });
  const plan = planInstall(resolveSkills(root, ["pstack"]), [join(dir, "dest")]);
  assert.deepEqual(
    plan.map(({ dest, exists }) => [dest, exists]),
    [
      [join(dir, "dest", "how"), true],
      [join(dir, "dest", "tdd"), false],
    ],
  );
});

test("installSkills copies each skill folder and replaces an old one", () => {
  const dir = scratch();
  const root = makeRoot(join(dir, "root"));
  mkdirSync(join(dir, "dest", "how"), { recursive: true });
  writeFileSync(join(dir, "dest", "how", "old.md"), "old");
  writeFileSync(join(dir, "dest", "keep.md"), "keep");
  installSkills(planInstall(resolveSkills(root, ["pstack"]), [join(dir, "dest")]));
  assert.equal(readFileSync(join(dir, "dest", "tdd", "SKILL.md"), "utf8"), "pstack tdd");
  assert.equal(readFileSync(join(dir, "dest", "how", "refs", "a.md"), "utf8"), "ref");
  assert.equal(existsSync(join(dir, "dest", "how", "old.md")), false);
  assert.equal(existsSync(join(dir, "dest", "keep.md")), true);
});

test("parseAddArgs reads skills, scope, agents and --yes", () => {
  assert.deepEqual(parseAddArgs(["pstack", "9arm/scrutinize", "-g", "-a", "claude", "--agent", "codex,pi", "-y"]), {
    specs: ["pstack", "9arm/scrutinize"],
    global: true,
    agents: ["claude", "codex", "pi"],
    yes: true,
    copy: false,
    help: false,
  });
  assert.deepEqual(parseAddArgs([]), { specs: [], global: false, agents: [], yes: false, copy: false, help: false });
  assert.equal(parseAddArgs(["--copy"]).copy, true);
});

test("parseAddArgs refuses an unknown option", () => {
  assert.throws(() => parseAddArgs(["--nope"]), /--nope/);
});

test("resolveSkills reads a trailing slash as the whole provider", () => {
  const root = makeRoot(scratch());
  assert.deepEqual(resolveSkills(root, ["9arm/"]).map(({ skill }) => skill), ["scrutinize"]);
});

test("parseAddArgs lowercases agent names", () => {
  assert.deepEqual(parseAddArgs(["-a", "Claude,CODEX"]).agents, ["claude", "codex"]);
});

test("canonicalDir is the .agents/skills folder of the project or the user", () => {
  assert.equal(canonicalDir({ global: false, cwd: "/p", home: "/h" }), "/p/.agents/skills");
  assert.equal(canonicalDir({ global: true, cwd: "/p", home: "/h" }), "/h/.agents/skills");
});

test("planInstall with a canonical folder copies there once and links the other folders", () => {
  const dir = scratch();
  const root = makeRoot(join(dir, "root"));
  const canonical = join(dir, ".agents", "skills");
  const claude = join(dir, ".claude", "skills");
  const plan = planInstall(resolveSkills(root, ["9arm"]), [claude, canonical], { canonical });
  assert.deepEqual(
    plan.map(({ kind, dest, link }) => [kind, dest, link]),
    [
      ["copy", join(canonical, "scrutinize"), undefined],
      ["link", join(claude, "scrutinize"), join("..", "..", ".agents", "skills", "scrutinize")],
    ],
  );
});

test("planInstall with a canonical folder makes the copy even when no agent uses that folder", () => {
  const dir = scratch();
  const root = makeRoot(join(dir, "root"));
  const canonical = join(dir, ".agents", "skills");
  const plan = planInstall(resolveSkills(root, ["9arm"]), [join(dir, ".claude", "skills")], { canonical });
  assert.deepEqual(plan.map(({ kind }) => kind), ["copy", "link"]);
});

test("planInstall with only the canonical folder makes no link", () => {
  const dir = scratch();
  const root = makeRoot(join(dir, "root"));
  const canonical = join(dir, ".agents", "skills");
  assert.deepEqual(planInstall(resolveSkills(root, ["9arm"]), [canonical], { canonical }).map(({ kind }) => kind), ["copy"]);
});

test("planInstall without a canonical folder copies into every folder", () => {
  const dir = scratch();
  const root = makeRoot(join(dir, "root"));
  const plan = planInstall(resolveSkills(root, ["9arm"]), [join(dir, "a"), join(dir, "b")]);
  assert.deepEqual(plan.map(({ kind }) => kind), ["copy", "copy"]);
});

test("planInstall counts a broken link as already there", () => {
  const dir = scratch();
  const root = makeRoot(join(dir, "root"));
  mkdirSync(join(dir, "dest"), { recursive: true });
  symlinkSync(join(dir, "missing"), join(dir, "dest", "scrutinize"));
  assert.equal(planInstall(resolveSkills(root, ["9arm"]), [join(dir, "dest")])[0].exists, true);
});

test("installSkills makes a relative link to the copy, and replaces an old link", () => {
  const dir = scratch();
  const root = makeRoot(join(dir, "root"));
  const canonical = join(dir, ".agents", "skills");
  const claude = join(dir, ".claude", "skills");
  mkdirSync(claude, { recursive: true });
  symlinkSync(join(dir, "elsewhere"), join(claude, "scrutinize"));
  installSkills(planInstall(resolveSkills(root, ["9arm"]), [claude], { canonical }));
  assert.equal(lstatSync(join(claude, "scrutinize")).isSymbolicLink(), true);
  assert.equal(readlinkSync(join(claude, "scrutinize")), join("..", "..", ".agents", "skills", "scrutinize"));
  assert.equal(readFileSync(join(claude, "scrutinize", "SKILL.md"), "utf8"), "scrutinize");
  assert.equal(lstatSync(join(canonical, "scrutinize")).isSymbolicLink(), false);
});

test("installSkills replaces a copy in the canonical folder and keeps the links working", () => {
  const dir = scratch();
  const root = makeRoot(join(dir, "root"));
  const canonical = join(dir, ".agents", "skills");
  const claude = join(dir, ".claude", "skills");
  const run = () => installSkills(planInstall(resolveSkills(root, ["9arm"]), [claude], { canonical }));
  run();
  writeFileSync(join(canonical, "scrutinize", "old.md"), "old");
  run();
  assert.equal(existsSync(join(claude, "scrutinize", "old.md")), false);
  assert.equal(readFileSync(join(claude, "scrutinize", "SKILL.md"), "utf8"), "scrutinize");
});
