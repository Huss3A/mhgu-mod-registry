// Handles "submit a mod" issues.
//   check:   looks at the mod and comments what it found
//   approve: checks again, adds the mod to the registry and closes the issue
//   find:    opens such an issue for each new repo that was made from our
//            template or has the "mhgu-mod" or "mhgu-module" topic
//   look:    lists those repos, and only opens issues for the ones named in REPOS

import { promises as fsp } from "node:fs";
import path from "node:path";

import { parseIssue } from "@github/issue-parser";

import { PROGRAM } from "./assets.ts";
import { inspectContents } from "./contents.ts";
import { ID_PATTERN, normalizeId, readManifest } from "./manifest.ts";
import { getOctokit } from "./octokit.ts";
import {
  readRegistry,
  registryFileName,
  REPO_PATTERN,
  type RegistryEntry,
} from "./registry.ts";
import { downloadAsset, findRelease, readReleaseManifest } from "./release.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const FORM_PATH = path.join(ROOT, ".github/ISSUE_TEMPLATE/submit-mod.yml");
const UPDATE_WORKFLOW = "update-list.yml";
const REPORT_MARK = "<!-- mod-report -->";
const BOT = "github-actions[bot]";
const MOD_TOPIC = "mhgu-mod";
const MODULE_TOPIC = "mhgu-module";
// Must match the sentence that template/.github/scripts/publish.py puts in READMEs.
const TEMPLATE_SENTENCE = "Made with the MHGU mod template";
// Keeps a flood of tagged repos from filling the queue. The rest follow in later runs.
const MAX_FOUND_PER_RUN = 10;

const LABELS = {
  ready: { name: "ready for review", color: "1d76db" },
  problem: { name: "needs a fix", color: "d93f0b" },
  approved: { name: "approved", color: "0e8a16" },
};

// Must match the options in submit-mod.yml.
const CATEGORIES: Record<string, string> = {
  Frameworks: "frameworks",
  Interface: "ui",
  "Quality of life": "qol",
  Gameplay: "gameplay",
  Quests: "quests",
  Weapons: "weapons",
  Monsters: "monsters",
  Palicoes: "follower",
  Textures: "textures",
  Skins: "skins",
  Music: "music",
  "Bug fixes": "bugfixes",
};
const TARGETS: Record<string, string[]> = {
  Both: ["game", "recomp"],
  "PC recomp": ["recomp"],
  "Switch and emulators": ["game"],
};

type Issue = {
  number: number;
  body: string | null;
  user: { login: string };
};

type Report = {
  entry?: RegistryEntry;
  facts: string[];
  errors: string[];
  warnings: string[];
};

function chosen(value: unknown) {
  return Array.isArray(value) ? value.filter((item) => item !== "None") : [];
}

function typed(value: unknown) {
  return typeof value === "string" && value !== "_No response_" ? value.trim() : "";
}

export function parseRepo(value: string) {
  const repo = value
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "")
    .split(/[?#]/)[0]
    .split("/")
    .slice(0, 2)
    .join("/")
    .replace(/\.git$/, "");
  return REPO_PATTERN.test(repo) ? repo : undefined;
}

// Text from a mod or a form, made safe to show in a comment: no markup, links or @mentions.
function quote(value: string) {
  return `\`${value.replace(/[`\r\n]+/g, " ").slice(0, 200) || " "}\``;
}

async function examine(issue: Issue, registry: RegistryEntry[]): Promise<Report> {
  const report: Report = { facts: [], errors: [], warnings: [] };
  const form = parseIssue(issue.body ?? "", await fsp.readFile(FORM_PATH, "utf8"));

  const givenRepo = parseRepo(typed(form.repo));
  if (!givenRepo) {
    report.errors.push("The GitHub link should look like `https://github.com/you/your-mod`.");
    return report;
  }

  let repository;
  try {
    const [owner, repo] = givenRepo.split("/");
    ({ data: repository } = await getOctokit().rest.repos.get({
      owner,
      repo,
      request: { retries: 0 },
    }));
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
    report.errors.push(`Couldn't find ${quote(givenRepo)}. Check the link, and that the repo is public.`);
    return report;
  }
  const repo = repository.full_name;

  const taken = registry.find((entry) => entry.repo.toLowerCase() === repo.toLowerCase());
  const wantedId = normalizeId(typed(form.id));

  try {
    const { release, asset, installers } = await findRelease(repo);
    const { archive } = await downloadAsset(asset);
    const manifest =
      (archive && (await readManifest(archive, wantedId || undefined))) ??
      (await readReleaseManifest(release.assets, wantedId || undefined));
    const topics = repository.topics ?? [];
    const isProgram = PROGRAM.test(asset.name);
    const { programs, isModule, isInstaller } = archive
      ? await inspectContents(archive, asset.name)
      : { programs: [], isModule: !isProgram && topics.includes(MODULE_TOPIC), isInstaller: isProgram };
    const id = manifest?.id ?? (wantedId || repo.toLowerCase());

    if (!ID_PATTERN.test(id)) {
      report.errors.push(`The mod ID ${quote(id)} should look like \`author/mod-name\`.`);
    }
    if (isModule) {
      report.warnings.push("Engine modules run as programs on people's PCs. Only approve it if you trust its creator or have read its code.");
    } else if (topics.includes(MODULE_TOPIC) && !topics.includes(MOD_TOPIC)) {
      report.errors.push(
        `It has the ${quote(MODULE_TOPIC)} topic, but the file isn't an engine module. A module is a folder with a \`.dll\` or \`.so\` of the same name in it, like \`visuals/visuals.dll\`. For a normal mod, use the ${quote(MOD_TOPIC)} topic.`,
      );
    } else if (isInstaller) {
      report.warnings.push("It only comes as an installer, which is a program people run on their PC. Only approve it if you trust its creator or have read its code.");
    } else {
      if (programs.length > 0) {
        report.warnings.push(`It contains a program for PC: ${quote(programs[0])}. Check why a mod needs it.`);
      }
      if (installers.length > 0) {
        report.warnings.push(`The site will also link to its installer, a program people run on their PC: ${quote(installers[0].name)}. Only approve it if you trust its creator.`);
      }
    }
    const ownFiles = typed(form.ownFiles).replace(/\s+/g, " ").slice(0, 100);
    if (isInstaller && !ownFiles) {
      report.warnings.push('Installers often need files from a game people already own. If this one does, edit this issue and fill in "Files people need to own" before approving.');
    }
    if (registry.some((entry) => entry.id === id)) {
      report.errors.push(
        taken?.id === id
          ? "This mod is already listed. New versions show up by themselves."
          : `The mod ID ${quote(id)} is already used by another mod.`,
      );
    } else if (taken) {
      report.warnings.push(`This repo already has another mod listed: ${quote(taken.id)}.`);
    }

    report.facts.push(
      `Mod: ${quote(manifest?.name ?? repository.name)}, version ${quote(manifest?.version ?? release.tag_name)}`,
      `Kind: ${isModule ? "engine module for the PC recomp" : isInstaller ? "installer" : installers.length ? "mod, with an installer as well" : "mod"}`,
      `ID: ${quote(id)}`,
      `Repo: https://github.com/${repo}`,
      `File: ${quote(asset.name)}`,
      ...(ownFiles ? [`Needs people to own: ${quote(ownFiles)}`] : []),
    );
    if (!archive && !isProgram) {
      report.warnings.push("The file is too big to look inside, so check it by hand.");
    } else if (!manifest && !isInstaller) {
      report.warnings.push("There's no `manifest.json` in the file, so mod managers will know less about it.");
    }

    // Only fill in what the manifest leaves out, so later manifest changes still count.
    const category = isModule ? undefined : CATEGORIES[chosen(form.category)[0]];
    const targets = isModule ? [] : TARGETS[chosen(form.targets)[0]] ?? [];
    report.entry = {
      id,
      repo,
      ...(isModule ? { kind: "module" as const } : {}),
      ...(manifest?.name ? {} : { name: repository.name }),
      ...(manifest?.category || !category ? {} : { category }),
      ...(manifest?.targets || !targets.length ? {} : { targets }),
      ...(ownFiles ? { ownFiles } : {}),
    };
    // The form asks for these, but a tagged repo may not say.
    if (!isModule && !manifest?.category && !category) {
      report.warnings.push("It doesn't say which category it belongs to.");
    }
    if (!isModule && !manifest?.targets && !targets.length) {
      report.warnings.push("It doesn't say where it plays, so it will show up for every platform.");
    }
  } catch (error) {
    if ((error as { status?: number }).status) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    report.errors.push(`${quote(reason)}`);
  }

  if (issue.user.login === BOT) {
    report.facts.push(`Found by itself: it was made from our template, or its owner added the ${quote(MOD_TOPIC)} or ${quote(MODULE_TOPIC)} topic`);
  } else if (repository.owner.login.toLowerCase() !== issue.user.login.toLowerCase()) {
    report.warnings.push(
      `Sent by ${quote(issue.user.login)}, but the repo belongs to ${quote(repository.owner.login)}. Make sure its owner agrees.`,
    );
  }
  return report;
}

function describe(report: Report) {
  const list = (title: string, lines: string[]) =>
    lines.length ? `**${title}**\n${lines.map((line) => `- ${line}`).join("\n")}\n` : "";
  return [
    REPORT_MARK,
    report.errors.length
      ? "### Something needs fixing\nEdit this issue, or publish a fixed version and comment `check again`.\n"
      : "### Looks good\nA maintainer will take a look before it's listed.\n",
    list("To fix", report.errors),
    list("Worth checking", report.warnings),
    list("What was found", report.facts),
  ]
    .filter(Boolean)
    .join("\n");
}

function api(issueNumber: number) {
  const [owner, repo] = process.env.GITHUB_REPOSITORY!.split("/");
  const { rest } = getOctokit();
  const here = { owner, repo };
  const thisIssue = { ...here, issue_number: issueNumber };

  return {
    async comment(body: string) {
      const { data: comments } = await rest.issues.listComments({ ...thisIssue, per_page: 100 });
      const previous = comments.find(
        (comment) => comment.user?.login === BOT && comment.body?.includes(REPORT_MARK),
      );
      if (previous) {
        await rest.issues.updateComment({ ...here, comment_id: previous.id, body });
      } else {
        await rest.issues.createComment({ ...thisIssue, body });
      }
    },

    // Also creates the labels the first time, so there is nothing to set up by hand.
    async label(wanted: string, unwanted: string[]) {
      const { data: existing } = await rest.issues.listLabelsForRepo({ ...here, per_page: 100 });
      for (const label of Object.values(LABELS)) {
        if (!existing.some(({ name }) => name === label.name)) {
          await rest.issues.createLabel({ ...here, ...label });
        }
      }
      const { data: current } = await rest.issues.listLabelsOnIssue(thisIssue);
      for (const name of unwanted) {
        if (current.some((label) => label.name === name)) {
          await rest.issues.removeLabel({ ...thisIssue, name });
        }
      }
      await rest.issues.addLabels({ ...thisIssue, labels: [wanted] });
    },

    async addToRegistry(entry: RegistryEntry) {
      await rest.repos.createOrUpdateFileContents({
        ...here,
        path: `registry/${registryFileName(entry.id)}`,
        message: `Add ${entry.id} (#${issueNumber})`,
        content: Buffer.from(`${JSON.stringify(entry, null, 2)}\n`).toString("base64"),
      });
    },

    async finish() {
      await rest.issues.createComment({
        ...thisIssue,
        body: "Approved. It will show up on the site in a few minutes, and new versions will follow by themselves.",
      });
      await rest.issues.update({ ...thisIssue, state: "closed", state_reason: "completed" });
      // Commits made by a workflow don't start other workflows, so ask for the update directly.
      const { data } = await rest.repos.get(here);
      await rest.actions.createWorkflowDispatch({
        ...here,
        workflow_id: UPDATE_WORKFLOW,
        ref: data.default_branch,
      });
    },
  };
}

// Which repo an issue asks to have listed, if any.
function askedRepo(body: string | null | undefined) {
  const link = body?.match(/^### GitHub link\s+(\S+)/m)?.[1];
  return link ? parseRepo(link)?.toLowerCase() : undefined;
}

// When a mod's owner fills in the form too, their answers replace the issue that was opened for them.
async function closeFound(issue: Issue) {
  const wanted = askedRepo(issue.body);
  if (!wanted || issue.user.login.toLowerCase() !== wanted.split("/")[0]) return;
  const { rest, paginate } = getOctokit();
  const [owner, repo] = process.env.GITHUB_REPOSITORY!.split("/");
  const open = await paginate(rest.issues.listForRepo, { owner, repo, state: "open", creator: BOT, per_page: 100 });
  for (const { number, body } of open) {
    if (number === issue.number || askedRepo(body) !== wanted) continue;
    await rest.issues.createComment({ owner, repo, issue_number: number, body: `Replaced by #${issue.number}.` });
    await rest.issues.update({ owner, repo, issue_number: number, state: "closed", state_reason: "not_planned" });
  }
}

// The same text the form would give, so that everything after this works the same way.
function formBody(repo: string) {
  const answers = { "GitHub link": `https://github.com/${repo}`, Category: "", "Plays on": "", "Mod ID": "", "Files people need to own": "" };
  return Object.entries(answers)
    .map(([label, answer]) => `### ${label}\n\n${answer || "_No response_"}`)
    .join("\n\n");
}

async function search(query: string) {
  const octokit = getOctokit();
  return octokit.paginate(octokit.rest.search.repos, {
    q: `${query} archived:false`,
    per_page: 100,
  });
}

// Anyone can copy a sentence, but GitHub itself keeps track of which template a repo came from.
async function isFromTemplate(repoPath: string) {
  const { template } = JSON.parse(await fsp.readFile(path.join(ROOT, "config.json"), "utf8"));
  const [owner, repo] = repoPath.split("/");
  const { data } = await getOctokit().rest.repos.get({ owner, repo });
  return data.template_repository?.full_name.toLowerCase() === template.toLowerCase();
}

// Without "wanted", every new mod is put up for approval. With it, only those are, and the rest are just listed.
async function findNew(registry: RegistryEntry[], wanted?: string[]) {
  const octokit = getOctokit();
  const [owner, repo] = process.env.GITHUB_REPOSITORY!.split("/");
  const tagged = [...(await search(`topic:${MOD_TOPIC}`)), ...(await search(`topic:${MODULE_TOPIC}`))];
  const fromTemplate = await search(`"${TEMPLATE_SENTENCE}" in:readme`);
  const issues = await octokit.paginate(octokit.rest.issues.listForRepo, {
    owner,
    repo,
    state: "all",
    per_page: 100,
  });

  // Closed issues count too, so a mod that was turned down isn't put up again.
  const known = new Set(registry.map((entry) => entry.repo.toLowerCase()));
  for (const issue of issues) {
    const asked = askedRepo(issue.body);
    if (asked) known.add(asked);
  }

  let found = 0;
  const summary: string[] = [];
  const unknown = new Set(wanted);
  const isWanted = (name: string) => {
    if (!wanted) return true;
    const matches = [name, name.split("/")[1], "all"].map((word) => word.toLowerCase());
    for (const match of matches) unknown.delete(match);
    return matches.some((match) => wanted.includes(match));
  };
  const isTagged = new Set(tagged.map((repository) => repository.full_name));
  for (const repository of [...tagged, ...fromTemplate]) {
    const name = repository.full_name;
    if (known.has(name.toLowerCase()) || repository.is_template) continue;
    known.add(name.toLowerCase());
    if (found === MAX_FOUND_PER_RUN) {
      console.log("More are waiting for the next run");
      summary.push("More are waiting for the next run");
      break;
    }
    const putUp = isWanted(name);
    try {
      if (!isTagged.has(name) && !(await isFromTemplate(name))) continue;
      const body = formBody(name);
      const report = await examine({ number: 0, body, user: { login: BOT } }, registry);
      if (report.errors.length > 0) {
        // Often just not released yet, so look again next time instead of opening an issue.
        console.log(`${name} isn't ready:`, report.errors);
        summary.push(`https://github.com/${name}: not ready. ${report.errors.join(" ")}`);
        continue;
      }
      if (!putUp) {
        summary.push(`https://github.com/${name}: ready, not put up`);
        continue;
      }
      const { data: issue } = await octokit.rest.issues.create({
        owner,
        repo,
        title: `[Mod] ${repository.name}`,
        body,
      });
      found++;
      // Issues opened by a workflow don't start the check, so report right away.
      const github = api(issue.number);
      await github.comment(describe(report));
      await github.label(LABELS.ready.name, []);
      console.log(`${name} is up for approval`);
      summary.push(`https://github.com/${name}: put up for approval in #${issue.number}`);
    } catch (error) {
      console.error(`${name} failed:`, error);
      summary.push(`https://github.com/${name}: couldn't be checked`);
      process.exitCode = 1;
    }
  }

  unknown.delete("all");
  for (const name of unknown) {
    summary.push(`${quote(name)}: not among the new mods. It may be listed, asked about before, or misspelled.`);
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = summary.length ? summary.map((line) => `- ${line}`) : ["Nothing new."];
    await fsp.appendFile(process.env.GITHUB_STEP_SUMMARY, `### New mods\n${lines.join("\n")}\n`);
  }
}

async function run() {
  const command = process.argv[2];
  if (!["check", "approve", "find", "look"].includes(command)) {
    throw new Error("Usage: node src/submission.ts <check|approve|find|look>");
  }

  const registry = await readRegistry(
    process.env.REGISTRY_DIRECTORY ?? path.join(ROOT, "registry"),
  );
  if (command === "find") return findNew(registry);
  if (command === "look") {
    const names = (process.env.REPOS ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);
    return findNew(registry, names.map((name) => parseRepo(name)?.toLowerCase() ?? name));
  }

  // The event holds the issue as it was when the label was added, so an edit
  // made right after approval can't swap in a different mod.
  const event = JSON.parse(await fsp.readFile(process.env.GITHUB_EVENT_PATH!, "utf8"));
  const issue: Issue = event.issue;
  const github = api(issue.number);

  const report = await examine(issue, registry);
  await github.comment(describe(report));

  if (report.errors.length > 0 || !report.entry) {
    await github.label(LABELS.problem.name, [LABELS.ready.name, LABELS.approved.name]);
    console.log("Not ready:", report.errors);
    return;
  }
  if (command === "check") {
    // Anything approved before this check may have changed since.
    await github.label(LABELS.ready.name, [LABELS.problem.name, LABELS.approved.name]);
    await closeFound(issue);
    console.log("Ready:", report.entry);
    return;
  }
  await github.addToRegistry(report.entry);
  await github.finish();
  console.log("Added:", report.entry);
}

if (import.meta.main) {
  run().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
