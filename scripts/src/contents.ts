// Tells mods, engine modules and installers apart by what's in the file.

import { openArchive } from "./archive.ts";
import { INSTALLER_WORD, PROGRAM } from "./assets.ts";

const LIBRARY = /\.(dll|so)$/i;
const MOD_CONTENT = /(^|\/)(romfs|exefs|nativeNX)\/|\.nro$/i;

export async function inspectContents(archive: Buffer, archiveName: string) {
  const paths = (await openArchive(archive)).map((file) => file.path);
  const hasModContent = paths.some((path) => MOD_CONTENT.test(path));
  const libraries = paths.filter((path) => LIBRARY.test(path));
  const programs = paths.filter((path) => PROGRAM.test(path));

  // An installer may carry parts of the mod with it, so then its name has to say what it is.
  const isInstaller = programs.length > 0 && (!hasModContent || INSTALLER_WORD.test(archiveName));
  // The game loads engine_modules/<name>/<name>.dll, or .so on Linux.
  const loadable = libraries.some((path) => {
    const [file, folder] = path.toLowerCase().split("/").reverse();
    return !folder || file.replace(LIBRARY, "") === folder;
  });
  return {
    // Things in the file that run on a PC, outside the game.
    programs: [...programs, ...libraries],
    isInstaller,
    isModule: loadable && !hasModContent && !isInstaller,
  };
}
