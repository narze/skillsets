import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitTreeHash, globalLockPath, providerLockEntries, recordGlobalLock, recordInstalled, recordProjectLock } from "../lib/lock.mjs";

const scratch = () => mkdtempSync(join(tmpdir(), "lock-test-"));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const entry = (skillPath = "skills/tdd/SKILL.md") => ({
  commit: "c0ffee",
  computedHash: "abc",
  skillPath,
  source: "mattpocock/skills",
  sourceType: "github",
});

test("gitTreeHash gives the same hash as git", () => {
  const dir = scratch();
  mkdirSync(join(dir, "skill", "refs", "deep"), { recursive: true });
  mkdirSync(join(dir, "skill", "empty"));
  writeFileSync(join(dir, "skill", "SKILL.md"), "hello\n");
  writeFileSync(join(dir, "skill", "a.txt"), "a");
  writeFileSync(join(dir, "skill", "a-b"), "dash sorts before dir a/ but after a.txt?");
  writeFileSync(join(dir, "skill", "refs", "deep", "x.md"), "x");
  writeFileSync(join(dir, "skill", "run.sh"), "#!/bin/sh\n");
  chmodSync(join(dir, "skill", "run.sh"), 0o755);
  symlinkSync("SKILL.md", join(dir, "skill", "link"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "x");
  assert.equal(gitTreeHash(join(dir, "skill")), git("rev-parse", "HEAD:skill"));
});

test("providerLockEntries reads the lock of a provider folder, and gives {} when there is none", () => {
  const root = scratch();
  mkdirSync(join(root, "pstack"));
  writeFileSync(join(root, "pstack", "skills-lock.json"), JSON.stringify({ version: 2, skills: { tdd: entry() } }));
  assert.deepEqual(providerLockEntries(root, "pstack"), { tdd: entry() });
  assert.deepEqual(providerLockEntries(root, "nope"), {});
});

test("recordProjectLock makes skills-lock.json (version 2) and keeps other skills", () => {
  const cwd = scratch();
  assert.equal(recordProjectLock({ tdd: entry() }, cwd), true);
  assert.deepEqual(read(join(cwd, "skills-lock.json")), { version: 2, skills: { tdd: entry() } });
  recordProjectLock({ how: entry("skills/how/SKILL.md") }, cwd);
  assert.deepEqual(Object.keys(read(join(cwd, "skills-lock.json")).skills).sort(), ["how", "tdd"]);
});

test("recordProjectLock does not change a lock file that it cannot read", () => {
  const cwd = scratch();
  writeFileSync(join(cwd, "skills-lock.json"), JSON.stringify({ version: 9, skills: {} }));
  assert.equal(recordProjectLock({ tdd: entry() }, cwd), false);
  assert.equal(read(join(cwd, "skills-lock.json")).version, 9);
  writeFileSync(join(cwd, "skills-lock.json"), "{ nope");
  assert.equal(recordProjectLock({ tdd: entry() }, cwd), false);
  assert.equal(readFileSync(join(cwd, "skills-lock.json"), "utf8"), "{ nope");
});

test("globalLockPath is ~/.agents/.skill-lock.json, or in XDG_STATE_HOME", () => {
  assert.equal(globalLockPath({}, "/h"), "/h/.agents/.skill-lock.json");
  assert.equal(globalLockPath({ XDG_STATE_HOME: "/x" }, "/h"), "/x/skills/.skill-lock.json");
});

test("recordGlobalLock writes the fields that `skills` needs, and keeps other skills and installedAt", () => {
  const home = scratch();
  const path = globalLockPath({}, home);
  mkdirSync(join(home, ".agents"));
  writeFileSync(
    path,
    JSON.stringify({
      version: 3,
      dismissed: { findSkillsPrompt: true },
      skills: { tdd: { ...entry(), skillFolderHash: "old", installedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }, other: { source: "a/b" } },
    }),
  );
  const now = new Date("2026-12-11T00:00:00.000Z");
  assert.equal(recordGlobalLock({ tdd: { entry: entry(), hash: "f".repeat(40) } }, { env: {}, home, now }), true);
  const lock = read(path);
  assert.deepEqual(lock.dismissed, { findSkillsPrompt: true });
  assert.deepEqual(lock.skills.other, { source: "a/b" });
  assert.deepEqual(lock.skills.tdd, {
    source: "mattpocock/skills",
    sourceType: "github",
    sourceUrl: "https://github.com/mattpocock/skills.git",
    skillPath: "skills/tdd/SKILL.md",
    commit: "c0ffee",
    skillFolderHash: "f".repeat(40),
    installedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-12-11T00:00:00.000Z",
  });
});

test("recordGlobalLock makes the lock file and its folder", () => {
  const home = scratch();
  const now = new Date("2026-12-11T00:00:00.000Z");
  assert.equal(recordGlobalLock({ tdd: { entry: entry(), hash: "f".repeat(40) } }, { env: {}, home, now }), true);
  const lock = read(globalLockPath({}, home));
  assert.equal(lock.version, 3);
  assert.equal(lock.skills.tdd.installedAt, "2026-12-11T00:00:00.000Z");
});

test("recordGlobalLock does not change a lock file that it cannot read", () => {
  const home = scratch();
  const path = globalLockPath({}, home);
  mkdirSync(join(home, ".agents"));
  writeFileSync(path, JSON.stringify({ version: 4, skills: {} }));
  assert.equal(recordGlobalLock({ tdd: { entry: entry(), hash: "f".repeat(40) } }, { env: {}, home }), false);
  assert.equal(read(path).version, 4);
});

test("recordInstalled records the copied skills that the provider lock knows, in the project or global lock", () => {
  const root = scratch();
  mkdirSync(join(root, "pstack", ".claude", "skills", "tdd"), { recursive: true });
  writeFileSync(join(root, "pstack", ".claude", "skills", "tdd", "SKILL.md"), "tdd");
  writeFileSync(join(root, "pstack", "skills-lock.json"), JSON.stringify({ version: 2, skills: { tdd: entry() } }));
  const src = join(root, "pstack", ".claude", "skills", "tdd");
  const plan = [
    { kind: "copy", provider: "pstack", skill: "tdd", src },
    { kind: "link", provider: "pstack", skill: "tdd", src },
    { kind: "copy", provider: "pstack", skill: "unknown", src },
  ];
  const cwd = scratch();
  assert.deepEqual(recordInstalled(plan, root, { global: false, cwd }), { path: join(cwd, "skills-lock.json"), names: ["tdd"], ok: true });
  assert.deepEqual(read(join(cwd, "skills-lock.json")).skills, { tdd: entry() });
  const home = scratch();
  const result = recordInstalled(plan, root, { global: true, cwd, env: {}, home });
  assert.deepEqual([result.path, result.names, result.ok], [globalLockPath({}, home), ["tdd"], true]);
  assert.equal(read(result.path).skills.tdd.skillFolderHash, gitTreeHash(src));
  assert.deepEqual(recordInstalled([{ kind: "link", provider: "pstack", skill: "tdd", src }], root, { global: false, cwd: scratch() }).names, []);
});
