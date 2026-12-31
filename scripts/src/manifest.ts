// Reads dreamSort manifests out of a mod's release file.
// Format: https://github.com/RTHKKona/dreamSort/blob/main/MANIFEST.md

import { type ArchiveFile, openArchive } from "./archive.ts";

const MAX_MANIFEST_BYTES = 64 * 1024;
const MANIFEST_NAMES = ["manifest.json", "mod.json"];
const GAME_FILES = /\.(nsp|nsz|xci|xcz|nca|tik)$|(^|\/)(prod|title)\.keys$/i;

export const ID_PATTERN = /^[a-z0-9._-]+\/[a-z0-9._-]+$/;

export type Manifest = {
  id: string;
  version?: string;
  name?: string;
  authors?: string[];
  description?: string;
  category?: string;
  targets?: string[];
  gamebananalink?: string;
  requires: Record<string, unknown>;
  conflicts: Record<string, unknown>;
  load: { after: string[]; before: string[] };
};

export function normalizeId(id: string) {
  return id.trim().toLowerCase();
}

// dreamSort allows comments and a BOM. Strings are matched first so "https://" survives.
export function parseJson(text: string): unknown {
  const withoutComments = text
    .replace(/^\uFEFF/, "")
    .replace(
      /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
      (_match, quoted) => quoted ?? "",
    );
  return JSON.parse(withoutComments);
}

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function textList(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function idMap(value: unknown) {
  return Object.fromEntries(
    Object.entries(record(value)).map(([id, rule]) => [normalizeId(id), rule]),
  );
}

function toManifest(data: unknown): Manifest | undefined {
  const raw = record(data);
  const id = text(raw.id);
  if (!id) return undefined;

  const targets = textList(raw.targets);
  const authors = textList(raw.authors);
  const load = record(raw.load);

  return {
    id: normalizeId(id),
    version: text(raw.version),
    name: text(raw.name),
    authors: authors.length > 0 ? authors : undefined,
    description: text(raw.description),
    category: text(raw.category),
    targets: targets.length > 0 ? targets : undefined,
    gamebananalink: text(raw.gamebananalink),
    requires: idMap(raw.requires),
    conflicts: idMap(raw.conflicts),
    load: {
      after: textList(load.after).map(normalizeId),
      before: textList(load.before).map(normalizeId),
    },
  };
}

// Returns undefined if the file has no manifest. Throws if it has manifests, but none for this mod.
// Without an expected ID, it has to contain exactly one mod.
export async function readManifest(archive: Buffer, expectedId?: string) {
  return readManifestFrom(await openArchive(archive), expectedId);
}

export async function readManifestFrom(files: ArchiveFile[], expectedId?: string) {
  const found: Manifest[] = [];
  const invalid: string[] = [];

  for (const file of files) {
    if (GAME_FILES.test(file.path)) {
      throw new Error(`Contains a game file or console key: ${file.path}`);
    }
    const fileName = file.path.split("/").pop() ?? "";
    if (!MANIFEST_NAMES.includes(fileName) || file.size > MAX_MANIFEST_BYTES) continue;

    try {
      const manifest = toManifest(parseJson((await file.read()).toString("utf8")));
      if (manifest) found.push(manifest);
    } catch {
      invalid.push(file.path);
    }
  }

  if (!expectedId) {
    const ids = [...new Set(found.map(({ id }) => id))];
    if (ids.length > 1) {
      throw new Error(`Contains several mods (${ids.join(", ")}). Fill in "Mod ID" to say which one this is`);
    }
    if (found.length > 0) return found[0];
  }

  const match = found.find(({ id }) => id === expectedId);
  if (match) return match;

  if (found.length > 0 && expectedId) {
    throw new Error(
      `Registered as "${expectedId}", but its manifest says ${found.map(({ id }) => `"${id}"`).join(", ")}`,
    );
  }
  if (invalid.length > 0) {
    throw new Error(`Manifest isn't valid JSON: ${invalid.join(", ")}`);
  }
  return undefined;
}
