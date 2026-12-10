// `skillsets add`: ask for what the arguments do not give, then copy the skills.
import * as p from "@clack/prompts";
import { homedir } from "node:os";
import { relative } from "node:path";
import { listProviders } from "./commands.mjs";
import { ADD_USAGE, INSTALL_AGENTS, installSkills, listSkills, parseAddArgs, planInstall, resolveSkills, targetDirs } from "./add.mjs";

function exitIfCancelled(value) {
  if (p.isCancel(value)) {
    p.cancel("Cancelled.");
    process.exit(1);
  }
  return value;
}

function fail(message) {
  p.cancel(message);
  process.exit(1);
}

const tilde = (path) => (path.startsWith(homedir()) ? path.replace(homedir(), "~") : path);
const show = (path, cwd) => (path.startsWith(`${cwd}/`) ? `./${relative(cwd, path)}` : tilde(path));

// root is the folder with the provider folders. The skills are copied, so a temporary npx folder is fine.
export async function runAdd(args, root, { cwd = process.cwd() } = {}) {
  let options;
  try {
    options = parseAddArgs(args);
  } catch (error) {
    console.error(`${error.message}\n\n${ADD_USAGE}`);
    process.exit(1);
  }
  if (options.help) {
    console.log(ADD_USAGE);
    process.exit(0);
  }

  const interactive = process.stdin.isTTY && process.stdout.isTTY && !options.yes;
  p.intro("skillsets add");

  let specs = options.specs;
  if (specs.length === 0) {
    if (!interactive) fail(`Give the skillsets to install.\n\n${ADD_USAGE}`);
    const providers = exitIfCancelled(
      await p.multiselect({
        message: "Choose skillsets (space to select, enter to confirm)",
        options: listProviders(root).map((name) => ({ value: name, label: name })),
        required: true,
      }),
    );
    const all = providers.flatMap((provider) => listSkills(root, provider).map((skill) => `${provider}/${skill}`));
    specs = exitIfCancelled(
      await p.multiselect({
        message: "Choose skills (space to select, enter to confirm)",
        options: all.map((spec) => ({ value: spec, label: spec })),
        initialValues: all,
        required: true,
      }),
    );
  }

  let skills;
  try {
    skills = resolveSkills(root, specs);
  } catch (error) {
    fail(error.message);
  }

  let global = options.global;
  if (!global && interactive) {
    global = exitIfCancelled(
      await p.select({
        message: "Install where?",
        options: [
          { value: false, label: "This project", hint: tilde(cwd) },
          { value: true, label: "Global", hint: "for your user, in all projects" },
        ],
      }),
    );
  }

  let agents = options.agents;
  if (agents.length === 0) {
    if (!interactive) fail(`Give the agents with -a.\n\n${ADD_USAGE}`);
    agents = exitIfCancelled(
      await p.multiselect({
        message: "Choose agents (space to select, enter to confirm)",
        options: INSTALL_AGENTS.map(({ value, label, project }) => ({
          value,
          label,
          hint: global ? undefined : project,
        })),
        initialValues: ["claude"],
        required: true,
      }),
    );
  }

  let plan;
  try {
    plan = planInstall(skills, targetDirs(agents, { global, cwd }));
  } catch (error) {
    fail(error.message);
  }

  const existing = plan.filter((item) => item.exists);
  if (existing.length > 0 && !options.yes) {
    const list = existing.map((item) => `  ${show(item.dest, cwd)}`).join("\n");
    if (!interactive) fail(`These skills are already there. Add -y to replace them:\n${list}`);
    const replace = exitIfCancelled(await p.confirm({ message: `Replace ${existing.length} skill(s) that are already there?\n${list}` }));
    if (!replace) fail("Nothing was installed.");
  }

  installSkills(plan);
  p.note(plan.map((item) => `${item.provider}/${item.skill} -> ${show(item.dest, cwd)}`).join("\n"), "Installed");
  p.outro(`Installed ${skills.length} skill(s) in ${new Set(plan.map((item) => show(item.dest, cwd).replace(/\/[^/]+$/, ""))).size} folder(s).`);
}
