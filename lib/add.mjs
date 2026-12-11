// Copy skills into the skills folder of an agent, in a project or for the user (like `npx skills add`).
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { listProviders } from "./commands.mjs";

// The same folders that `npx skills add` uses for these agents.
export const INSTALL_AGENTS = [
  {
    value: "claude",
    label: "Claude Code",
    project: ".claude/skills",
    global: (env, home) => join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "skills"),
  },
  { value: "codex", label: "Codex", project: ".agents/skills", global: (env, home) => join(home, ".agents", "skills") },
  {
    value: "opencode",
    label: "OpenCode",
    project: ".agents/skills",
    global: (env, home) => join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode", "skills"),
  },
  { value: "cursor", label: "Cursor", project: ".agents/skills", global: (env, home) => join(home, ".cursor", "skills") },
  { value: "pi", label: "Pi", project: ".agents/skills", global: (env, home) => join(home, ".agents", "skills") },
];

export const ADD_USAGE = `Usage: skillsets add [<skillset>[/<skill>]...] [-g] [-a <agent>]... [-y]

Copy skills into .agents/skills, and link them from the skills folder of each agent that uses another
folder. Without skillsets, choose them in a list.

  -g, --global   Install for your user, not in this project
  -a, --agent    Agent to install for (more than one: repeat it, or separate with ","):
                 ${INSTALL_AGENTS.map((agent) => agent.value).join(", ")}
      --copy     Copy the skills into the folder of each agent, with no links
  -y, --yes      Ask nothing: project folder unless -g, and replace skills that are already there

Examples:
  npx narze/skillsets add pstack 9arm/scrutinize -a claude
  npx narze/skillsets add mattpocock/tdd -g -a codex,opencode`;

// The arguments after "add". Throws for an unknown option.
export function parseAddArgs(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      global: { type: "boolean", short: "g", default: false },
      agent: { type: "string", short: "a", multiple: true, default: [] },
      yes: { type: "boolean", short: "y", default: false },
      copy: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  return {
    specs: positionals,
    global: values.global,
    agents: values.agent.flatMap((value) => value.split(",")).map((value) => value.trim().toLowerCase()).filter(Boolean),
    yes: values.yes,
    copy: values.copy,
    help: values.help,
  };
}

const skillsDir = (root, provider) => join(root, provider, ".claude", "skills");

// The skill folders (the ones with a SKILL.md) of a provider.
export function listSkills(root, provider) {
  const dir = skillsDir(root, provider);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "SKILL.md")))
    .map((entry) => entry.name)
    .sort();
}

// "provider" takes all skills of a provider, "provider/skill" takes one.
// Returns [{ provider, skill, src }] without repeats. Two providers can have a skill with the same name: see findConflicts.
// Throws for an unknown name.
export function resolveSkills(root, specs) {
  const providers = listProviders(root);
  const chosen = new Map();
  for (const spec of specs) {
    const [provider, skill, ...rest] = spec.replace(/\/+$/, "").split("/");
    if (!providers.includes(provider) || rest.length > 0) {
      throw new Error(`Unknown skillset: ${spec}. Skillsets: ${providers.join(", ")}`);
    }
    const skills = listSkills(root, provider);
    if (skill !== undefined && !skills.includes(skill)) throw new Error(`${provider} has no skill ${skill}`);
    for (const name of skill === undefined ? skills : [skill]) {
      chosen.set(`${provider}/${name}`, { provider, skill: name, src: join(skillsDir(root, provider), name) });
    }
  }
  return [...chosen.values()];
}

// The skill names that more than one provider has: [{ name, providers }]. Only one of them can be installed.
export function findConflicts(skills) {
  const byName = new Map();
  for (const { provider, skill } of skills) byName.set(skill, [...(byName.get(skill) ?? []), provider]);
  return [...byName]
    .filter(([, providers]) => providers.length > 1)
    .map(([name, providers]) => ({ name, providers }));
}

export function conflictMessage({ name, providers }) {
  const list = `${providers.slice(0, -1).join(", ")} and ${providers.at(-1)}`;
  return `${name} is in ${list}. Choose one, for example ${providers.at(-1)}/${name}`;
}

// choices is { skillName: provider }. Drops the other providers of each skill in it.
export function keepChosen(skills, choices) {
  return skills.filter(({ provider, skill }) => !(skill in choices) || choices[skill] === provider);
}

// The skills folder of each agent, in cwd or (global) for the user. Agents that share a folder give it once.
export function targetDirs(agents, { global, cwd, env = process.env, home = homedir() }) {
  const dirs = agents.map((value) => {
    const agent = INSTALL_AGENTS.find((item) => item.value === value);
    if (!agent) throw new Error(`Unknown agent: ${value}. Agents: ${INSTALL_AGENTS.map((item) => item.value).join(", ")}`);
    return global ? agent.global(env, home) : join(cwd, agent.project);
  });
  return [...new Set(dirs)];
}

// The folder with the real copies when the agent folders get links. It is the folder of Codex, OpenCode and Pi in a project.
export function canonicalDir({ global, cwd, home = homedir() }) {
  return join(global ? home : cwd, ".agents", "skills");
}

// The items to install, for each skill and folder: { kind: "copy" | "link", dest, link, exists }.
// With canonical, the skill is copied there once and every other folder gets a relative link to that copy.
// Without it, every folder gets a copy. exists is true when the item replaces something (a broken link too).
export function planInstall(skills, dirs, { canonical } = {}) {
  const exists = (dest) => {
    try {
      lstatSync(dest);
      return true;
    } catch {
      return false;
    }
  };
  const copyDirs = canonical ? [canonical] : dirs;
  const linkDirs = canonical ? dirs.filter((dir) => dir !== canonical) : [];
  const items = (list, kind) =>
    list.flatMap((dir) =>
      skills.map(({ provider, skill, src }) => {
        const dest = join(dir, skill);
        const link = kind === "link" ? relative(dirname(dest), join(canonical, skill)) : undefined;
        return { kind, provider, skill, src, dest, link, exists: exists(dest) };
      }),
    );
  return [...items(copyDirs, "copy"), ...items(linkDirs, "link")];
}

// Replace each destination with a copy of the skill, or a link to the copy, so files removed from the skill are gone.
// A link that cannot be made (for example on Windows without the right) becomes a copy.
export function installSkills(plan) {
  for (const { kind, src, dest, link } of plan) {
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dirname(dest), { recursive: true });
    if (kind === "link") {
      try {
        symlinkSync(link, dest, "dir");
        continue;
      } catch {
        // fall through to a copy
      }
    }
    cpSync(src, dest, { recursive: true });
  }
}
