import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import AdmZip from "adm-zip";

import { openArchive } from "./archive.ts";
import { pickAsset } from "./assets.ts";
import { readManifest } from "./manifest.ts";

function zipOf(files: Record<string, string>) {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.from(content));
  }
  return zip.toBuffer();
}

const archives = JSON.parse(
  readFileSync(new URL("../../tests/archives.json", import.meta.url), "utf8"),
);
const packed = (name: string) => Buffer.from(archives[name], "base64");

const assetsOf = (...names: string[]) =>
  names.map((name) => ({ name, size: 1, browser_download_url: name }));

test("reads a manifest with a BOM, comments, links and capitals in the ID", async () => {
  const manifest = await readManifest(
    zipOf({
      "MyMod/manifest.json": `\uFEFF{
        // a comment
        "id": "Kat/My-Mod", /* another */
        "version": "1.2.0",
        "gamebananalink": "https://gamebanana.com/mods/1",
        "requires": { "Katt404/KatLib": ">=1.2" }
      }`,
    }),
    "kat/my-mod",
  );
  assert.equal(manifest?.version, "1.2.0");
  assert.equal(manifest?.gamebananalink, "https://gamebanana.com/mods/1");
  assert.deepEqual(manifest?.requires, { "katt404/katlib": ">=1.2" });
});

test("finds the right manifest when a zip has several", async () => {
  const zip = zipOf({
    "Lib/manifest.json": '{"id":"kat/lib","version":"1"}',
    "Mod/manifest.json": '{"id":"kat/mod","version":"2"}',
  });
  assert.equal((await readManifest(zip, "kat/mod"))?.version, "2");
});

test("reads zips that use backslashes in their paths", async () => {
  const slashed = zipOf({ "My Mod/manifest.json": '{"id":"kat/mod","version":"3"}' });
  const zip = Buffer.from(
    slashed.toString("latin1").replaceAll("My Mod/", "My Mod\\"),
    "latin1",
  );
  assert.equal((await readManifest(zip, "kat/mod"))?.version, "3");
});

test("rejects a manifest that belongs to another mod", async () => {
  const zip = zipOf({ "manifest.json": '{"id":"kat/mod"}' });
  await assert.rejects(() => readManifest(zip, "someone/else"), /Registered as/);
});

test("without an ID, accepts one mod but not several", async () => {
  const one = zipOf({ "manifest.json": '{"id":"kat/mod"}' });
  const two = zipOf({
    "a/manifest.json": '{"id":"kat/a"}',
    "b/manifest.json": '{"id":"kat/b"}',
  });
  assert.equal((await readManifest(one))?.id, "kat/mod");
  await assert.rejects(() => readManifest(two), /several mods/);
});

test("refuses game files", async () => {
  await assert.rejects(() => readManifest(zipOf({ "x/Game.NSP": "" })), /game file/);
});

test("reports broken JSON, but allows a missing manifest", async () => {
  await assert.rejects(
    () => readManifest(zipOf({ "manifest.json": '{"id":' }), "kat/mod"),
    /valid JSON/,
  );
  assert.equal(await readManifest(zipOf({ "a.txt": "" }), "kat/mod"), undefined);
});

test("ignores unrelated JSON files that have no mod ID", async () => {
  const zip = zipOf({ "data/manifest.json": '{"files":[]}' });
  assert.equal(await readManifest(zip, "kat/mod"), undefined);
});

test("reads 7z and RAR files", async () => {
  for (const format of ["7z", "rar"]) {
    assert.equal((await readManifest(packed(format)))?.id, "fox/trap");
    const paths = (await openArchive(packed(format))).map(({ path }) => path);
    assert.deepEqual(paths.sort(), ["Trap/manifest.json", "Trap/romfs/nativeNX/é x.nro"]);
  }
});

test("explains files it can't open, without failing the whole run", async () => {
  await assert.rejects(readManifest(packed("locked")), /password/);
  await assert.rejects(readManifest(Buffer.from("nope")), /isn't a working/);
  await assert.rejects(readManifest(packed("7z").subarray(0, 200)), /isn't a working/);
  assert.equal(process.exitCode, undefined);
});

test("prefers a zip, but takes a 7z or RAR", () => {
  assert.equal(pickAsset(assetsOf("Mod.7z", "Mod-1.0.zip", "Mod.rar"))?.name, "Mod-1.0.zip");
  assert.equal(pickAsset(assetsOf("Mod-source.zip", "Mod-1.0.7z"))?.name, "Mod-1.0.7z");
  assert.equal(pickAsset(assetsOf("Mod.RAR", "notes.txt"))?.name, "Mod.RAR");
});

test("picks the mod out of a release with several files", () => {
  assert.equal(
    pickAsset(assetsOf("UI-Revamp-updater.zip", "UI-Revamp.zip"))?.name,
    "UI-Revamp.zip",
  );
  assert.equal(
    pickAsset(assetsOf("Zip-icons-6.zip", "Mod-source.zip", "Mod-6.0.zip"))?.name,
    "Mod-6.0.zip",
  );
  assert.equal(
    pickAsset(assetsOf("Mod.zip", "Mod-all-in-one.zip"), "all-in-one")?.name,
    "Mod-all-in-one.zip",
  );
  assert.equal(pickAsset(assetsOf("Mod.exe")), undefined);
});
