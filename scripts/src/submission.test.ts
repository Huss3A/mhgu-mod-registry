// Runs submission.ts as GitHub would, against a small stand-in for GitHub's API.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fsp } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { promisify } from "node:util";

import AdmZip from "adm-zip";

import { parseRepo } from "./submission.ts";

type Options = {
  files?: Record<string, string>;
  repoLink?: string;
  playsOn?: string;
  body?: string;
  sender?: string;
  labels?: string[];
  registry?: object[];
  tagged?: string[];
  mentions?: string[];
  template?: string;
  waiting?: { number: number; body: string }[];
  earlier?: string[];
  repos?: string;
  modules?: string[];
  topics?: string[];
  assets?: string[];
  ownFiles?: string;
};

function issueBody(repoLink: string, playsOn = "Both", ownFiles = "_No response_") {
  return [
    "### GitHub link", repoLink,
    "### Category", "Quality of life",
    "### Plays on", playsOn,
    "### Mod ID", "_No response_",
    "### Files people need to own", ownFiles,
    "### Before you send it",
    "- [x] I made this mod, or its creator agreed to have it listed.\n- [x] It contains no game files or console keys.",
  ].join("\n\n");
}

async function submit(command: "check" | "approve" | "find" | "look", options: Options = {}) {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(options.files ?? { "romfs/a": "1" })) {
    zip.addFile(name, Buffer.from(content));
  }
  const zipBytes = zip.toBuffer();
  const labels = new Set(options.labels ?? []);
  const state = { comments: [] as string[], files: {} as Record<string, unknown>, closed: false, dispatched: "", opened: [] as { title: string; body: string }[], replaced: [] as number[] };

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const url = new URL(request.url!, "http://x");
    const route = `${request.method} ${decodeURIComponent(url.pathname)}`;
    const send = (data: unknown, status = 200) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(data));
    };
    const { port } = server.address() as AddressInfo;

    if (route === "GET /search/repositories") {
      const query = url.searchParams.get("q")!;
      const names = query === "topic:mhgu-mod archived:false" ? options.tagged
        : query === "topic:mhgu-module archived:false" ? options.modules
        : query === '"Made with the MHGU mod template" in:readme archived:false' ? options.mentions
        : assert.fail(query);
      const items = (names ?? []).map((full_name) => ({ full_name, name: full_name.split("/")[1] }));
      return send({ total_count: items.length, items });
    }
    if (route === "GET /repos/me/list/issues") {
      if (url.searchParams.get("creator")) return send(options.waiting ?? []);
      return send((options.earlier ?? []).map((repoLink) => ({ state: "closed", body: issueBody(repoLink) })));
    }
    if (route === "POST /repos/me/list/issues") {
      state.opened.push(body);
      return send({ number: 7 }, 201);
    }
    if (route === "GET /repos/Fox/empty") {
      return send({ full_name: "Fox/empty", name: "empty", owner: { login: "Fox" } });
    }
    if (route === "GET /repos/Fox/empty/releases") return send([]);
    if (route === "GET /file.zip") return response.end(zipBytes);
    if (route === "GET /repos/Fox/trap") {
      return send({ full_name: "Fox/trap", name: "trap", owner: { login: "Fox" }, topics: options.topics ?? [],
        ...(options.template ? { template_repository: { full_name: options.template } } : {}) });
    }
    if (route === "GET /repos/Fox/trap/releases") {
      return send([{ tag_name: "v1.0.0", draft: false, prerelease: false, assets: [
        ...(options.assets ?? ["trap.zip"]).map((name) => (
          { name, size: zipBytes.length, browser_download_url: `http://127.0.0.1:${port}/file.zip` }
        )),
      ] }]);
    }
    if (route === "GET /repos/me/list") return send({ default_branch: "main" });
    if (route === "GET /repos/me/list/labels") return send([{ name: "approved" }]);
    if (route === "POST /repos/me/list/labels") return send({}, 201);
    if (route === "GET /repos/me/list/issues/7/labels") return send([...labels].map((name) => ({ name })));
    if (route === "POST /repos/me/list/issues/7/labels") {
      body.labels.forEach((name: string) => labels.add(name));
      return send([]);
    }
    if (route.startsWith("DELETE /repos/me/list/issues/7/labels/")) {
      labels.delete(route.split("/labels/")[1]);
      return send([]);
    }
    if (route === "GET /repos/me/list/issues/7/comments") return send([]);
    if (route === "POST /repos/me/list/issues/7/comments") {
      state.comments.push(body.body);
      return send({ id: 1 }, 201);
    }
    if (/^POST .*\/issues\/(?!7\/)\d+\/comments$/.test(route)) return send({ id: 2 }, 201);
    if (/^PATCH .*\/issues\/(?!7$)\d+$/.test(route)) {
      state.replaced.push(Number(route.split("/").pop()));
      return send({});
    }
    if (route === "PATCH /repos/me/list/issues/7") {
      state.closed = body.state === "closed";
      return send({});
    }
    if (route.startsWith("PUT /repos/me/list/contents/")) {
      state.files[route.split("/contents/")[1]] = JSON.parse(Buffer.from(body.content, "base64").toString());
      return send({}, 201);
    }
    if (route.startsWith("POST /repos/me/list/actions/workflows/")) {
      state.dispatched = `${route.split("/")[6]} ${body.ref}`;
      return send({});
    }
    send({ message: "Not Found" }, 404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  let summary = "";
  const folder = await fsp.mkdtemp(path.join(os.tmpdir(), "submission-"));
  try {
    const event = path.join(folder, "event.json");
    await fsp.writeFile(event, JSON.stringify({ issue: {
      number: 7,
      title: "[Mod] Trap",
      body: options.body ?? issueBody(options.repoLink ?? "https://github.com/fox/trap/releases".replace("fox", "Fox"), options.playsOn, options.ownFiles),
      user: { login: options.sender ?? "fox" },
    } }));
    await fsp.mkdir(path.join(folder, "registry"));
    for (const [index, entry] of (options.registry ?? []).entries()) {
      await fsp.writeFile(path.join(folder, "registry", `${index}.json`), JSON.stringify(entry));
    }
    await promisify(execFile)(process.execPath, [path.join(import.meta.dirname, "submission.ts"), command], {
      env: {
        ...process.env,
        GH_TOKEN: "test",
        GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        GITHUB_REPOSITORY: "me/list",
        GITHUB_EVENT_PATH: event,
        GITHUB_STEP_SUMMARY: path.join(folder, "summary.md"),
        REPOS: options.repos ?? "",
        REGISTRY_DIRECTORY: path.join(folder, "registry"),
      },
    });
    summary = await fsp.readFile(path.join(folder, "summary.md"), "utf8").catch(() => "");
  } finally {
    server.close();
    await fsp.rm(folder, { recursive: true, force: true });
  }
  return { ...state, summary, labels: [...labels], text: state.comments.join("\n") };
}

test("understands different ways to write a repo link", () => {
  for (const link of ["https://github.com/Fox/trap", "github.com/Fox/trap.git", "Fox/trap", " https://www.github.com/Fox/trap/releases/tag/v1?x=1 "]) {
    assert.equal(parseRepo(link), "Fox/trap");
  }
  assert.equal(parseRepo("my mod"), undefined);
  assert.equal(parseRepo("https://example.com/Fox/trap"), undefined);
});

describe("submissions", { concurrency: true }, () => {
  test("a good mod is marked ready, but isn't listed yet", async () => {
    const result = await submit("check", { labels: ["needs a fix"] });
    assert.match(result.text, /Looks good/);
    assert.deepEqual(result.labels, ["ready for review"]);
    assert.deepEqual(result.files, {});
    assert.equal(result.closed, false);
  });

  test("approval lists the mod, closes the issue and updates the site", async () => {
    const result = await submit("approve", { labels: ["approved"] });
    assert.deepEqual(result.files, {
      "registry/fox--trap.json": { id: "fox/trap", repo: "Fox/trap", name: "trap", category: "qol", targets: ["game", "recomp"] },
    });
    assert.equal(result.closed, true);
    assert.equal(result.dispatched, "update-list.yml main");
  });

  test("a tagged repo is put up for approval once it has a release", async () => {
    const result = await submit("find", { tagged: ["Fox/empty", "Fox/trap"] });
    assert.deepEqual(result.opened.map(({ title }) => title), ["[Mod] trap"]);
    assert.match(result.opened[0].body, /^### GitHub link\n\nhttps:\/\/github\.com\/Fox\/trap\n/);
    assert.match(result.text, /Looks good/);
    assert.match(result.text, /Found by itself/);
    assert.match(result.text, /which category/);
    assert.doesNotMatch(result.text, /Sent by/);
    assert.deepEqual(result.labels, ["ready for review"]);
    assert.deepEqual(result.files, {});

    const approved = await submit("approve", { body: result.opened[0].body, sender: "github-actions[bot]" });
    assert.deepEqual(approved.files, {
      "registry/fox--trap.json": { id: "fox/trap", repo: "Fox/trap", name: "trap" },
    });
  });

  test("a tagged repo that's listed, or was asked about before, is left alone", async () => {
    const tagged = ["Fox/trap"];
    const listed = await submit("find", { tagged, registry: [{ id: "fox/trap", repo: "fox/Trap" }] });
    const refused = await submit("find", { tagged, earlier: ["https://github.com/fox/trap"] });
    assert.deepEqual([listed.opened, refused.opened], [[], []]);
  });

  test("an engine module is found by its own topic and listed as one", async () => {
    const files = { "Trap/trap.dll": "x", "Trap/helper.dll": "x", "Trap/manifest.json": '{"id":"fox/trap","name":"Trap"}' };
    const found = await submit("find", { modules: ["Fox/trap"], topics: ["mhgu-module"], files });
    assert.equal(found.opened.length, 1);
    assert.match(found.text, /Kind: engine module/);
    assert.match(found.text, /run as programs/);
    assert.doesNotMatch(found.text, /which category|where it plays/);

    const entry = { id: "fox/trap", repo: "Fox/trap", kind: "module" };
    const approved = await submit("approve", { body: found.opened[0].body, topics: ["mhgu-module"], files });
    assert.deepEqual(approved.files, { "registry/fox--trap.json": entry });
    // The file decides, so the form and the other topic work too.
    const sent = await submit("approve", { topics: ["mhgu-mod"], files });
    assert.deepEqual(sent.files, { "registry/fox--trap.json": entry });
    const both = await submit("find", { tagged: ["Fox/trap"], modules: ["Fox/trap"], files });
    assert.equal(both.opened.length, 1);
  });

  test("a mod that only comes as an installer is pointed out, with what people need to own", async () => {
    const files = { "Trap/trap-installer.exe": "x", "Trap/a.nro": "x" };
    const assets = ["Trap-Installer.zip"];
    const checked = await submit("check", { files, assets });
    assert.match(checked.text, /Kind: installer/);
    assert.match(checked.text, /only comes as an installer/);
    assert.match(checked.text, /files from a game people already own/);

    const approved = await submit("approve", { files, assets, ownFiles: "Monster Hunter 4 Ultimate (EUR)" });
    assert.doesNotMatch(approved.text, /already own/);
    assert.equal((approved.files["registry/fox--trap.json"] as { ownFiles: string }).ownFiles, "Monster Hunter 4 Ultimate (EUR)");

    const program = await submit("check", { assets: ["Trap.exe"] });
    assert.match(program.text, /Kind: installer/);
    const both = await submit("check", { assets: ["trap.zip", "Trap-Setup.exe"] });
    assert.match(both.text, /Kind: mod, with an installer/);
    assert.match(both.text, /link to its installer.*`Trap-Setup\.exe`/);
  });

  test("a normal mod isn't taken for an engine module", async () => {
    const wrongTopic = await submit("find", { modules: ["Fox/trap"], topics: ["mhgu-module"] });
    assert.deepEqual(wrongTopic.opened, []);
    const explained = await submit("check", { topics: ["mhgu-module"], files: { "Trap/other.dll": "x" } });
    assert.match(explained.text, /isn't an engine module/);
    const mixed = await submit("approve", { files: { "romfs/a": "1", "trap.dll": "x" } });
    assert.match(mixed.text, /contains a program for PC: `trap\.dll`/);
    assert.equal("kind" in (mixed.files["registry/fox--trap.json"] as object), false);
  });

  test("looking by hand lists new mods, but only puts up the ones that are named", async () => {
    const tagged = ["Fox/empty", "Fox/trap"];
    const [looked, other, named, linked, all, nothing] = await Promise.all([
      submit("look", { tagged }),
      submit("look", { tagged, repos: "Fox/other" }),
      submit("look", { tagged, repos: "x, TRAP" }),
      submit("look", { tagged, repos: "https://github.com/Fox/trap" }),
      submit("look", { tagged, repos: "all" }),
      submit("look", {}),
    ]);
    assert.deepEqual([looked, other, named, linked, all, nothing].map(({ opened }) => opened.length), [0, 0, 1, 1, 1, 0]);
    assert.deepEqual([looked.comments, looked.labels], [[], []]);
    assert.match(looked.summary, /Fox\/trap: ready, not put up/);
    assert.match(looked.summary, /Fox\/empty: not ready/);
    assert.match(other.summary, /`fox\/other`: not among the new mods/);
    assert.match(named.summary, /Fox\/trap: put up for approval in #7/);
    assert.doesNotMatch(all.summary, /not among/);
    assert.match(nothing.summary, /Nothing new/);
  });

  test("a mod made from the template is found without a topic, but a copied sentence isn't enough", async () => {
    const mentions = ["Fox/trap"];
    const real = await submit("find", { mentions, template: "Huss3A/mhgu-mod-template" });
    const other = await submit("find", { mentions, template: "Someone/else" });
    const none = await submit("find", { mentions });
    const both = await submit("find", { mentions, tagged: mentions });
    assert.deepEqual([real, other, none, both].map(({ opened }) => opened.length), [1, 0, 0, 1]);
  });

  test("the owner's own form replaces the issue opened for them, a stranger's doesn't", async () => {
    const waiting = [
      { number: 3, body: issueBody("https://github.com/fox/trap") },
      { number: 4, body: issueBody("https://github.com/fox/other") },
    ];
    assert.deepEqual((await submit("check", { waiting })).replaced, [3]);
    assert.deepEqual((await submit("check", { waiting, sender: "stranger" })).replaced, []);
  });

  test("a mod for one platform is listed for that one only", async () => {
    for (const [playsOn, target] of [["PC recomp", "recomp"], ["Switch and emulators", "game"]]) {
      const { files } = await submit("approve", { playsOn });
      assert.deepEqual((files["registry/fox--trap.json"] as { targets: string[] }).targets, [target]);
    }
  });

  test("the manifest wins over the form", async () => {
    const manifest = { id: "fox/super-trap", name: "Super Trap", category: "weapons", targets: ["game"] };
    const result = await submit("approve", { files: { "manifest.json": JSON.stringify(manifest) } });
    assert.deepEqual(result.files, {
      "registry/fox--super-trap.json": { id: "fox/super-trap", repo: "Fox/trap" },
    });
  });

  test("approval is refused if the mod has a problem", async () => {
    const result = await submit("approve", { labels: ["approved"], files: { "game.xci": "" } });
    assert.match(result.text, /game file/);
    assert.deepEqual(result.labels, ["needs a fix"]);
    assert.deepEqual(result.files, {});
    assert.equal(result.closed, false);
  });

  test("another mod's ID can't be taken", async () => {
    const result = await submit("check", {
      files: { "manifest.json": '{"id":"kat/late-join"}' },
      registry: [{ id: "kat/late-join", repo: "Huss3A/MHGU-LateJoin" }],
    });
    assert.match(result.text, /already used by another mod/);
  });

  test("wrong links are explained", async () => {
    assert.match((await submit("check", { repoLink: "https://github.com/Fox/nope" })).text, /Couldn't find/);
  });

  test("someone else's mod is pointed out, and names can't ping people", async () => {
    const result = await submit("check", {
      sender: "stranger",
      files: { "manifest.json": '{"id":"fox/trap","name":"`@everyone` [x](http://y)"}' },
    });
    assert.match(result.text, /Sent by `stranger`, but the repo belongs to `Fox`/);
    assert.match(result.text, /Mod: ` @everyone  \[x\]\(http:\/\/y\)`/);
  });
});
