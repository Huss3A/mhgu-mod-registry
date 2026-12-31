import { promises as fsp } from "node:fs";
import path from "node:path";

import { ID_PATTERN } from "./manifest.ts";

export const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;

// Everything except id and repo is optional, and fills in for a missing or incomplete manifest.
export type RegistryEntry = {
  id: string;
  repo: string;
  // An engine module for the PC recomp. Everything else is a mod.
  kind?: "module";
  asset?: string;
  name?: string;
  category?: string;
  targets?: string[];
  // What people must already own to use it, such as another game.
  ownFiles?: string;
};

export function registryFileName(id: string) {
  return `${id.replace("/", "--")}.json`;
}

export async function readRegistry(directory: string) {
  const fileNames = (await fsp.readdir(directory)).filter((name) =>
    name.endsWith(".json"),
  );
  const entries = new Map<string, RegistryEntry>();

  for (const fileName of fileNames.sort()) {
    const entry: RegistryEntry = JSON.parse(
      await fsp.readFile(path.join(directory, fileName), "utf8"),
    );
    if (!ID_PATTERN.test(entry.id ?? "")) {
      throw new Error(`${fileName}: id must look like "author/mod-name"`);
    }
    if (!REPO_PATTERN.test(entry.repo ?? "")) {
      throw new Error(`${fileName}: repo must look like "owner/repo"`);
    }
    if (entries.has(entry.id)) {
      throw new Error(`${fileName}: ${entry.id} is already registered`);
    }
    entries.set(entry.id, entry);
  }

  return [...entries.values()];
}
