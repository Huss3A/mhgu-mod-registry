const CATEGORIES = {
  frameworks: "Frameworks", ui: "Interface", qol: "Quality of life", gameplay: "Gameplay",
  quests: "Quests", weapons: "Weapons", monsters: "Monsters", follower: "Palicoes",
  textures: "Textures", skins: "Skins", music: "Music", bugfixes: "Bug fixes", module: "Engine modules", installer: "Installers", "": "Other",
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

function sizeText(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

const targetText = (targets) =>
  targets.map((target) => TARGETS[target] ?? target).join(", ");

let mods = [];

function matches(mod) {
  const words = $("q").value.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [mod.name, mod.id, mod.description, ...mod.authors].join(" ").toLowerCase();
  const target = $("target").value;
  const category = $("category").value;
  return (
    words.every((word) => text.includes(word)) &&
    // A mod that doesn't say where it works is shown everywhere, as in dreamSort.
    (!target || !mod.targets.length || mod.targets.includes(target)) &&
    (!category || (categoryOf(mod) || "other") === category)
  );
}

const SORTS = {
  new: (a, b) => b.releasedAt.localeCompare(a.releasedAt),
  top: (a, b) => b.downloadCount - a.downloadCount,
  name: (a, b) => a.name.localeCompare(b.name),
};

function ruleText(rule) {
  const version = typeof rule === "string" ? rule : rule?.version ?? "*";
  const targets = typeof rule === "object" && Array.isArray(rule?.targets) ? rule.targets : [];
  const wording = version === "*" ? "" : ` ${version.replace(/^>=\s*(.+)$/, "$1 or newer")}`;
  return `${wording}${targets.length ? ` (${targetText(targets)} only)` : ""}`;
}

function relations(label, map) {
  const parts = Object.entries(map).flatMap(([id, rule]) => {
    const listed = mods.find((mod) => mod.id === id);
    const name = listed
      ? el("a", { href: `#mod/${id}`, textContent: listed.name })
      : id === FORGE
        ? link("https://github.com/Fexty12573/forge/releases", "Forge")
        : id;
    return ["; ", name, ruleText(rule)];
  });
  return parts.length ? el("p", { className: "needs" }, el("b", { textContent: label }), " ", ...parts.slice(1), ".") : null;
}

// Installers for ARM are left to the GitHub page, since few people need one.
function installerLinks(mod) {
  const names = { windows: "Windows installer", linux: "Linux installer" };
  const others = (mod.installers ?? []).filter(({ arch, download }) => arch === "x64" && download !== mod.download);
  return Object.keys(names).map((platform) => {
    const installer = others.find((item) => item.platform === platform);
    return installer ? link(installer.download, names[platform]) : null;
  });
}

function entry(mod) {
  const category = categoryOf(mod);
  const facts = [
    category && CATEGORIES[category],
    mod.targets.length ? `Plays on ${targetText(mod.targets)}` : "",
    `Updated ${dateText(mod.releasedAt)}`,
    `${number.format(mod.downloadCount)}\u00a0${mod.downloadCount === 1 ? "download" : "downloads"}`,
  ].filter(Boolean);

  const text = el("div", { className: "text" },
    el("h3", { textContent: mod.name }),
    el("p", { className: "soft", textContent: `by ${mod.authors.join(", ")}` }),
    el("p", { className: "about", textContent: mod.description }),
    category === "module" ? el("p", { className: "needs" }, el("b", { textContent: "Engine module:" }),
      " goes in the engine_modules folder, not with your mods. It runs as a program on your PC, so only use it if you trust its creator.") : null,
    category === "installer" ? el("p", { className: "needs" }, el("b", { textContent: "Installer:" }),
      " a program you run on your PC, so only use it if you trust its creator. Mod managers can't install this one.") : null,
    mod.ownFiles ? el("p", { className: "needs" }, el("b", { textContent: "Needs your own copy of" }), ` ${mod.ownFiles}.`) : null,
    relations("Needs", mod.requires),
    relations("Doesn't work with", mod.conflicts),
    mod.hasManifest ? null : el("p", { className: "needs", textContent: "Check its GitHub page for what it needs." }),
    el("div", { className: "get" },
      link(mod.download, category === "installer" ? "Download installer" : "Download", "download"),
      el("span", { textContent: `Version ${mod.version}, ${sizeText(mod.size)}` }),
      ...installerLinks(mod),
      link(`https://github.com/${mod.owner}/${mod.repo}`, "GitHub page"),
      link(mod.gamebanana, "GameBanana page")),
    el("p", { className: "soft", textContent: `${facts.join(". ")}.` }));

  return el("article", { id: `mod/${mod.id}`, className: mod.pictures?.length ? "" : "plain" },
    text,
    gallery(mod));
}

// Pictures sit side by side in a strip that can be swiped. The arrows move it one picture along.
function gallery(mod) {
  const files = mod.pictures ?? [];
  if (!files.length) return null;
  const strip = el("div", { className: "strip" }, ...files.map((src, index) =>
    el("img", { src, alt: `Picture ${index + 1} of ${mod.name}`, loading: "lazy" })));
  if (files.length === 1) return el("div", { className: "pictures" }, strip);

  // Remembers where it's heading, so quick clicks count even while a picture is still sliding in.
  let current = 0;
  const count = el("span", { className: "count" });
  const show = (index) => {
    current = index;
    count.textContent = `${index + 1} / ${files.length}`;
  };
  const arrow = (step, name, symbol) => el("button", {
    type: "button", className: `arrow ${name.toLowerCase()}`, ariaLabel: `${name} picture of ${mod.name}`, textContent: symbol,
    onclick: () => {
      show((current + step + files.length) % files.length);
      strip.scrollTo({ left: current * strip.clientWidth });
    },
  });
  // After a swipe, or a change of view, count from the picture that's really showing.
  let settled;
  const settle = () => {
    clearTimeout(settled);
    settled = setTimeout(() => {
      if (strip.clientWidth) show(Math.round(strip.scrollLeft / strip.clientWidth));
    }, 150);
  };
  strip.addEventListener("scroll", settle, { passive: true });
  new ResizeObserver(settle).observe(strip);
  show(0);
  return el("div", { className: "pictures" }, strip, arrow(-1, "Previous", "‹"), arrow(1, "Next", "›"), count);
}

function render() {
  const shown = mods.filter(matches).sort(SORTS[$("sort").value]);
  $("list").replaceChildren(...shown.map(entry));
  $("status").textContent = shown.length ? `${shown.length} ${shown.length === 1 ? "mod" : "mods"}` : "No mods match. Try fewer words or another category.";
}

// The chosen view is remembered, unless the browser doesn't allow storage.
function setView(view) {
  $("list").className = view;
  try { localStorage.setItem("view", view); } catch {}
}
let savedView;
try { savedView = localStorage.getItem("view"); } catch {}
const viewInputs = [...document.getElementsByName("view")];
(viewInputs.find((input) => input.value === savedView) ?? viewInputs[0]).checked = true;
setView(viewInputs.find((input) => input.checked).value);
$("views").addEventListener("change", (event) => setView(event.target.value));

// Links such as #mod/kat/late-join go to that mod, even if a filter was hiding it.
function goToMod() {
  const id = decodeURIComponent(location.hash).match(/^#mod\/(.+)$/)?.[1];
  if (!mods.some((mod) => mod.id === id)) return;
  if (!$(`mod/${id}`)) {
    $("filters").reset();
    render();
  }
  $(`mod/${id}`).scrollIntoView();
}

addEventListener("hashchange", goToMod);
$("filters").addEventListener("input", render);
$("filters").addEventListener("submit", (event) => event.preventDefault());

const slugOf = (name) =>
  name.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "my-mhgu-mod";

// config.json names the repos behind "Share a mod".
const readConfig = async () => {
  const response = await fetch("config.json");
  return response.ok ? response.json() : {};
};
const config = await readConfig().catch(() => ({}));
if (config.registry) {
  $("listed").replaceChildren("Already on GitHub? ",
    link(`https://github.com/${config.registry}/issues/new?template=submit-mod.yml`, "Send us the link"), ", or add the topic ", el("b", { textContent: "mhgu-mod" }),
    " to your repo and we'll find it within a few hours.");
}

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
  const list = await response.json();
  mods = [...list.mods,
    ...(list.modules ?? []).map((module) => ({ ...module, category: "module" })),
    ...(list.installerOnly ?? []).map((installer) => ({ ...installer, category: "installer" }))];
  const used = Object.keys(CATEGORIES).filter((key) => mods.some((mod) => categoryOf(mod) === key));
  $("category").append(...used.map((key) => new Option(CATEGORIES[key], key || "other")));
  render();
  goToMod();
} catch (error) {
  console.error(error);
  $("status").textContent = "The mod list didn't load. Refresh the page to try again.";
}
