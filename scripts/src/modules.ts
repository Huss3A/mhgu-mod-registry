// Recognises engine modules: native add-ons for the PC recomp, which don't go where mods go.

import { openArchive } from "./archive.ts";

const LIBRARY = /\.(dll|so)$/i;
const MOD_CONTENT = /(^|\/)(romfs|exefs|nativeNX)\/|\.nro$/i;

export async function inspectLibraries(archive: Buffer) {
  const paths = (await openArchive(archive)).map((file) => file.path);
  const libraries = paths.filter((path) => LIBRARY.test(path));
  // The game loads engine_modules/<name>/<name>.dll, or .so on Linux.
  const loadable = libraries.some((path) => {
    const [file, folder] = path.toLowerCase().split("/").reverse();
    return !folder || file.replace(LIBRARY, "") === folder;
  });
  return { libraries, isModule: loadable && !paths.some((path) => MOD_CONTENT.test(path)) };
}
