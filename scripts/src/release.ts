import { createHash } from "node:crypto";

import { findInstallers, pickAsset, PROGRAM, type Asset } from "./assets.ts";
import { readManifestFrom } from "./manifest.ts";
import { getOctokit } from "./octokit.ts";

export type { Asset };

const MAX_DOWNLOAD_BYTES = 60 * 1024 * 1024;

export async function findRelease(repoPath: string, wantedAsset?: string) {
  const [owner, repo] = repoPath.split("/");
  const { data } = await getOctokit().rest.repos.listReleases({
    owner,
    repo,
    per_page: 100,
  });
  const releases = data.filter((release) => !release.draft && !release.prerelease);
  const release = releases[0];
  if (!release) throw new Error("No stable release");

  const modFile = pickAsset(release.assets, wantedAsset);
  const installers = findInstallers(release.assets, Boolean(modFile));
  // Some mods only come as an installer, for example because they need files from another game.
  const asset = modFile ?? installers[0];
  if (!asset) throw new Error(`Release ${release.tag_name} has no zip, 7z or RAR file with the mod, and no installer`);

  return { release, releases, asset, installers };
}

// Mods that are too big to look into, or only come as a program, can have their manifest next to them in the release.
export async function readReleaseManifest(assets: Asset[], expectedId?: string) {
  try {
    return await readManifestFrom(
      assets.map(({ name, size, browser_download_url }) => ({
        path: name,
        size,
        read: async () => Buffer.from(await (await fetch(browser_download_url)).arrayBuffer()),
      })),
      expectedId,
    );
  } catch {
    return undefined;
  }
}

export function githubDigest(asset: Asset) {
  return asset.digest?.startsWith("sha256:") ? asset.digest.slice(7) : undefined;
}

// Very big files aren't downloaded. Those rely on GitHub's own checksum.
export async function downloadAsset(asset: Asset) {
  const expected = githubDigest(asset);
  const isProgram = PROGRAM.test(asset.name);

  // Programs are never opened, so there's no need to download one with a known checksum.
  if (isProgram && expected) return { archive: undefined, sha256: expected };
  if (asset.size > MAX_DOWNLOAD_BYTES) {
    if (!expected) {
      throw new Error(`${asset.name} is too big to check and has no checksum`);
    }
    return { archive: undefined, sha256: expected };
  }

  const response = await fetch(asset.browser_download_url);
  if (!response.ok) {
    throw new Error(`Downloading ${asset.name} failed: ${response.status}`);
  }
  const archive = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(archive).digest("hex");
  if (expected && expected !== sha256) {
    throw new Error(`${asset.name} doesn't match GitHub's checksum`);
  }
  return { archive: isProgram ? undefined : archive, sha256 };
}
