// Runs at the end of a package build, and again before the package is packed, and makes the emitted types work in
// the projects that install the package.
//
// TypeScript names some o1js types by their path, "node_modules/o1js/dist/...". Most projects can't resolve that path,
// and the type then silently becomes `any`. The types that "o1js" exports get that name. The internal ones have no
// other name: they get a relative path, which works when o1js, a peer dependency, is installed next to @silvana-one.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const PUBLIC = '"node_modules/o1js/dist/node/index.js"';
const INTERNAL = '"node_modules/o1js/';
// "o1js" exports the instance types of these classes, but not the classes themselves, so `typeof import()` stays as it is
const EXPORTED =
  /(?<!typeof )import\("node_modules\/o1js\/dist\/node\/lib\/provable\/(?:field|bool|types\/provable-intf)\.js"\)\.(Field|Bool|Provable)\b/g;

for (const folder of ["dist/node", "dist/web"]) {
  for (const name of readdirSync(folder, { recursive: true })) {
    if (!name.endsWith(".d.ts")) continue;
    const file = path.join(folder, name);
    const installedFolder = path.join(
      "@silvana-one",
      "package",
      path.dirname(file)
    );
    const o1js = path
      .relative(installedFolder, "o1js")
      .replaceAll(path.sep, "/");
    const before = readFileSync(file, "utf8");
    const after = before
      .replaceAll(PUBLIC, '"o1js"')
      .replaceAll(EXPORTED, 'import("o1js").$1')
      .replaceAll(INTERNAL, `"${o1js}/`);
    if (after.includes('"node_modules/'))
      throw new Error(`${file} refers to a path inside node_modules`);
    if (after !== before) writeFileSync(file, after);
  }
}
