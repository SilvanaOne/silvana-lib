// Runs test suites with every combination of their options.
// A failed run does not stop the others. The script lists the failed ones at the end and exits with code 1.
// Ctrl-C prints the output of the runs that did not finish, too.
//
//   node scripts/matrix.mjs contract
//   node scripts/matrix.mjs all
//
// CHAIN=mina:devnet   run on another chain (default mina:local)
// PROOFS=false        skip proofs, mina:local only
// JOBS=2              run two combinations at the same time. With proofs each one needs several GB of memory.
// RERUN=6             run only combination 6 of the suite
import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

/** All the suites, and the options that each of them is run with. */
const SUITES = {
  pack: [],
  div: [],
  metadata: [],
  mint: [],
  contract: ["ADVANCED", "APPROVE_TRANSFER"],
  auction: ["ADVANCED", "WITHDRAW", "APPROVE_TRANSFER"],
  zkprogram: ["READ_ONLY"],
  bb: [],
  "nft-account": [],
  "nft-bid": [],
  "nft-offer": [],
  "advanced-admin": [],
  "auction-refunds": [],
  "auction-settlement": [],
  "other-contracts": [],
  "other-methods": [],
  "external-call": [],
};
/** These suites do not use a blockchain. */
const OFFLINE = ["pack", "div", "metadata"];
/** These suites start their own local chain. They try attacks and are not meant for a real network. */
const LOCAL = [
  "nft-account",
  "nft-bid",
  "nft-offer",
  "advanced-admin",
  "auction-refunds",
  "auction-settlement",
  "other-contracts",
  "other-methods",
  "external-call",
];

function stop(message) {
  console.error(message);
  process.exit(2);
}

/** Reads a whole number. Anything else stops the script, so that a typo cannot look like a passed test. */
function readNumber(name, max) {
  const text = process.env[name];
  if (text === undefined) return undefined;
  const value = /^\d+$/.test(text) ? Number(text) : 0;
  if (value < 1 || value > max)
    stop(`${name} should be a number from 1 to ${max}, but it is "${text}"`);
  return value;
}

function combinations(suite) {
  const options = SUITES[suite];
  const all = Array.from({ length: 2 ** options.length }, (_, i) => {
    // the first combination has every option on, the last one has every option off
    const env = Object.fromEntries(
      options.map((name, bit) => [
        name,
        String(((i >> (options.length - 1 - bit)) & 1) === 0),
      ])
    );
    return { suite, env };
  });
  return all
    .filter(({ env }) => !isRepeated(env))
    .map((run, i) => {
      const values = Object.entries(run.env).map(
        ([name, value]) => `${name}=${value}`
      );
      const title = values.length
        ? `${suite} ${i + 1}: ${values.join(" ")}`
        : suite;
      return { ...run, title };
    });
}

/** The auction suite always withdraws with APPROVE_TRANSFER=true, so WITHDRAW=false would be the same run again. */
function isRepeated({ APPROVE_TRANSFER, WITHDRAW }) {
  return APPROVE_TRANSFER === "true" && WITHDRAW === "false";
}

const [name, ...rest] = process.argv.slice(2);
if (rest.length > 0 || (name !== "all" && !Object.hasOwn(SUITES, name ?? "")))
  stop(`Usage: matrix.mjs ${Object.keys(SUITES).join("|")}|all`);
const chain = process.env.CHAIN ?? "mina:local";
const jobs = readNumber("JOBS", 64) ?? 1;
if (jobs > 1 && chain === "mina:devnet")
  stop(
    "JOBS: on devnet all the runs use the same accounts, run them one by one"
  );

let runs = (name === "all" ? Object.keys(SUITES) : [name]).flatMap(
  combinations
);
if (name === "all" && process.env.RERUN !== undefined)
  stop("RERUN is the number of a combination of one suite");
if (chain !== "mina:local") {
  runs = runs.filter(({ suite }) => !LOCAL.includes(suite));
  if (runs.length === 0) stop(`${name} runs only on mina:local`);
}
const rerun = readNumber("RERUN", runs.length);
if (rerun) runs = [runs[rerun - 1]];

const seconds = (since) => Math.round((Date.now() - since) / 1000);

/** Reads one of the numbers that node prints after the tests. */
const count = (output, name) =>
  Number(output.match(new RegExp(`^\\S+ ${name} (\\d+)$`, "m"))?.[1] ?? 0);

/** The runs that did not finish yet, with their output so far. */
const running = new Map();

/** Runs one combination. Prints its output only if it fails. */
function run({ suite, env, title }) {
  const script =
    chain === "mina:devnet" && !OFFLINE.includes(suite)
      ? "test:devnet"
      : "test";
  const started = Date.now();
  console.log(`start  ${title}`);
  return new Promise((resolve) => {
    const child = spawn(
      "npm",
      ["run", "--silent", script, `test/${suite}.test.ts`],
      { env: { ...process.env, CHAIN: chain, NO_LOG: "true", ...env } }
    );
    let output = "";
    const add = (data) => {
      output += data;
      running.set(title, output);
    };
    add("");
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    child.on("close", (code) => {
      running.delete(title);
      const text = stripVTControlCharacters(output);
      const passed = count(text, "pass");
      const skipped = count(text, "skipped");
      // an empty file or a skipped suite ends with exit code 0, too
      const ok = code === 0 && count(text, "suites") > 0 && passed > 0;
      const result = `${passed} passed, ${skipped} skipped, ${seconds(
        started
      )} s`;
      if (!ok) console.log(output);
      if (!ok && code === 0) console.log("No test was run");
      console.log(`${ok ? "passed" : "FAILED"} ${title} (${result})`);
      resolve(ok);
    });
  });
}

const started = Date.now();
const queue = [...runs];
const finished = new Map();

function printSummary() {
  const passed = runs.filter((run) => finished.get(run));
  console.log(
    `\n${passed.length} of ${runs.length} passed in ${seconds(started)} s`
  );
  for (const run of runs)
    if (finished.get(run) === false) console.log(`FAILED ${run.title}`);
}

for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    for (const [title, output] of running)
      console.log(`${output}\nstopped ${title}`);
    printSummary();
    // the default handler is back now: end with the signal, so that the caller sees it
    process.kill(process.pid, signal);
  });

await Promise.all(
  Array.from({ length: jobs }, async () => {
    for (let next = queue.shift(); next; next = queue.shift())
      finished.set(next, await run(next));
  })
);
printSummary();
// not process.exit(), which cuts off the output if it goes to a pipe
if (runs.some((run) => !finished.get(run))) process.exitCode = 1;
