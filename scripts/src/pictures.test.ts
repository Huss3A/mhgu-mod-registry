import assert from "node:assert/strict";
import { existsSync, promises as fsp } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import sharp from "sharp";

import { collectPictures, imagesInReadme, removeUnused } from "./pictures.ts";

const picture = (width: number, red: number) =>
  sharp({ create: { width, height: 180, channels: 3, background: { r: red, g: 0, b: 0 } } }).png().toBuffer();

test("finds every picture in a README, but no badges", () => {
  const markdown = [
    "![badge](https://img.shields.io/x) ![logo](logo.svg)",
    "![one](docs/one.png) [![two](https://github.com/a/b/blob/main/two.png)](https://x.y)",
    '<p><img src="./three.jpg"><img src="docs/one.png"></p>',
    "![bad](javascript:alert(1))",
  ].join("\n\n");
  assert.deepEqual(imagesInReadme(markdown, "fox/trap"), [
    "https://raw.githubusercontent.com/fox/trap/HEAD/docs/one.png",
    "https://raw.githubusercontent.com/a/b/main/two.png",
    "https://raw.githubusercontent.com/fox/trap/HEAD/three.jpg",
  ]);
});

test("uses the screenshots folder in order, and only downloads after a change", async () => {
  const blobs: Record<string, Buffer> = {
    ten: await picture(300, 10),
    two: await picture(400, 20),
    icon: await picture(64, 30),
    broken: Buffer.from("not a picture"),
  };
  let folderSha = "folder1";
  const asked: string[] = [];
  const blob = (name: string, sha: string) => ({ path: name, type: "blob", sha, size: 100 });
  const server = createServer((request, response) => {
    const last = request.url!.split("/").pop()!.split("?")[0];
    asked.push(last);
    const body = request.url!.includes("/git/blobs/")
      ? { content: blobs[last].toString("base64") }
      : last === "HEAD"
        ? { tree: [blob("README.md", "readme"), { path: "Screenshots", type: "tree", sha: folderSha }] }
        : { tree: [blob("10.png", "ten"), blob("2.PNG", "two"), blob("3.png", "icon"), blob("4.png", "broken"), blob("README.md", "readme")] };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.GITHUB_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const output = await fsp.mkdtemp(path.join(os.tmpdir(), "pictures-"));

  try {
    const first = await collectPictures("fox/trap", "Fox/trap", undefined, output);
    const widths = await Promise.all(first.files.map(async (file) =>
      (await sharp(await fsp.readFile(path.join(output, file))).metadata()).width));
    assert.deepEqual(widths, [400, 300]);

    asked.length = 0;
    assert.equal(await collectPictures("fox/trap", "Fox/trap", first, output), first);
    assert.deepEqual(asked, ["HEAD"]);

    folderSha = "folder2";
    const changed = await collectPictures("fox/trap", "Fox/trap", first, output);
    assert.notEqual(changed.key, first.key);

    await removeUnused(new Set([first.files[0]]), output);
    assert.deepEqual(first.files.map((file) => existsSync(path.join(output, file))), [true, false]);
  } finally {
    server.close();
    await fsp.rm(output, { recursive: true, force: true });
  }
});
