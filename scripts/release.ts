// Builds all packages and publishes them to npm, each one after the packages that it depends on.
// Packages whose version is already published are skipped. So if the script stops half way, run it again.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";

type Dependencies = Record<string, string>;

interface Manifest {
  name: string;
  version: string;
  workspaces?: string[];
  dependencies?: Dependencies;
  devDependencies?: Dependencies;
  peerDependencies?: Dependencies;
  optionalDependencies?: Dependencies;
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** Returns what is wrong with the versions in the package.json files and in package-lock.json. */
function findVersionProblems(manifests: Map<string, Manifest>): string[] {
  const problems: string[] = [];
  const names = new Set([...manifests.values()].map(({ name }) => name));
  const { version } = manifests.get("")!;
  const lock = readJson<{ packages: Record<string, Partial<Manifest>> }>(
    "package-lock.json"
  );
  for (const [folder, manifest] of manifests) {
    const file = folder === "" ? "package.json" : `${folder}/package.json`;
    if (manifest.version !== version)
      problems.push(`${file} has the version ${manifest.version}`);
    const locked = lock.packages[folder];
    if (locked?.version !== manifest.version)
      problems.push(
        `package-lock.json has the version ${locked?.version} for ${manifest.name}`
      );
    for (const field of DEPENDENCY_FIELDS) {
      const dependencies = manifest[field] ?? {};
      for (const [name, range] of Object.entries(dependencies))
        if (names.has(name) && range !== version)
          problems.push(`${file} needs ${name} ${range} in ${field}`);
      if (!isDeepStrictEqual(dependencies, locked?.[field] ?? {}))
        problems.push(
          `package-lock.json has other ${field} for ${manifest.name}`
        );
    }
  }
  return problems;
}

/** Returns the names of the packages, each one after the packages that it depends on. */
function sortByDependencies(packages: Manifest[]): string[] {
  const sorted: string[] = [];
  let rest = packages;
  while (rest.length > 0) {
    const waiting = new Set(rest.map(({ name }) => name));
    const ready = rest.filter(({ dependencies, peerDependencies }) =>
      Object.keys({ ...dependencies, ...peerDependencies }).every(
        (name) => !waiting.has(name)
      )
    );
    if (ready.length === 0)
      throw new Error(`These packages need each other: ${[...waiting]}`);
    sorted.push(...ready.map(({ name }) => name));
    rest = rest.filter((manifest) => !ready.includes(manifest));
  }
  return sorted;
}

function checkGit(): void {
  const { status, stdout, stderr } = spawnSync(
    "git",
    ["status", "--porcelain"],
    { encoding: "utf8" }
  );
  if (status !== 0) throw new Error(`git status failed: ${stderr}`);
  if (stdout !== "")
    throw new Error(`Commit or remove these changes first:\n${stdout}`);
}

/** Asks the registry. Throws if there is no clear answer, for example without a network. */
function isPublished(name: string, version: string): boolean {
  const { status, stdout, stderr } = spawnSync(
    "npm",
    ["view", `${name}@${version}`, "version", "--json"],
    { encoding: "utf8" }
  );
  // Older versions of npm print nothing for a version that does not exist, newer ones return E404
  if (status === 0) return stdout.trim() !== "";
  if (/"code": "E404"/.test(stdout)) return false;
  throw new Error(`Cannot ask the registry about ${name}:\n${stderr}`);
}

/** Asks for a one-time code. An empty answer means that npm should ask by itself. */
async function askCode(question: string): Promise<string> {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return await new Promise((resolve, reject) => {
      terminal.once("close", () => reject(new Error("No one-time code")));
      terminal.question(
        `${question}\nOne-time code, or only Enter if npm should ask you in the browser: `,
        (answer) => resolve(answer.trim())
      );
    });
  } finally {
    terminal.close();
  }
}

/** Publishes one package. Returns the one-time code for the next package. */
async function publish(
  name: string,
  version: string,
  code: string
): Promise<string> {
  // Without a tag, npm refuses a version such as 2.0.0-rc.1. It must not become the default version.
  const tag = version.includes("-") ? ["--tag", "next"] : [];
  while (true) {
    const { status, stderr } = spawnSync(
      "npm",
      ["publish", "--access", "public", ...tag, "-w", name],
      code === ""
        ? { stdio: "inherit" }
        : {
            // npm must not ask for a new code by itself: the next packages need it, too
            stdio: ["ignore", "inherit", "pipe"],
            env: { ...process.env, NPM_CONFIG_OTP: code },
            encoding: "utf8",
            maxBuffer: Infinity,
          }
    );
    if (stderr) process.stderr.write(stderr);
    if (status === 0) return code;
    if (code !== "" && /EOTP|one-time pass/i.test(String(stderr))) {
      code = await askCode("\nnpm has refused the code, or it has expired.");
      continue;
    }
    // The package can be there although npm reports an error, for example if the connection broke at the end
    if (isPublished(name, version)) return code;
    throw new Error(`${name} is not published, see the error of npm above`);
  }
}

async function release(): Promise<void> {
  const root = readJson<Manifest>("package.json");
  const { version } = root;
  const manifests = new Map([["", root]]);
  for (const folder of root.workspaces ?? [])
    manifests.set(folder, readJson<Manifest>(`${folder}/package.json`));

  const problems = findVersionProblems(manifests);
  if (problems.length > 0)
    throw new Error(
      `The version of the repo is ${version}, but:\n${problems.join("\n")}\n` +
        "Run `npm run version <version>` and `npm install`, and commit the result."
    );
  checkGit();

  const packages = sortByDependencies(
    [...manifests.values()].filter((manifest) => manifest !== root)
  );
  const missing: string[] = [];
  for (const name of packages) {
    const published = isPublished(name, version);
    console.log(
      `${name} ${version}: ${published ? "already published" : "to publish"}`
    );
    if (!published) missing.push(name);
  }
  if (missing.length === 0) return;

  const build = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
  if (build.status !== 0) throw new Error("The build has failed");
  checkGit(); // a file can change during the build

  let code = await askCode(`\nReady to publish ${missing.length} packages.`);
  for (const [index, name] of missing.entries()) {
    console.log(`\n${index + 1} of ${missing.length}: ${name} ${version}`);
    code = await publish(name, version, code);
  }
  console.log(`\nAll ${packages.length} packages are published: ${version}`);
}

try {
  await release();
} catch (error) {
  console.error(`\nStopped. ${(error as Error).message}`);
  console.error(
    "To continue, run `npm run release` again. It skips the packages that are already published."
  );
  process.exitCode = 1;
}
