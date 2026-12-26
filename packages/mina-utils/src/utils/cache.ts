import type { Cache } from "o1js";

/**
 * A cache for `compile()` in a folder that several processes can use at the same time, for example jobs
 * in the cloud. It works only in Node.js.
 *
 * `Cache.FileSystem()` of o1js writes two files for a key, the header and then the data, so another process
 * can read a header together with incomplete or old data. This cache writes one file for each version of a key,
 * under a temporary name, and then renames it. A reader gets either the complete data or nothing.
 *
 * The files are not compatible with `Cache.FileSystem()`, and old versions stay in the folder.
 * Use a new folder for each version of o1js.
 *
 * @param cacheDirectory - The folder, it is created with the first write.
 * @param options.readOnly - True if the folder must not be changed.
 */
export function atomicFileSystemCache(
  cacheDirectory: string,
  options: { readOnly?: boolean } = {}
): Cache {
  // not imported, so that the package can be bundled for the browser
  const fs = process.getBuiltinModule("node:fs");
  const { join } = process.getBuiltinModule("node:path");
  const { randomUUID } = process.getBuiltinModule("node:crypto");

  return {
    canWrite: options.readOnly !== true,
    cacheDirectory,
    read({ uniqueId }) {
      try {
        return new Uint8Array(fs.readFileSync(join(cacheDirectory, uniqueId)));
      } catch (error: any) {
        if (error?.code === "ENOENT") return undefined;
        throw error;
      }
    },
    write({ uniqueId }, data) {
      if (options.readOnly) throw new Error("The cache is read-only");
      fs.mkdirSync(cacheDirectory, { recursive: true });
      const path = join(cacheDirectory, uniqueId);
      const temporaryPath = `${path}.${randomUUID()}.tmp`;
      try {
        fs.writeFileSync(temporaryPath, data);
        fs.renameSync(temporaryPath, path);
      } catch (error) {
        fs.rmSync(temporaryPath, { force: true });
        throw error;
      }
    },
  };
}
