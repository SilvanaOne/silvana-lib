// Packs all packages, installs them in an empty project outside of the repo, and checks that they work there.
// Run it after `npm run build`. It publishes nothing.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

const TYPESCRIPT = ["5.9", "6.0"];
const MODULES = {
  nodenext: { module: "nodenext" },
  bundler: { module: "esnext", moduleResolution: "bundler" },
};

/** All the files that can be in a package. */
const ALLOWED_FILES = [
  /^(package\.json|README\.md|CHANGELOG\.md|LICENSE)$/,
  /^src\/(.+\/)?([\w-]+(\.gen|_pb)?\.ts|README\.md|LICENSE)$/,
  /^dist\/(node|web)\/(.+\/)?[\w-]+(\.gen|_pb)?\.(js|js\.map|d\.ts)$/,
  /^dist\/node\/index\.cjs$/,
];
const FORBIDDEN_FOLDERS = /(^|\/)(tests?|coverage|cache|node_modules)\//;
const REQUIRED_FILES = [
  "README.md",
  "dist/node/index.js",
  "dist/node/index.cjs",
  "dist/node/index.d.ts",
  "dist/web/index.js",
];

const repo = process.cwd();
const problems: string[] = [];

function run(command: string, args: string[], cwd: string) {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: Infinity,
  });
  return {
    ok: status === 0,
    stdout,
    output: `${error ?? ""}${stdout}${stderr}`,
  };
}

function runOrStop(command: string, args: string[], cwd: string) {
  const result = run(command, args, cwd);
  if (!result.ok)
    throw new Error(`${command} ${args[0]} failed:\n${result.output}`);
  return result;
}

function readJson(file: string) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Packs and installs the packages, and returns their names. */
function install(project: string): string[] {
  const tarballs = path.join(project, "tarballs");
  mkdirSync(tarballs);
  const { workspaces, version } = readJson("package.json");
  runOrStop(
    "npm",
    ["pack", "--workspaces", "--pack-destination", tarballs],
    repo
  );
  const files = readdirSync(tarballs).map((file) => `./tarballs/${file}`);
  if (files.length !== workspaces.length)
    throw new Error(`${workspaces.length} packages, but ${files.length} files`);

  writeFileSync(
    path.join(project, "package.json"),
    JSON.stringify({ private: true, type: "module" })
  );
  runOrStop(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      ...files,
      "@types/node@26",
      ...TYPESCRIPT.map((ts) => `typescript-${ts}@npm:typescript@~${ts}.0`),
    ],
    project
  );

  const names: string[] = workspaces.map(
    (folder: string) => readJson(`${folder}/package.json`).name
  );
  // npm must take our packages from the files, not from the registry, and only once
  const { packages } = readJson(path.join(project, "package-lock.json"));
  for (const name of names) {
    const installed = Object.entries<{ version: string; resolved: string }>(
      packages
    ).filter(([folder]) => folder.endsWith(`node_modules/${name}`));
    if (
      installed.length !== 1 ||
      installed[0][1].version !== version ||
      !installed[0][1].resolved.startsWith("file:tarballs/")
    )
      problems.push(
        `${name}: wrong copies are installed: ${JSON.stringify(installed)}`
      );
  }
  return names;
}

/** Checks which files are in the package, and what is in them. */
function checkFiles(name: string, folder: string) {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => path.relative(folder, file).replaceAll(path.sep, "/"));
  for (const file of REQUIRED_FILES)
    if (!files.includes(file)) problems.push(`${name}: no ${file}`);

  const manifest = readJson(path.join(folder, "package.json"));
  const declared = Object.keys({
    ...manifest.dependencies,
    ...manifest.peerDependencies,
  });
  const undeclared = new Set<string>();
  for (const file of files) {
    if (
      !ALLOWED_FILES.some((allowed) => allowed.test(file)) ||
      FORBIDDEN_FOLDERS.test(file)
    )
      problems.push(`${name}: ${file} does not belong in the package`);
    const text = readFileSync(path.join(folder, file), "utf8");
    if (
      [repo, homedir()].some((local) => text.includes(local)) ||
      /(\/Users|\/home|[A-Z]:\\+Users)[\\/]+\w/.test(text)
    )
      problems.push(`${name}: ${file} has a path of a computer`);
    if (!/^dist\/.*\.(js|cjs|ts)$/.test(file)) continue;
    for (const [, specifier] of text.matchAll(
      /\b(?:from|import|require)\s*\(?\s*"([^".\s][^"\s]*)"/g
    )) {
      const needed = specifier
        .split("/")
        .slice(0, specifier.startsWith("@") ? 2 : 1)
        .join("/");
      if (!isBuiltin(specifier) && !declared.includes(needed))
        undeclared.add(needed);
    }
  }
  for (const needed of undeclared)
    problems.push(`${name}: ${needed} is imported, but not in package.json`);
}

/** Loads the package with `import` and with `require()`, and returns the names of its exports. */
function checkLoading(name: string, project: string): string[] {
  const load = (kind: string, expression: string) => {
    const code = `const exports_ = ${expression}; process.stdout.write("\\n" + JSON.stringify(Object.keys(exports_).sort()), () => process.exit())`;
    const args = [`--input-type=${kind}`, "--eval", code];
    const { ok, stdout, output } = run(process.execPath, args, project);
    if (!ok) {
      problems.push(`${name}: cannot be loaded as ${kind}:\n${output}`);
      return [];
    }
    return JSON.parse(stdout.slice(stdout.lastIndexOf("\n"))) as string[];
  };
  const imported = load("module", `await import("${name}")`);
  const required = load("commonjs", `require("${name}")`);
  if (imported.length === 0) problems.push(`${name}: no exports`);
  if (imported.join() !== required.join())
    problems.push(`${name}: import and require() give different exports`);
  return imported;
}

/** Checks that every export has a type, and that the declarations of our packages have no errors. */
function checkTypes(exportsOf: Map<string, string[]>, project: string) {
  const folder = path.join(project, "types");
  mkdirSync(folder);
  for (const [name, names] of exportsOf) {
    const lines = names.map(
      (key) =>
        `export const ${key}: Check<"${key}", typeof exports_.${key}> = "ok";`
    );
    const file = path.join(folder, name.split("/")[1]);
    const check =
      'type Check<Name extends string, T> = 0 extends 1 & T ? `${Name} is any` : "ok";';
    writeFileSync(
      `${file}.ts`,
      [`import * as exports_ from "${name}";`, check, ...lines].join("\n")
    );
    writeFileSync(
      `${file}-cjs.cts`,
      [`import exports_ = require("${name}");`, check, ...lines].join("\n")
    );
  }
  for (const [mode, options] of Object.entries(MODULES)) {
    const config = path.join(folder, `tsconfig.${mode}.json`);
    writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: {
          target: "es2024",
          ...options,
          types: ["node"],
          strict: true,
          noEmit: true,
        },
        // a bundler does not need the files for require()
        include: mode === "nodenext" ? ["*.ts", "*.cts"] : ["*.ts"],
      })
    );
    for (const version of TYPESCRIPT) {
      const tsc = path.join(
        project,
        `node_modules/typescript-${version}/bin/tsc`
      );
      const { ok, output } = run(
        process.execPath,
        [tsc, "--project", config, "--pretty", "false"],
        project
      );
      // The declarations of other packages can have errors that we cannot correct
      const errors = output
        .split("\n")
        .filter((line) => line.includes("error TS"));
      const ours = errors.filter(
        (line) =>
          !line.startsWith("node_modules/") ||
          line.startsWith("node_modules/@silvana-one/")
      );
      if (!ok && errors.length === 0)
        problems.push(`TypeScript ${version}, ${mode}:\n${output}`);
      for (const error of ours)
        problems.push(`TypeScript ${version}, ${mode}: ${error}`);
      console.log(
        `TypeScript ${version}, ${mode}: ${ours.length} errors in our packages, ` +
          `${errors.length - ours.length} in others`
      );
    }
  }
}

const project = realpathSync(
  mkdtempSync(path.join(tmpdir(), "check-packages-"))
);
console.log(`Installing the packages in ${project}`);
const names = install(project);
const exportsOf = new Map<string, string[]>();
for (const name of names) {
  checkFiles(name, path.join(project, "node_modules", name));
  exportsOf.set(name, checkLoading(name, project));
  console.log(`${name}: ${exportsOf.get(name)!.length} exports`);
}
checkTypes(exportsOf, project);

if (problems.length > 0) {
  console.error(`\n${problems.length} problems:\n${problems.join("\n")}`);
  console.error(`\nThe project is still in ${project}`);
  process.exitCode = 1;
} else {
  rmSync(project, { recursive: true });
  console.log(`\nAll ${names.length} packages are fine`);
}
