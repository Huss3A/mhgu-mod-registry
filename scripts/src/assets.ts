export type Asset = {
  name: string;
  size: number;
  digest?: string | null;
  browser_download_url: string;
};

// Release files that are zips but aren't the mod itself.
const NOT_A_MOD = /installer[-_]only|(^|[-_.])(icons?|source|src|linux|macos)([-_.]|$)/i;

// "asset" in the registry entry picks a file by part of its name. Otherwise the
// shortest name wins, since variants add words ("Mod.zip", "Mod-updater.zip").
export function pickAsset(assets: Asset[], wanted?: string) {
  const zips = assets.filter(({ name }) => /\.zip$/i.test(name));
  const candidates = wanted
    ? zips.filter(({ name }) => name.toLowerCase().includes(wanted.toLowerCase()))
    : zips.filter(({ name }) => !NOT_A_MOD.test(name));

  return candidates.sort(
    (a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name),
  )[0];
}
