// Collects a mod's pictures: the ones in its screenshots folder or, without one, those in its README.

import { createHash } from "node:crypto";
import { existsSync, promises as fsp } from "node:fs";
import path from "node:path";

import { Parser } from "commonmark";
import { Parser as HtmlParser } from "htmlparser2";
import sharp from "sharp";

import { getOctokit } from "./octokit.ts";

const MAX_PICTURES = 8;
const MAX_PICTURE_BYTES = 15 * 1024 * 1024;
const PICTURE_SIZE = { width: 960, height: 720 };
// Anything narrower is an icon or a badge.
const MIN_WIDTH = 200;
// Raise this to make every picture again, for example after changing the size.
const PICTURES_VERSION = 1;

const FOLDER = /^screenshots?$/i;
const PICTURE_FILE = /\.(png|jpe?g|webp|gif)$/i;

// The key stays the same until the README or the folder changes, so nothing is downloaded needlessly.
export type Pictures = { key: string; files: string[] };

function imagesInHtml(html: string) {
  const urls: string[] = [];
  const parser = new HtmlParser({
    onopentag(name, attributes) {
      if (name === "img" && attributes.src) urls.push(attributes.src);
    },
  });
  parser.write(html);
  parser.end();
  return urls;
}

export function imagesInReadme(markdown: string, repo: string) {
  const urls: string[] = [];
  const walker = new Parser().parse(markdown).walker();
  for (let event = walker.next(); event; event = walker.next()) {
    const { node, entering } = event;
    if (!entering) continue;
    if (node.type === "image" && node.destination) urls.push(node.destination);
    if ((node.type === "html_inline" || node.type === "html_block") && node.literal) {
      urls.push(...imagesInHtml(node.literal));
    }
  }

  const found = urls.flatMap((url) => {
    // GitHub shows pictures from its own "blob" and "raw" pages, but those addresses aren't the picture itself.
    const direct = url.replace(
      /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:blob|raw)\//,
      "https://raw.githubusercontent.com/$1/$2/",
    );
    const parsed = URL.parse(direct, `https://raw.githubusercontent.com/${repo}/HEAD/`);
    if (!parsed || !/^https?:$/.test(parsed.protocol)) return [];
    if (/\.svg$/i.test(parsed.pathname) || parsed.host === "img.shields.io") return [];
    return [parsed.href];
  });
  return [...new Set(found)];
}

async function download(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  if (Number(response.headers.get("content-length")) > MAX_PICTURE_BYTES) {
    throw new Error(`${url} is too big`);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function save(picture: Buffer, slug: string, outputDirectory: string) {
  const { width = 0 } = await sharp(picture).metadata();
  if (width < MIN_WIDTH) return undefined;

  const hash = createHash("sha256").update(picture).digest("hex").slice(0, 10);
  const file = `thumbnails/${slug}-${hash}.webp`;
  const target = path.join(outputDirectory, file);
  if (!existsSync(target)) {
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await sharp(picture, { animated: true })
      .rotate()
      .resize({ ...PICTURE_SIZE, fit: "inside", withoutEnlargement: true })
      .webp({ smartSubsample: true })
      .toFile(target);
  }
  return file;
}

export async function collectPictures(
  id: string,
  repoPath: string,
  previous: Pictures | undefined,
  outputDirectory: string,
): Promise<Pictures> {
  const [owner, repo] = repoPath.split("/");
  const { git } = getOctokit().rest;
  const { data: root } = await git.getTree({ owner, repo, tree_sha: "HEAD" });
  const readme = root.tree.find((item) => item.type === "blob" && /^readme\.(md|markdown)$/i.test(item.path));
  const folder = root.tree.find((item) => item.type === "tree" && FOLDER.test(item.path));

  const key = [PICTURES_VERSION, folder?.sha, readme?.sha].join(":");
  if (previous?.key === key && previous.files.every((file) => existsSync(path.join(outputDirectory, file)))) {
    return previous;
  }

  const readBlob = async (sha: string) => {
    const { data } = await git.getBlob({ owner, repo, file_sha: sha });
    return Buffer.from(data.content, "base64");
  };

  let sources: (() => Promise<Buffer>)[] = [];
  if (folder) {
    const { data } = await git.getTree({ owner, repo, tree_sha: folder.sha });
    sources = data.tree
      .filter((item) => item.type === "blob" && PICTURE_FILE.test(item.path) && (item.size ?? 0) <= MAX_PICTURE_BYTES)
      .sort((a, b) => a.path.localeCompare(b.path, "en", { numeric: true }))
      .map((item) => () => readBlob(item.sha));
  }
  if (sources.length === 0 && readme) {
    const markdown = (await readBlob(readme.sha)).toString("utf8");
    sources = imagesInReadme(markdown, repoPath).map((url) => () => download(url));
  }

  const files = await Promise.all(
    sources.slice(0, MAX_PICTURES).map(async (read) => {
      try {
        return await save(await read(), id.replace("/", "--"), outputDirectory);
      } catch (error) {
        console.warn(`${id}: skipped a picture (${error})`);
        return undefined;
      }
    }),
  );
  return { key, files: [...new Set(files.filter((file) => file !== undefined))] };
}

// Deletes pictures that no listed mod uses anymore.
export async function removeUnused(used: Set<string>, outputDirectory: string) {
  const directory = path.join(outputDirectory, "thumbnails");
  if (!existsSync(directory)) return;
  for (const name of await fsp.readdir(directory)) {
    if (!used.has(`thumbnails/${name}`)) await fsp.rm(path.join(directory, name));
  }
}
