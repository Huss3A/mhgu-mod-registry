// Builds mods.json, the list of MHGU mods that dreamSort and a website can read.
// Each file in the registry folder points at one mod's GitHub repo.

import { promises as fsp } from "node:fs";
import path from "node:path";

import { parseRequiredArgs } from "./args.ts";
import { getOctokit, rateLimitReached } from "./octokit.ts";
import { readRegistry, type RegistryEntry } from "./registry.ts";
import { downloadAsset, findRelease, githubDigest, type Asset } from "./release.ts";
import { collectPictures, removeUnused, type Pictures } from "./pictures.ts";
import { normalizeId, readManifest, type Manifest } from "./manifest.ts";

const SCHEMA_VERSION = 1;
const PARALLEL_MODS = 4;
// Raise this when release files should be read again.
const CACHE_VERSION = 2;

type ListEntry = {
  id: string;
  name: string;
  authors: string[];
  description: string;
  version: string;
  category: string;
  targets: string[];
  requires: Record<string, unknown>;
  conflicts: Record<string, unknown>;
  load: { after: string[]; before: string[] };
  hasManifest: boolean;
  owner: string;
  repo: string;
  tag: string;
  asset: string;
  download: string;
  sha256: string;
  size: number;
  downloadCount: number;
  releasedAt: string;
  gamebanana?: string;
  pictures: string[];
};

// What was read from a release file, so an unchanged file is never downloaded twice.
type Inspected = {
  manifest?: Manifest;
  description?: string;
  note?: string;
};
type Cache = Record<string, Inspected>;

const cacheKey = (id: string, sha256: string) => `${id}@${sha256}@${CACHE_VERSION}`;

async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fsp.readFile(filePath, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

async function inspect(
  entry: RegistryEntry,
  asset: Asset,
  archive: Buffer | undefined,
): Promise<Inspected> {
  const manifest = archive ? await readManifest(archive, entry.id) : undefined;
  const [owner, repo] = entry.repo.split("/");

  let description: string | undefined;
  if (!manifest?.description) {
    const { data } = await getOctokit().rest.repos.get({ owner, repo });
    description = data.description ?? undefined;
  }

  let note: string | undefined;
  if (!archive) {
    note = `${asset.name} is too big to check, so its manifest wasn't read`;
  } else if (!manifest) {
    note = `${asset.name} has no manifest`;
  }

  return { manifest, description, note };
}

async function buildEntry(
  entry: RegistryEntry,
  cache: Cache,
  nextCache: Cache,
  pictures: Record<string, Pictures>,
  outputDirectory: string,
) {
  const [owner, repo] = entry.repo.split("/");
  const { release, releases, asset } = await findRelease(entry.repo, entry.asset);

  let archive: Buffer | undefined;
  let sha256 = githubDigest(asset);
  let inspected = sha256 ? cache[cacheKey(entry.id, sha256)] : undefined;

  if (!inspected) {
    ({ archive, sha256 } = await downloadAsset(asset));
    inspected = await inspect(entry, asset, archive);
  }
  nextCache[cacheKey(entry.id, sha256!)] = inspected;

  // Pictures can change without a new release. Trouble with them never holds back the mod.
  try {
    pictures[entry.id] = await collectPictures(entry.id, entry.repo, pictures[entry.id], outputDirectory);
  } catch (error) {
    console.warn(`${entry.id}: kept its old pictures (${error})`);
  }

  const { manifest } = inspected;
  const listEntry: ListEntry = {
    id: entry.id,
    name: entry.name ?? manifest?.name ?? repo,
    authors: manifest?.authors ?? [owner],
    description: manifest?.description ?? inspected.description ?? "",
    version: manifest?.version ?? release.tag_name.replace(/^v(?=\d)/i, ""),
    category: entry.category ?? manifest?.category ?? "",
    // Only the PC recomp can load engine modules.
    targets: entry.kind === "module" ? ["recomp"] : (entry.targets ?? manifest?.targets ?? []),
    requires: manifest?.requires ?? {},
    conflicts: manifest?.conflicts ?? {},
    load: manifest?.load ?? { after: [], before: [] },
    hasManifest: Boolean(manifest),
    owner,
    repo,
    tag: release.tag_name,
    asset: asset.name,
    download: asset.browser_download_url,
    sha256: sha256!,
    size: asset.size,
    downloadCount: releases
      .flatMap(({ assets }) => assets)
      .reduce((total, { download_count }) => total + download_count, 0),
    releasedAt: release.published_at ?? release.created_at,
    gamebanana: manifest?.gamebananalink,
    pictures: pictures[entry.id]?.files ?? [],
  };

  return { listEntry, note: inspected.note };
}

async function run() {
  const values = parseRequiredArgs({
    args: process.argv.slice(2),
    options: {
      registryDirectory: { type: "string" },
      outputDirectory: { type: "string" },
    },
    required: ["registryDirectory", "outputDirectory"],
  });

  const outputDirectory = path.resolve(values.outputDirectory);
  const listPath = path.join(outputDirectory, "mods.json");
  const cachePath = path.join(outputDirectory, "cache.json");
  await fsp.mkdir(outputDirectory, { recursive: true });

  const registry = await readRegistry(path.resolve(values.registryDirectory));
  const previous = await readJson<{ mods: ListEntry[]; modules?: ListEntry[] }>(listPath, { mods: [] });
  const previousMods = [...previous.mods, ...(previous.modules ?? [])];
  const cache = await readJson<Cache>(cachePath, {});
  const nextCache: Cache = {};
  const picturesPath = path.join(outputDirectory, "pictures.json");
  const pictures = await readJson<Record<string, Pictures>>(picturesPath, {});
  const mods: ListEntry[] = [];
  const problems: string[] = [];

  const queue = [...registry];
  const worker = async () => {
    for (let entry = queue.shift(); entry; entry = queue.shift()) {
      const { id } = entry;
      try {
        const result = await buildEntry(entry, cache, nextCache, pictures, outputDirectory);
        mods.push(result.listEntry);
        if (result.note) problems.push(`${id}: ${result.note}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const lastGood = previousMods.find((mod) => mod.id === id);
        if (lastGood) mods.push({ ...lastGood, pictures: lastGood.pictures ?? [] });
        problems.push(
          `${id}: ${message} (${lastGood ? `kept ${lastGood.version}` : "not listed"})`,
        );
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_MODS }, worker));

  mods.sort((a, b) => a.id.localeCompare(b.id));

  // Keep what we know about mods that failed this time.
  for (const [key, value] of Object.entries(cache)) {
    if (mods.some((mod) => key === cacheKey(mod.id, mod.sha256))) {
      nextCache[key] ??= value;
    }
  }

  const listed = new Set(mods.map(({ id }) => id));
  for (const mod of mods) {
    for (const required of Object.keys(mod.requires)) {
      // Forge is already built into dreamSort's own download page.
      if (!listed.has(required) && required !== normalizeId("fexty12573/forge")) {
        problems.push(`${mod.id}: needs ${required}, which isn't listed`);
      }
    }
  }

  // Modules are kept apart, so a mod manager that doesn't know about them can't install one as a mod.
  const moduleIds = new Set(registry.filter(({ kind }) => kind === "module").map(({ id }) => id));
  const content = {
    schema: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    mods: mods.filter(({ id }) => !moduleIds.has(id)),
    modules: mods.filter(({ id }) => moduleIds.has(id)),
  };
  await fsp.writeFile(
    listPath,
    `${JSON.stringify(content, null, 2)}\n`,
  );
  await fsp.writeFile(cachePath, JSON.stringify(nextCache));
  await fsp.writeFile(
    picturesPath,
    JSON.stringify(Object.fromEntries(Object.entries(pictures).filter(([id]) => listed.has(id)))),
  );
  await removeUnused(new Set(mods.flatMap((mod) => mod.pictures)), outputDirectory);

  console.log(`\nListed ${mods.length} of ${registry.length} mods`);
  for (const problem of problems.sort()) console.warn(`Note: ${problem}`);
  if (rateLimitReached) {
    console.warn("GitHub rate limit reached, so some mods may be out of date.");
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
