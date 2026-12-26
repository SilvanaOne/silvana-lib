// Tests scripts/release.ts in a temporary folder, with a program that only pretends to be npm. Nothing is published.
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

const repo = path.resolve(import.meta.dirname, "..");
const script = path.join(repo, "scripts/release.ts");

/** What the fake npm knows and does. It is in the file npm.json. */
interface FakeNpm {
  /** What the registry has, as `name@version`. */
  published: string[];
  /** The one-time codes, and how many packages can be published with each of them. */
  codes: Record<string, number>;
  /** All calls, without `npm`. */
  calls: string[];
  buildFails?: boolean;
  isOffline?: boolean;
  /** Publishing this package fails once. */
  failsOnce?: string;
  /** Publishing this package reports an error, although it is published. */
  losesAnswer?: string;
}

const FAKE_NPM = `#!${process.execPath}
import fs from "node:fs";
const state = JSON.parse(fs.readFileSync("npm.json", "utf8"));
const args = process.argv.slice(2);
state.calls.push(args.join(" "));
const finish = (status, stdout = "", stderr = "") => {
  fs.writeFileSync("npm.json", JSON.stringify(state));
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exit(status);
};
if (args[0] === "run" && args[1] === "build") finish(state.buildFails ? 2 : 0);
if (args[0] === "view") {
  if (state.isOffline) finish(1, '{ "error": { "code": "ECONNREFUSED" } }', "npm error code ECONNREFUSED\\n");
  if (state.published.includes(args[1])) finish(0, '["' + args[1].split("@").at(-1) + '"]');
  finish(1, JSON.stringify({ error: { code: "E404" } }, null, 2), "npm error code E404\\n");
}
if (args[0] === "publish") {
  const name = args[args.indexOf("-w") + 1];
  const folder = "packages/" + name.split("/")[1];
  const { version } = JSON.parse(fs.readFileSync(folder + "/package.json", "utf8"));
  const code = process.env.NPM_CONFIG_OTP;
  if (code !== undefined) {
    if (!state.codes[code]) finish(1, "", "npm error code EOTP\\nnpm error This operation requires a one-time password.\\n");
    state.codes[code]--;
  }
  if (state.published.includes(name + "@" + version)) finish(1, "", "npm error You cannot publish over the previously published versions\\n");
  if (state.failsOnce === name) {
    delete state.failsOnce;
    finish(1, "", "npm error code E500\\n");
  }
  state.published.push(name + "@" + version);
  finish(state.losesAnswer === name ? 1 : 0);
}
finish(99, "", "Unexpected call of npm: " + args.join(" ") + "\\n");
`;

describe("release", () => {
  let folder: string;
  let version: string;
  let names: string[];

  before(() => {
    folder = mkdtempSync(path.join(tmpdir(), "release-test-"));
    mkdirSync(`${folder}/bin`);
    writeFileSync(`${folder}/bin/npm`, FAKE_NPM);
    chmodSync(`${folder}/bin/npm`, 0o755);
    // The tree is clean without a commit, because git ignores everything except change.txt
    writeFileSync(`${folder}/.gitignore`, "*\n!change.txt\n");
    execFileSync("git", ["init", "--quiet"], { cwd: folder });
  });

  after(() => rmSync(folder, { recursive: true }));

  beforeEach(() => {
    const root = readManifest(repo);
    version = root.version;
    names = root.workspaces.map((workspace) =>
      workspace.replace("packages/", "@silvana-one/")
    );
    const files = [
      "package.json",
      "package-lock.json",
      ...root.workspaces.map((workspace) => `${workspace}/package.json`),
    ];
    for (const file of files) cpSync(`${repo}/${file}`, `${folder}/${file}`);
    rmSync(`${folder}/change.txt`, { force: true });
    write({});
  });

  function readManifest(root: string): {
    version: string;
    workspaces: string[];
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  } {
    return JSON.parse(readFileSync(`${root}/package.json`, "utf8"));
  }

  function write(state: Partial<FakeNpm>) {
    writeFileSync(
      `${folder}/npm.json`,
      JSON.stringify({ published: [], codes: {}, calls: [], ...state })
    );
  }

  function read(): FakeNpm {
    return JSON.parse(readFileSync(`${folder}/npm.json`, "utf8"));
  }

  function replaceInFile(file: string, from: string, to: string) {
    const text = readFileSync(`${folder}/${file}`, "utf8");
    assert(text.includes(from), `${file} has no ${from}`);
    writeFileSync(`${folder}/${file}`, text.replaceAll(from, to));
  }

  /** Runs the script and gives the answers to its questions. Without an answer, it closes the input. */
  async function run(...answers: string[]) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${folder}/bin:${process.env.PATH}`,
    };
    delete env.NPM_CONFIG_OTP;
    const child = spawn(process.execPath, [script], { cwd: folder, env });
    let output = "";
    let questions = 0;
    const onData = (data: Buffer) => {
      output += data;
      const asked = output.split("One-time code, or").length - 1;
      for (; questions < asked; questions++) {
        const answer = answers[questions];
        if (answer === undefined) child.stdin.end();
        else child.stdin.write(`${answer}\n`);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const status = await new Promise<number | null>((resolve) =>
      child.on("close", resolve)
    );
    const { calls, published } = read();
    return { status, output, questions, calls, published };
  }

  const publishCalls = (calls: string[]) =>
    calls.filter((call) => call.startsWith("publish"));

  it("publishes every package after the ones that it depends on", async () => {
    write({ codes: { "111111": 100 } });
    const { status, output, questions, calls, published } = await run("111111");
    assert.equal(status, 0, output);
    assert.equal(questions, 1);
    assert.deepEqual(
      published.toSorted(),
      names.map((name) => `${name}@${version}`).toSorted()
    );
    published.forEach((entry, index) => {
      const name = entry.slice(0, entry.lastIndexOf("@"));
      const { dependencies, peerDependencies } = readManifest(
        `${folder}/packages/${name.split("/")[1]}`
      );
      for (const needed of Object.keys({
        ...dependencies,
        ...peerDependencies,
      }))
        if (names.includes(needed))
          assert(
            published.slice(0, index).includes(`${needed}@${version}`),
            `${name} is published before ${needed}`
          );
    });
    assert(calls.indexOf("run build") < calls.indexOf(publishCalls(calls)[0]));
    assert(!calls.some((call) => call.includes("111111")));
    assert(!calls.some((call) => call.includes("--tag")));
  });

  it("skips what is already published", async () => {
    const done = names.slice(0, 5).map((name) => `${name}@${version}`);
    write({ published: done, codes: { "111111": 100 } });
    const { status, output, calls } = await run("111111");
    assert.equal(status, 0, output);
    assert.equal(publishCalls(calls).length, names.length - 5);
    for (const name of names.slice(0, 5))
      assert(!publishCalls(calls).some((call) => call.endsWith(` ${name}`)));
  });

  it("does nothing if all packages are published", async () => {
    write({ published: names.map((name) => `${name}@${version}`) });
    const { status, output, questions, calls } = await run();
    assert.equal(status, 0, output);
    assert.equal(questions, 0);
    assert(calls.every((call) => call.startsWith("view")));
  });

  it("asks for a new code when the old one has expired", async () => {
    write({ codes: { "111111": 3, "222222": 4, "333333": 100 } });
    const { status, output, questions, published } = await run(
      "111111",
      "222222",
      "wrong",
      "333333"
    );
    assert.equal(status, 0, output);
    assert.equal(questions, 4);
    assert.equal(new Set(published).size, names.length);
  });

  it("lets npm ask by itself if there is no code", async () => {
    write({});
    const { status, output, published } = await run("");
    assert.equal(status, 0, output);
    assert.equal(published.length, names.length);
  });

  it("stops at an error and continues with the next start", async () => {
    write({ codes: { "111111": 100 }, failsOnce: "@silvana-one/token" });
    const first = await run("111111");
    assert.equal(first.status, 1);
    assert.match(first.output, /@silvana-one\/token is not published/);
    assert(first.published.length < names.length);
    assert.equal(
      publishCalls(first.calls).at(-1)?.endsWith(" @silvana-one/token"),
      true
    );
    const second = await run("111111");
    assert.equal(second.status, 0, second.output);
    assert.equal(second.published.length, names.length);
    assert.equal(new Set(second.published).size, names.length);
  });

  it("continues if a package is published although npm reports an error", async () => {
    write({ codes: { "111111": 100 }, losesAnswer: "@silvana-one/storage" });
    const { status, output, published } = await run("111111");
    assert.equal(status, 0, output);
    assert.equal(published.length, names.length);
  });

  it("does not make a prerelease the default version", async () => {
    write({ codes: { "111111": 100 } });
    for (const workspace of ["", ...readManifest(repo).workspaces])
      replaceInFile(
        path.join(workspace, "package.json"),
        version,
        "9.0.0-rc.1"
      );
    replaceInFile("package-lock.json", version, "9.0.0-rc.1");
    const { status, output, calls } = await run("111111");
    assert.equal(status, 0, output);
    assert(publishCalls(calls).every((call) => call.includes("--tag next")));
  });

  describe("stops before the first publish", () => {
    async function assertStops(message: RegExp, ...answers: string[]) {
      const { status, output, calls } = await run(...answers);
      assert.equal(status, 1, output);
      assert.match(output, message);
      assert.deepEqual(publishCalls(calls), []);
    }

    it("if a package has another version", async () => {
      replaceInFile(
        "packages/nft/package.json",
        `"version": "${version}"`,
        '"version": "0.0.1"'
      );
      await assertStops(/packages\/nft\/package\.json has the version 0\.0\.1/);
    });

    it("if a package needs another version of a package", async () => {
      replaceInFile(
        "packages/nft/package.json",
        `"@silvana-one/storage": "${version}"`,
        '"@silvana-one/storage": "0.0.1"'
      );
      await assertStops(/needs @silvana-one\/storage 0\.0\.1/);
    });

    it("if npm install has not run after the change of the version", async () => {
      for (const workspace of ["", ...readManifest(repo).workspaces])
        replaceInFile(path.join(workspace, "package.json"), version, "9.0.0");
      await assertStops(/package-lock\.json has the version/);
    });

    it("if package-lock.json has other dependencies", async () => {
      replaceInFile(
        "packages/nft/package.json",
        '"tslib": "^',
        '"tslib": "^1.'
      );
      await assertStops(/other dependencies for @silvana-one\/nft/);
    });

    it("if there are changes that are not committed", async () => {
      writeFileSync(`${folder}/change.txt`, "");
      await assertStops(/change\.txt/);
    });

    it("if the build fails", async () => {
      write({ buildFails: true });
      await assertStops(/The build has failed/);
    });

    it("if the registry does not answer", async () => {
      write({ isOffline: true });
      await assertStops(/Cannot ask the registry/);
    });

    it("if there is no answer to the question", async () => {
      await assertStops(/No one-time code/);
    });

    it("if the folder is not a git repository", async () => {
      rmSync(`${folder}/.git`, { recursive: true });
      try {
        assert(!existsSync(`${folder}/.git`));
        await assertStops(/git status failed/);
      } finally {
        execFileSync("git", ["init", "--quiet"], { cwd: folder });
      }
    });
  });
});
