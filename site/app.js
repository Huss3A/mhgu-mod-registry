const CATEGORIES = {
  frameworks: "Frameworks", ui: "Interface", qol: "Quality of life", gameplay: "Gameplay",
  quests: "Quests", weapons: "Weapons", monsters: "Monsters", follower: "Palicoes",
  textures: "Textures", skins: "Skins", music: "Music", bugfixes: "Bug fixes", "": "Other",
};
const TARGETS = { game: "Switch and emulators", recomp: "PC recomp" };
const FORGE = "fexty12573/forge";

const $ = (id) => document.getElementById(id);
const categoryOf = (mod) => (mod.category in CATEGORIES ? mod.category : "");
const number = new Intl.NumberFormat();
const dateText = (iso) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

// Everything in mods.json was written by mod authors, so it only ever becomes text, never HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child != null));
  return node;
}

function link(url, text, className = "") {
  if (!/^https:\/\//i.test(url ?? "")) return null;
  return el("a", { href: url, textContent: text, className, rel: "noopener" });
}

function picture(mod) {
  if (mod.thumbnail) {
    return el("img", { className: "pic", src: mod.thumbnail, alt: "", loading: "lazy" });
  }
  return el("span", { className: "pic blank", ariaHidden: "true", textContent: [...mod.name][0] });
}

function sizeText(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

const targetText = (targets) =>
  targets.map((target) => TARGETS[target] ?? target).join(", ");

let mods = [];
let category = null;

function matches(mod, ignoreCategory) {
  const words = $("q").value.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [mod.name, mod.id, mod.description, ...mod.authors].join(" ").toLowerCase();
  const target = $("target").value;
  return (
    words.every((word) => text.includes(word)) &&
    // A mod that doesn't say where it works is shown everywhere, as in dreamSort.
    (!target || !mod.targets.length || mod.targets.includes(target)) &&
    (ignoreCategory || category === null || categoryOf(mod) === category)
  );
}

const SORTS = {
  new: (a, b) => b.releasedAt.localeCompare(a.releasedAt),
  top: (a, b) => b.downloadCount - a.downloadCount,
  name: (a, b) => a.name.localeCompare(b.name),
};

function card(mod) {
  return el("a", { className: "card", href: `#mod/${mod.id}` },
    picture(mod),
    el("div", {},
      el("h3", { textContent: mod.name }),
      el("p", { className: "by", textContent: `by ${mod.authors.join(", ")}` }),
      el("p", { className: "about", textContent: mod.description || "No description yet." }),
      el("p", { className: "meta" },
        el("b", { textContent: CATEGORIES[categoryOf(mod)] }),
        el("span", { textContent: `Version ${mod.version}` }),
        el("span", { textContent: `${number.format(mod.downloadCount)} downloads` }),
        el("span", { textContent: dateText(mod.releasedAt) }))));
}

function render() {
  const inScope = mods.filter((mod) => matches(mod, true));
  const chip = (value, label, count) => {
    const button = el("button", { type: "button", ariaPressed: String(category === value) },
      label, el("small", { textContent: count }));
    button.dataset.category = value ?? "all";
    button.onclick = () => {
      category = value;
      render();
      $("chips").querySelector("[aria-pressed=true]")?.focus();
    };
    return button;
  };
  const used = Object.keys(CATEGORIES).filter((key) => mods.some((mod) => categoryOf(mod) === key));
  $("chips").replaceChildren(
    chip(null, "All", inScope.length),
    ...used.map((key) =>
      chip(key, CATEGORIES[key], inScope.filter((mod) => categoryOf(mod) === key).length)));

  const shown = mods.filter((mod) => matches(mod)).sort(SORTS[$("sort").value]);
  $("grid").replaceChildren(...shown.map(card));
  $("status").textContent = shown.length
    ? `${shown.length} ${shown.length === 1 ? "mod" : "mods"}`
    : "No mods match. Try fewer words or another category.";
}

function ruleText(rule) {
  const version = typeof rule === "string" ? rule : rule?.version ?? "*";
  const targets = typeof rule === "object" && Array.isArray(rule?.targets) ? rule.targets : [];
  const wording = version === "*" ? "any version" : version.replace(/^>=\s*(.+)$/, "$1 or newer");
  return `, ${wording}${targets.length ? ` (${targetText(targets)} only)` : ""}`;
}

function relations(map) {
  return Object.entries(map).map(([id, rule]) => {
    const listed = mods.find((mod) => mod.id === id);
    const name = listed
      ? el("a", { href: `#mod/${id}`, textContent: listed.name })
      : id === FORGE
        ? link("https://github.com/Fexty12573/forge/releases", "Forge")
        : id;
    return el("div", {}, name, ruleText(rule));
  });
}

function showDetail() {
  const dialog = $("detail");
  const id = decodeURIComponent(location.hash).match(/^#mod\/(.+)$/)?.[1];
  const mod = id && mods.find((item) => item.id === id);
  if (!mod) return dialog.open && dialog.close();

  const rows = [
    ["Version", [`${mod.version}, ${dateText(mod.releasedAt)}`]],
    ["Plays on", [mod.targets.length ? targetText(mod.targets) : "Not stated by the creator"]],
    ["Needs", relations(mod.requires)],
    ["Clashes with", relations(mod.conflicts)],
    ["File", [`${mod.asset}, ${sizeText(mod.size)}`]],
    ["Downloads", [number.format(mod.downloadCount)]],
  ].filter(([, value]) => value.length);

  dialog.replaceChildren(
    el("button", { className: "close", ariaLabel: "Close", textContent: "×", onclick: () => dialog.close() }),
    picture(mod),
    el("div", { className: "body" },
      el("h2", { id: "dName", textContent: mod.name }),
      el("p", { className: "by", textContent: `by ${mod.authors.join(", ")}` }),
      el("p", { textContent: mod.description || "No description yet." }),
      el("dl", {}, ...rows.flatMap(([term, value]) => [
        el("dt", { textContent: term }), el("dd", {}, ...value)])),
      el("div", { className: "acts" },
        link(mod.download, "Download", "btn"),
        link(`https://github.com/${mod.owner}/${mod.repo}`, "View on GitHub"),
        link(mod.gamebanana, "GameBanana page")),
      mod.hasManifest ? null : el("p", { className: "note",
        textContent: "We couldn't read a manifest for this mod, so check its GitHub page for what it needs." })));
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

$("detail").addEventListener("close", () => {
  if (location.hash.startsWith("#mod/")) history.replaceState(null, "", location.pathname + location.search);
});
$("detail").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) event.currentTarget.close();
});
addEventListener("hashchange", showDetail);
addEventListener("popstate", showDetail);
$("tools").addEventListener("input", render);
$("tools").addEventListener("submit", (event) => event.preventDefault());

const slugOf = (name) =>
  name.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "my-mhgu-mod";

// config.json names the repos behind the "Share a mod" steps. Until both are filled in, the page says so.
const readConfig = async () => {
  const response = await fetch("config.json");
  return response.ok ? response.json() : {};
};
const config = await readConfig().catch(() => ({}));
$("preview").hidden = Boolean(config.template && config.registry);
if (config.registry) {
  $("listed").replaceChildren("Already have your mod on GitHub? ",
    link(`https://github.com/${config.registry}/issues/new?template=submit-mod.yml`, "Ask for it to be listed"), ".");
}

$("modName").addEventListener("input", (event) => {
  $("slug").textContent = event.target.value ? slugOf(event.target.value) : "your-mod-name";
});
$("new").addEventListener("reset", () => { $("slug").textContent = "your-mod-name"; });
$("new").addEventListener("submit", (event) => {
  event.preventDefault();
  const query = new URLSearchParams({
    owner: "@me",
    name: slugOf($("modName").value),
    description: $("modAbout").value.replace(/\s+/g, " ").trim(),
    visibility: "public",
  });
  if (config.template) {
    const [owner, name] = config.template.split("/");
    query.set("template_owner", owner);
    query.set("template_name", name);
  }
  open(`https://github.com/new?${query}`, "_blank", "noopener");
});

try {
  const response = await fetch("mods.json");
  if (!response.ok) throw new Error(response.status);
  mods = (await response.json()).mods;
  render();
  showDetail();
} catch (error) {
  console.error(error);
  $("status").textContent = "The mod list didn't load. Refresh the page to try again.";
}
