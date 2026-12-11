// Copy skills into the skills folder of an agent, in a project or for the user (like `npx skills add`).
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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

Copy skills into the skills folder of an agent. Without skillsets, choose them in a list.

  -g, --global   Install for your user, not in this project
  -a, --agent    Agent to install for (more than one: repeat it, or separate with ","):
                 ${INSTALL_AGENTS.map((agent) => agent.value).join(", ")}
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
      help: { type: "boolean", short: "h", default: false },
    },
  });
  return {
    specs: positionals,
    global: values.global,
    agents: values.agent.flatMap((value) => value.split(",")).map((value) => value.trim().toLowerCase()).filter(Boolean),
    yes: values.yes,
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

// One copy for each skill and folder. exists is true when the copy replaces a folder.
export function planInstall(skills, dirs) {
  return dirs.flatMap((dir) =>
    skills.map(({ provider, skill, src }) => {
      const dest = join(dir, skill);
      return { provider, skill, src, dest, exists: existsSync(dest) };
    }),
  );
}

// Replace each destination folder with a copy of the skill, so files removed from the skill are gone.
export function installSkills(plan) {
  for (const { src, dest } of plan) {
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(join(dest, ".."), { recursive: true });
    cpSync(src, dest, { recursive: true });
  }
}
