// Builds mods.json, the list of MHGU mods that dreamSort and a website can read.
// Each file in the registry folder points at one mod's GitHub repo.

import { promises as fsp } from "node:fs";
import path from "node:path";

import { parseRequiredArgs } from "./args.ts";
import { getOctokit, rateLimitReached } from "./octokit.ts";
import { readRegistry, type RegistryEntry } from "./registry.ts";
import { downloadAsset, findRelease, githubDigest, type Asset } from "./release.ts";
import { generateModThumbnail } from "./thumbnail.ts";
import { normalizeId, readManifest, type Manifest } from "./manifest.ts";

const SCHEMA_VERSION = 1;
const PARALLEL_MODS = 4;
// Raise this when files should be read again, for example after changing the thumbnail size.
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
  thumbnail?: string;
};

// What was read from a release file, so an unchanged file is never downloaded twice.
type Inspected = {
  manifest?: Manifest;
  description?: string;
  thumbnail?: string;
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
  outputDirectory: string,
): Promise<Inspected> {
  const manifest = archive ? await readManifest(archive, entry.id) : undefined;
  const [owner, repo] = entry.repo.split("/");

  let description: string | undefined;
  if (!manifest?.description) {
    const { data } = await getOctokit().rest.repos.get({ owner, repo });
    description = data.description ?? undefined;
  }

  let thumbnail: string | undefined;
  try {
    const image = await generateModThumbnail(
      entry.id.replace("/", "--"),
      undefined,
      `https://raw.githubusercontent.com/${entry.repo}/HEAD/README.md`,
      outputDirectory,
    );
    thumbnail = image.main && `thumbnails/${image.main}`;
  } catch (error) {
    console.warn(`${entry.id}: no thumbnail (${error})`);
  }

  let note: string | undefined;
  if (!archive) {
    note = `${asset.name} is too big to check, so its manifest wasn't read`;
  } else if (!manifest) {
    note = `${asset.name} has no manifest`;
  }

  return { manifest, description, thumbnail, note };
}

async function buildEntry(
  entry: RegistryEntry,
  cache: Cache,
  nextCache: Cache,
  outputDirectory: string,
) {
  const [owner, repo] = entry.repo.split("/");
  const { release, releases, asset } = await findRelease(entry.repo, entry.asset);

  let archive: Buffer | undefined;
  let sha256 = githubDigest(asset);
  let inspected = sha256 ? cache[cacheKey(entry.id, sha256)] : undefined;

  if (!inspected) {
    ({ archive, sha256 } = await downloadAsset(asset));
    inspected = await inspect(entry, asset, archive, outputDirectory);
  }
  nextCache[cacheKey(entry.id, sha256!)] = inspected;

  const { manifest } = inspected;
  const listEntry: ListEntry = {
    id: entry.id,
    name: entry.name ?? manifest?.name ?? repo,
    authors: manifest?.authors ?? [owner],
    description: manifest?.description ?? inspected.description ?? "",
    version: manifest?.version ?? release.tag_name.replace(/^v(?=\d)/i, ""),
    category: entry.category ?? manifest?.category ?? "",
    targets: entry.targets ?? manifest?.targets ?? [],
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
    thumbnail: inspected.thumbnail,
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
  const previous = await readJson<{ mods: ListEntry[] }>(listPath, { mods: [] });
  const cache = await readJson<Cache>(cachePath, {});
  const nextCache: Cache = {};
  const mods: ListEntry[] = [];
  const problems: string[] = [];

  const queue = [...registry];
  const worker = async () => {
    for (let entry = queue.shift(); entry; entry = queue.shift()) {
      const { id } = entry;
      try {
        const result = await buildEntry(entry, cache, nextCache, outputDirectory);
        mods.push(result.listEntry);
        if (result.note) problems.push(`${id}: ${result.note}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const lastGood = previous.mods.find((mod) => mod.id === id);
        if (lastGood) mods.push(lastGood);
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
    if (mods.some((mod) => key === `${mod.id}@${mod.sha256}`)) {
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

  await fsp.writeFile(
    listPath,
    `${JSON.stringify({ schema: SCHEMA_VERSION, generatedAt: new Date().toISOString(), mods }, null, 2)}\n`,
  );
  await fsp.writeFile(cachePath, JSON.stringify(nextCache));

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
