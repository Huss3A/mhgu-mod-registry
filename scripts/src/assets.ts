export type Asset = {
  name: string;
  size: number;
  digest?: string | null;
  browser_download_url: string;
};

const ARCHIVE = /\.(zip|7z|rar)$/i;
export const PROGRAM = /\.(exe|msi|appimage)$/i;
export const INSTALLER_WORD = /installer|(^|[-_. ])setup([-_. ]|$)/i;
// Archives in a release that aren't the mod itself.
const NOT_A_MOD = /installer|(^|[-_.])(icons?|source|src|linux|macos)([-_.]|$)/i;

// "asset" in the registry entry picks a file by part of its name. Otherwise the
// complete one wins, then a zip because every mod manager opens those, then the
// shortest name, since variants add words ("Mod.zip", "Mod-updater.zip").
export function pickAsset(assets: Asset[], wanted?: string) {
  const archives = assets.filter(({ name }) => ARCHIVE.test(name));
  const isComplete = (asset: Asset) => Number(/all[-_]in[-_]one/i.test(asset.name));
  const isZip = (asset: Asset) => Number(/\.zip$/i.test(asset.name));
  const candidates = wanted
    ? archives.filter(({ name }) => name.toLowerCase().includes(wanted.toLowerCase()))
    : archives.filter(({ name }) => !NOT_A_MOD.test(name));

  return candidates.sort(
    (a, b) => isComplete(b) - isComplete(a) || isZip(b) - isZip(a) || a.name.length - b.name.length || a.name.localeCompare(b.name),
  )[0];
}

export type Installer = {
  platform: "windows" | "linux";
  arch: "x64" | "arm64";
  name: string;
  download: string;
  size: number;
  sha256?: string;
};

// The installers in a release, the most common kind first. Next to a normal mod file,
// a program only counts if it says it's an installer. It could be any other tool.
export function findInstallers(assets: Asset[], hasModFile: boolean): Asset[] {
  const rank = ({ name }: Asset) =>
    (PROGRAM.test(name) ? 0 : 4) + (/\.appimage$/i.test(name) ? 2 : 0) + (isArm(name) ? 1 : 0);
  return assets
    .filter(({ name }) =>
      PROGRAM.test(name)
        ? !hasModFile || INSTALLER_WORD.test(name)
        : !hasModFile && ARCHIVE.test(name) && /installer(?![-_]only)/i.test(name),
    )
    .sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length);
}

const isArm = (name: string) => /arm64|aarch64/i.test(name);

export function describeInstaller(asset: Asset): Installer {
  return {
    platform: /\.appimage$|linux/i.test(asset.name) ? "linux" : "windows",
    arch: isArm(asset.name) ? "arm64" : "x64",
    name: asset.name,
    download: asset.browser_download_url,
    size: asset.size,
    sha256: asset.digest?.startsWith("sha256:") ? asset.digest.slice(7) : undefined,
  };
}
