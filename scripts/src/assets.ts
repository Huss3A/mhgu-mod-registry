export type Asset = {
  name: string;
  size: number;
  digest?: string | null;
  browser_download_url: string;
};

const ARCHIVE = /\.(zip|7z|rar)$/i;
// Archives in a release that aren't the mod itself.
const NOT_A_MOD = /installer[-_]only|(^|[-_.])(icons?|source|src|linux|macos)([-_.]|$)/i;

// "asset" in the registry entry picks a file by part of its name. Otherwise the
// shortest name wins (zips first, because every mod manager opens those), since variants add words ("Mod.zip", "Mod-updater.zip").
export function pickAsset(assets: Asset[], wanted?: string) {
  const archives = assets.filter(({ name }) => ARCHIVE.test(name));
  const isZip = (asset: Asset) => Number(/\.zip$/i.test(asset.name));
  const candidates = wanted
    ? archives.filter(({ name }) => name.toLowerCase().includes(wanted.toLowerCase()))
    : archives.filter(({ name }) => !NOT_A_MOD.test(name));

  return candidates.sort(
    (a, b) => isZip(b) - isZip(a) || a.name.length - b.name.length || a.name.localeCompare(b.name),
  )[0];
}
