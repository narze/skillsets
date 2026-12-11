// Lock entries for the `skills` CLI (`npx skills ls`, `update`), so the skills from `skillsets add` are "tracked".
// Project: ./skills-lock.json (version 2). Global: ~/.agents/.skill-lock.json (version 3).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const PROJECT_LOCK_VERSION = 2;
const GLOBAL_LOCK_VERSION = 3;

// The hash that git gives to a folder (the "tree" hash). It is what GitHub shows for the skill folder, and
// `skills update` compares it with the upstream folder. Git skips empty folders and the .git folder.
export function gitTreeHash(dir) {
  const sha = (type, body) =>
    createHash("sha1").update(`${type} ${body.length}\0`).update(body).digest();
  const tree = (path) => {
    const entries = [];
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const full = join(path, entry.name);
      if (entry.isSymbolicLink()) {
        entries.push({ name: entry.name, mode: "120000", sha: sha("blob", Buffer.from(readlinkSync(full))) });
      } else if (entry.isDirectory()) {
        const sub = tree(full);
        if (sub) entries.push({ name: entry.name, mode: "40000", sha: sub, dir: true });
      } else if (entry.isFile()) {
        const mode = statSync(full).mode & 0o111 ? "100755" : "100644";
        entries.push({ name: entry.name, mode, sha: sha("blob", readFileSync(full)) });
      }
    }
    if (entries.length === 0) return null;
    // Git sorts the names as bytes, and a folder as if its name ends with "/".
    entries.sort((a, b) => Buffer.compare(Buffer.from(a.name + (a.dir ? "/" : "")), Buffer.from(b.name + (b.dir ? "/" : ""))));
    return sha("tree", Buffer.concat(entries.map((e) => Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), e.sha]))));
  };
  return (tree(dir) ?? sha("tree", Buffer.alloc(0))).toString("hex");
}

// The skills-lock.json that fetch.sh made in a provider folder: { skillName: entry }.
export function providerLockEntries(root, provider) {
  try {
    return JSON.parse(readFileSync(join(root, provider, "skills-lock.json"), "utf8")).skills ?? {};
  } catch {
    return {};
  }
}

// A lock file that is not there is new. One that cannot be read, or has another version, gives null: do not change it.
function readLock(path, version, empty) {
  if (!existsSync(path)) return empty;
  try {
    const lock = JSON.parse(readFileSync(path, "utf8"));
    const ok = lock && typeof lock === "object" && lock.version === version && lock.skills && typeof lock.skills === "object";
    return ok ? lock : null;
  } catch {
    return null;
  }
}

function writeLock(path, lock) {
  const target = existsSync(path) ? realpathSync(path) : path;
  lock.skills = Object.fromEntries(Object.entries(lock.skills).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(lock, null, 2)}\n`);
  renameSync(temp, target);
}

// entries is { skillName: entry } with the entries of the provider lock. Returns false if the lock file was not changed.
export function recordProjectLock(entries, cwd) {
  const path = join(cwd, "skills-lock.json");
  const lock = readLock(path, PROJECT_LOCK_VERSION, { version: PROJECT_LOCK_VERSION, skills: {} });
  if (!lock) return false;
  Object.assign(lock.skills, entries);
  writeLock(path, lock);
  return true;
}

export function globalLockPath(env = process.env, home = homedir()) {
  return env.XDG_STATE_HOME ? join(env.XDG_STATE_HOME, "skills", ".skill-lock.json") : join(home, ".agents", ".skill-lock.json");
}

// items is { skillName: { entry, hash } }: the entry of the provider lock, and gitTreeHash of the skill folder.
export function recordGlobalLock(items, { env = process.env, home = homedir(), now = new Date() } = {}) {
  const path = globalLockPath(env, home);
  const lock = readLock(path, GLOBAL_LOCK_VERSION, { version: GLOBAL_LOCK_VERSION, skills: {}, dismissed: {} });
  if (!lock) return false;
  const stamp = now.toISOString();
  for (const [name, { entry, hash }] of Object.entries(items)) {
    lock.skills[name] = {
      source: entry.source,
      sourceType: entry.sourceType,
      ...(entry.sourceType === "github" && { sourceUrl: `https://github.com/${entry.source}.git` }),
      skillPath: entry.skillPath,
      ...(entry.commit && { commit: entry.commit }),
      skillFolderHash: hash,
      installedAt: lock.skills[name]?.installedAt ?? stamp,
      updatedAt: stamp,
    };
  }
  writeLock(path, lock);
  return true;
}

// Record the skills of an install plan that were copied (not only linked), from the lock of their provider.
// Returns { path, names, ok }. names is empty when no provider lock has the skills. ok is false when the lock file was not changed.
export function recordInstalled(plan, root, { global, cwd, env = process.env, home = homedir(), now = new Date() }) {
  const path = global ? globalLockPath(env, home) : join(cwd, "skills-lock.json");
  const found = {};
  for (const { kind, provider, skill, src } of plan) {
    const entry = kind === "copy" && providerLockEntries(root, provider)[skill];
    if (entry) found[skill] = { entry, src };
  }
  const names = Object.keys(found);
  if (names.length === 0) return { path, names, ok: true };
  const ok = global
    ? recordGlobalLock(Object.fromEntries(names.map((name) => [name, { entry: found[name].entry, hash: gitTreeHash(found[name].src) }])), { env, home, now })
    : recordProjectLock(Object.fromEntries(names.map((name) => [name, found[name].entry])), cwd);
  return { path, names, ok };
}
