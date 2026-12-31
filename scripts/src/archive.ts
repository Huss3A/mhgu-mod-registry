// Lists the files in a zip, 7z or RAR, and reads single files out of it.

import AdmZip from "adm-zip";
import SevenZip, { type SevenZipModuleFactory } from "7z-wasm";

// The package's types describe an older kind of module than the one it is.
const startSevenZip = SevenZip as unknown as SevenZipModuleFactory;

export type ArchiveFile = { path: string; size: number; read: () => Promise<Buffer> };

function openZip(data: Buffer): ArchiveFile[] {
  return new AdmZip(data)
    .getEntries()
    .filter((entry) => !entry.isDirectory)
    .map((entry) => ({
      path: entry.entryName,
      size: entry.header.size,
      read: async () => entry.getData(),
    }));
}

// Runs 7-Zip inside WebAssembly, so an untrusted archive never touches the real disk.
async function sevenZip(data: Buffer, args: string[]) {
  const output: string[] = [];
  const errors: string[] = [];
  const instance = await startSevenZip({
    print: (line) => output.push(line),
    printErr: (line) => errors.push(line),
  });
  instance.FS.writeFile("archive", data);

  // It reports failure through the exit code of the whole program, which is ours to decide.
  const exitCode = process.exitCode;
  const failed = (instance.callMain([...args, "-p", "-bsp0", "-spd", "--", "archive"]) as unknown) !== 0;
  process.exitCode = exitCode;

  if (failed) {
    throw new Error(
      errors.join().includes("password")
        ? "It's protected by a password"
        : "It isn't a working zip, 7z or RAR file",
    );
  }
  return { instance, output };
}

async function openOther(data: Buffer): Promise<ArchiveFile[]> {
  const { output } = await sevenZip(data, ["l", "-slt", "-ba", "-sccUTF-8"]);

  return output
    .join("\n")
    .split(/\n\s*\n/)
    .map((block) => new Map(block.split("\n").map((line) => {
      const [name, ...value] = line.split(" = ");
      return [name.trim(), value.join(" = ")] as const;
    })))
    .filter((file) => file.get("Path") && file.get("Folder") !== "+" && !file.get("Attributes")?.startsWith("D"))
    .map((file, index) => {
      if (file.get("Encrypted") === "+") throw new Error("It's protected by a password");
      const path = file.get("Path")!;
      return {
        path,
        size: Number(file.get("Size")),
        read: async () => {
          const { instance } = await sevenZip(data, ["e", "-y", `-oout${index}`, `-i!${path}`]);
          return Buffer.from(instance.FS.readFile(`out${index}/${path.split("/").pop()}`));
        },
      };
    });
}

export async function openArchive(data: Buffer) {
  const files = data.subarray(0, 2).toString() === "PK" ? openZip(data) : await openOther(data);
  // Some Windows tools write "\" as the separator inside zips.
  return files.map((file) => ({ ...file, path: file.path.replaceAll("\\", "/") }));
}
