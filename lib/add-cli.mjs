// `skillsets add`: ask for what the arguments do not give, then copy the skills.
import * as p from "@clack/prompts";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { listProviders } from "./commands.mjs";
import { recordInstalled } from "./lock.mjs";
import {
  ADD_USAGE,
  INSTALL_AGENTS,
  canonicalDir,
  conflictMessage,
  findConflicts,
  installSkills,
  keepChosen,
  listSkills,
  parseAddArgs,
  planInstall,
  resolveSkills,
  targetDirs,
} from "./add.mjs";

function exitIfCancelled(value) {
  if (p.isCancel(value)) {
    p.cancel("Cancelled.");
    process.exit(1);
  }
  return value;
}

// Usage and input errors. p.cancel is only for a cancelled prompt.
function fail(message) {
  p.log.error(message);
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

  // Two providers with a skill of the same name: the user keeps one of them. Without a terminal, this is an error.
  const conflicts = findConflicts(skills);
  if (conflicts.length > 0) {
    if (!interactive) fail(conflicts.map(conflictMessage).join("\n"));
    const choices = {};
    for (const { name, providers } of conflicts) {
      choices[name] = exitIfCancelled(
        await p.select({
          message: `${name} is in ${providers.length} skillsets. Choose the one to keep`,
          options: providers.map((provider) => ({ value: provider, label: `${provider}/${name}` })),
        }),
      );
    }
    skills = keepChosen(skills, choices);
  }

  // Ask only when the arguments do not already give the skills and the agents.
  let global = options.global;
  const complete = options.specs.length > 0 && options.agents.length > 0;
  if (!global && interactive && !complete) {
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
    plan = planInstall(skills, targetDirs(agents, { global, cwd }), {
      canonical: options.copy ? undefined : canonicalDir({ global, cwd }),
    });
  } catch (error) {
    fail(error.message);
  }

  // Skills that are already there: replace them with -y or a Yes, else skip only those.
  const existing = plan.filter((item) => item.exists);
  if (existing.length > 0 && !options.yes) {
    const list = existing.map((item) => `  ${show(item.dest, cwd)}`).join("\n");
    const replace =
      interactive &&
      exitIfCancelled(await p.confirm({ message: `Replace ${existing.length} skill(s) that are already there?\n${list}` }));
    if (!replace) {
      p.log.warn(`Skipped ${existing.length} skill(s) that are already there. Add -y to replace them:\n${list}`);
      plan = plan.filter((item) => !item.exists);
    }
  }

  if (plan.length === 0) {
    p.outro("Nothing was installed.");
    return;
  }
  installSkills(plan);
  const line = (item) => {
    const target = show(item.dest, cwd);
    return item.kind === "link"
      ? `${item.provider}/${item.skill} -> ${target} (link to ${show(join(dirname(item.dest), item.link), cwd)})`
      : `${item.provider}/${item.skill} -> ${target}`;
  };
  p.note(plan.map(line).join("\n"), "Installed");

  // Record the skills in the lock file of `skills`, so `npx skills ls` shows them as tracked.
  try {
    const lock = recordInstalled(plan, root, { global, cwd });
    if (lock.names.length > 0 && lock.ok) p.log.info(`Recorded ${lock.names.length} skill(s) in ${show(lock.path, cwd)}`);
    if (!lock.ok) p.log.warn(`${show(lock.path, cwd)} has another version or cannot be read, so it was not changed.`);
  } catch (error) {
    p.log.warn(`Could not write the lock file: ${error.message}`);
  }
  const folders = new Set(plan.map((item) => show(item.dest, cwd).replace(/\/[^/]+$/, ""))).size;
  p.outro(`Installed ${new Set(plan.map((item) => item.skill)).size} skill(s) in ${folders} folder(s).`);
}
