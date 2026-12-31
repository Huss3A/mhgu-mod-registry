# MHGU mod registry

The list behind the [MHGU mod site](https://huss3a.github.io/mhgu-mod-registry/): mods for **Monster Hunter Generations Ultimate**.
Mods stay in their creators' own GitHub repos. This repo only holds one small file per mod, and builds the site and a `mods.json` that mod managers can read.

## Get your mod listed
- **No repo yet:** use "Share a mod" on the [site](https://huss3a.github.io/mhgu-mod-registry/#share). It starts you off with the [template](https://github.com/Huss3A/mhgu-mod-template), and your mod is put up for approval by itself once it's published.
- **Already on GitHub:** [send your repo's link](https://github.com/Huss3A/mhgu-mod-registry/issues/new?template=submit-mod.yml). It needs a published release with the mod as a `.zip`, `.7z` or `.rar`.
- **Or let it be found:** add the [topic](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/classifying-your-repository-with-topics) `mhgu-mod` to your repo. Once it has a release with a readable mod file, it's put up for approval by itself.
- **Engine modules** for the PC recomp work the same way, with the topic `mhgu-module`. The file needs a folder with a `.dll` or `.so` of the same name in it, like `visuals/visuals.dll`.
- **Installers** (`.exe`, `.msi`, `.AppImage`) in the release are linked next to the mod's own file, if their name says "installer" or "setup". A mod can also come as an installer only. If it needs files from another game, say so in the form, and the site shows it.

You do this once. New releases are picked up within about an hour.

A `manifest.json` in it ([dreamSort format](https://github.com/RTHKKona/dreamSort/blob/main/MANIFEST.md)) is recommended: name, version, category and requirements are read from it.

## Pictures
Put them in a folder called `screenshots` in your repo. The site shows the first 8, in order of name (`1.png`, `2.png`), and they don't need a new release.
PNG, JPG, WebP and GIF work, up to 15 MB each. Without that folder, the pictures in your README are used.

## Known limits
- Only `.zip`, `.7z` and `.rar` files are read, without a password, and only JSON manifests. If a release has several formats, the zip is listed, because every mod manager opens those. Pre-releases are ignored.
- One file per mod. If a release has several, one with "all-in-one" in its name is picked first, then the one with the shortest name.
- GitHub pauses the hourly jobs after 60 days without any commits here. The Actions page has a button to turn them back on.
- Files over 60 MB are listed, but not looked into.

## How it works
1. A "Submit a mod" issue is checked automatically, and the result is posted as a comment. Every hour, the same is done for new repos that were made from the template or have the `mhgu-mod` or `mhgu-module` topic.
2. A maintainer adds the `approved` label. The mod is added to `registry/` and the issue closes. Closing the issue without the label turns the mod down, and it won't be brought up again by itself.
3. Every hour, the latest release of each mod is read and the site is rebuilt. If a mod's release breaks, its last good version stays listed.

In `mods.json`, only `mods` holds files that can be installed like a mod. Engine modules are under `modules`, because they belong in a different folder, and mods that only come as an installer are under `installerOnly`.

To see what's new without waiting, run "Look for mods" in the Actions tab. It lists new mods on the run's page, and only puts the ones you name up for approval.

| Folder | What |
|---|---|
| `registry/` | One file per listed mod: its ID and repo. Delete a file to remove the mod |
| `site/` | The website |
| `scripts/` | Builds `mods.json` and checks submissions |
| `template/` | Source of the template repo |
| `config.json` | The repos the site links to |

## Build
Needs Node 22.18 or newer, and Python 3 for the template's test.

    cd scripts
    npm ci
    npm run build-list
    npm run build-site
    npm test
    python ../tests/test_publish.py

The finished site is in `output/`. Set `GH_TOKEN` to go past GitHub's 60 requests an hour.

## License
Copyright (c) 2026 Huss3A. [CC BY-NC 4.0](LICENSE): use, change and share it, give credit to Huss3A, don't sell it.
Parts of `scripts/` come from the [Outer Wilds Mod Database](https://github.com/ow-mods/ow-mod-db) and keep its MIT license ([LICENSE-OuterWildsModDB-MIT.txt](LICENSE-OuterWildsModDB-MIT.txt)).
Listed mods belong to their creators. No game data is included. Not affiliated with Capcom.
