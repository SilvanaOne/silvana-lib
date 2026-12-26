// Offline tests of the modules that have no test file of their own.
import { afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import type { ClientWithCoreApi } from "@mysten/sui/client";
import { decodeSuiPrivateKey } from "@mysten/sui/cryptography";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Secp256k1Keypair } from "@mysten/sui/keypairs/secp256k1";
import { Transaction } from "@mysten/sui/transactions";
import { AppInstanceManager } from "../src/app_instance.js";
import { getSuiAddress } from "../src/balance.js";
import { buildMovePackage } from "../src/build.js";
import {
  silvanaFaucet,
  silvanaFaucetGetKey,
  silvanaFaucetPingKey,
  silvanaFaucetReturnKey,
} from "../src/faucet.js";
import { getIPFSUrl, readFromIPFS, saveToIPFS } from "../src/ipfs.js";
import { signMessage } from "../src/keypair.js";
import { setSuiClient, suiClient } from "../src/sui-client.js";
import { createTestApp, createTestRegistry } from "../src/test.js";
import { buildUpgradeTx } from "../src/upgrade.js";
import {
  clientResult,
  type RecordedTransaction,
  transactions,
} from "./fixtures.js";

const ID = `0x${"ab".repeat(32)}`;

/** The variables that hold a key or a token. */
const SECRETS = ["SUI_KEY", "PINATA_JWT", "PINATA_GATEWAY_API_KEY"];

/** Replaces the output functions of the console. The calls are in `printed`. */
let printed: unknown[][];
const env = { ...process.env };

/** Fails when a secret is in what was printed. The bytes of a key are what Node shows of a key pair. */
function assertNotPrinted(...secrets: (string | Uint8Array)[]) {
  const text = inspect(printed, {
    depth: null,
    maxArrayLength: null,
    maxStringLength: null,
  }).replace(/\s/g, "");
  for (const secret of secrets) {
    assert(!text.includes(String(secret)), "a secret was printed");
  }
}

/** Answers the requests with these responses, one after another. Returns the list of the requests. */
function answerRequests(...responses: Response[]): Request[] {
  const requests: Request[] = [];
  mock.method(globalThis, "fetch", async (input: any, init: any) => {
    requests.push(new Request(input, init));
    return responses.shift();
  });
  return requests;
}

beforeEach(() => {
  printed = [];
  for (const method of [
    "log",
    "info",
    "debug",
    "warn",
    "error",
    "time",
    "timeEnd",
  ] as const) {
    mock.method(console, method, (...args: unknown[]) => {
      printed.push(args);
    });
  }
});
afterEach(() => {
  mock.restoreAll();
  setSuiClient(suiClient);
  process.env = { ...env };
});

describe("The source files", () => {
  it("don't import the package by its name, a circular require in the CommonJS build", () => {
    const src = new URL("../src/", import.meta.url);
    const files = readdirSync(src, { encoding: "utf8", recursive: true }).filter(
      (name) => name.endsWith(".ts")
    );
    assert(files.includes("state.ts") && files.includes("balance.ts"));
    for (const file of files) {
      const source = readFileSync(new URL(file, src), "utf8");
      assert.doesNotMatch(source, /["']@silvana-one\/coordination["'/]/, file);
    }
  });

  it("read no key while they load", () => {
    const script = `
      const read = new Set();
      process.env = new Proxy(process.env, {
        get(target, name) {
          read.add(name);
          return target[name];
        },
      });
      await import("./src/index.ts");
      console.log(JSON.stringify([...read].filter((name) => typeof name === "string")));`;
    const output = execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", script],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        env: {},
        encoding: "utf8",
      }
    );
    const read: string[] = JSON.parse(output);
    assert(read.includes("SUI_CHAIN"), "the test sees what is read");
    assert.deepEqual(
      read.filter((name) => SECRETS.includes(name)),
      []
    );
  });
});

describe("A secret key with a mistake in it", () => {
  // what is left when the last character wasn't copied. The key is made up and of no use.
  const key = new Ed25519Keypair().getSecretKey().slice(0, -1);
  const calls: Record<string, () => Promise<unknown>> = {
    createTestRegistry: () => createTestRegistry(),
    createTestApp: () => createTestApp(ID),
    getSuiAddress: () => getSuiAddress({ secretKey: key }),
    signMessage: () => signMessage({ secretKey: key, message: [1] }),
    silvanaFaucetReturnKey: () => silvanaFaucetReturnKey({ secretKey: key }),
  };
  for (const [name, call] of Object.entries(calls)) {
    it(`isn't in the error of ${name}`, async () => {
      process.env.SUI_KEY = key;
      await assert.rejects(call(), (error: Error) => {
        assert.match(error.message, /^The secret key is not valid/);
        printed.push([error]); // Node prints an error that nobody catches, with everything in it
        assertNotPrinted(key);
        return true;
      });
    });
  }
});

describe("createAppJob", () => {
  it("doesn't print the job", () => {
    new AppInstanceManager({ registry: ID }).createAppJob({
      appInstance: ID,
      method: "method",
      data: new Uint8Array([1, 2, 3]),
    });
    assert.deepEqual(printed, []);
  });
});

describe("IPFS", () => {
  // made-up values, all requests go to a function of the test
  const JWT = "made-up-jwt";
  const GATEWAY_KEY = "made-up-key";

  beforeEach(() => {
    for (const name of Object.keys(process.env)) {
      if (name.startsWith("PINATA_")) delete process.env[name];
    }
  });

  it("accepts a gateway as a host or a URL", async () => {
    const byDefault = "https://gateway.pinata.cloud/ipfs/cid";
    assert.equal(await getIPFSUrl({ blobId: "cid" }), byDefault);

    const gateway = "https://gateway.example.com/ipfs/cid";
    const urls = {
      "": byDefault,
      "gateway.example.com": gateway,
      "gateway.example.com/": gateway,
      "https://gateway.example.com": gateway,
      "https://gateway.example.com/": gateway,
      "https://gateway.example.com/ipfs/": gateway,
      "http://localhost:8080": "http://localhost:8080/ipfs/cid",
    };
    for (const [value, url] of Object.entries(urls)) {
      process.env.PINATA_GATEWAY_URL = value;
      assert.equal(await getIPFSUrl({ blobId: "cid" }), url, value);
    }

    process.env.PINATA_GATEWAY_API_KEY = GATEWAY_KEY;
    assert.equal(
      await getIPFSUrl({ blobId: "cid" }),
      `http://localhost:8080/ipfs/cid?pinataGatewayToken=${GATEWAY_KEY}`
    );
  });

  it("sends nothing without a key", async () => {
    const requests = answerRequests();
    assert.equal(await saveToIPFS({ data: "text" }), undefined);
    assert.equal(await readFromIPFS({ blobId: "cid" }), undefined);
    assert.equal(requests.length, 0);
    assert.equal(printed.length, 2);
  });

  const setKeys = () =>
    Object.assign(process.env, {
      PINATA_JWT: JWT,
      PINATA_GATEWAY_URL: "gateway.example.com",
      PINATA_GATEWAY_API_KEY: GATEWAY_KEY,
    });

  it("saves and reads with keys that were set after the import", async () => {
    setKeys();
    const requests = answerRequests(
      Response.json({ data: { id: "1", cid: "cid" } }),
      new Response("text")
    );
    assert.equal(await saveToIPFS({ data: "text", filename: "name" }), "cid");
    assert.equal(await readFromIPFS({ blobId: "cid" }), "text");

    const [save, read] = requests;
    assert.equal(new URL(save.url).hostname, "uploads.pinata.cloud");
    assert.equal(save.headers.get("authorization"), `Bearer ${JWT}`);
    const file = (await save.formData()).get("file");
    assert(file instanceof File);
    assert.equal(file.name, "name");
    assert.equal(await file.text(), "text");
    assert.equal(read.url, await getIPFSUrl({ blobId: "cid" }));
    assertNotPrinted(JWT, GATEWAY_KEY);
  });

  it("logs why it failed, but not the keys", async () => {
    setKeys();
    // fetch() refuses these gateways, and quotes the whole URL in its error
    for (const gateway of [
      "my gateway.example.com",
      "https://<your gateway>.example.com",
      "https://user:made-up-password@gateway.example.com",
    ]) {
      process.env.PINATA_GATEWAY_URL = gateway;
      assert.equal(await readFromIPFS({ blobId: "cid" }), undefined);
      const [text, reason] = printed.at(-1)!;
      assert.equal(text, "Read from IPFS failed");
      assert.match(String(reason), /gateway>?\.example\.com\/ipfs\/cid/);
    }
    // and this header
    process.env.PINATA_JWT = `${JWT}\nmade-up-second-line`;
    assert.equal(await saveToIPFS({ data: "text" }), undefined);
    assert.match(String(printed.at(-1)![1]), /Bearer \*\*\*$/);
    assert.equal(printed.length, 4);
    assertNotPrinted(
      JWT,
      "made-up-second-line",
      GATEWAY_KEY,
      "made-up-password"
    );

    const cause = new Error("getaddrinfo ENOTFOUND gateway.example.com");
    mock.method(globalThis, "fetch", async () => {
      throw new TypeError("fetch failed", { cause });
    });
    assert.equal(await readFromIPFS({ blobId: "cid" }), undefined);
    assert.deepEqual(printed.at(-1), [
      "Read from IPFS failed",
      `fetch failed: ${cause.message}`,
    ]);
  });
});

describe("Walrus", () => {
  // the module reads the variables when it is loaded
  let walrus: typeof import("../src/walrus.js");
  before(async () => {
    delete process.env.WALRUS_DAEMON;
    delete process.env.NEXT_PUBLIC_WALRUS_DAEMON;
    walrus = await import("../src/walrus.js");
  });

  it("saves a blob for 14 to 53 epochs", async () => {
    const created = { newlyCreated: { blobObject: { blobId: "new" } } };
    const known = { alreadyCertified: { blobId: "known" } };
    const requests = answerRequests(
      ...[created, known, created, created].map((info) => Response.json(info))
    );
    const data = "text ✓";
    assert.equal(await walrus.saveToWalrus({ data }), "new");
    assert.equal(await walrus.saveToWalrus({ data, numEpochs: 1 }), "known");
    await walrus.saveToWalrus({ data, numEpochs: 20, address: ID });
    await walrus.saveToWalrus({ data, numEpochs: 100 });
    const url = "https://wal-publisher-testnet.staketab.org/v1/blobs";
    assert.deepEqual(
      requests.map((request) => `${request.method} ${request.url}`),
      [
        `PUT ${url}?epochs=14`,
        `PUT ${url}?epochs=14`,
        `PUT ${url}?epochs=20&send_object_to=${ID}`,
        `PUT ${url}?epochs=53`,
      ]
    );
    assert.equal(await requests[0].text(), data);
  });

  it("reads a blob", async () => {
    const requests = answerRequests(new Response("text ✓"));
    assert.equal(await walrus.readFromWalrus({ blobId: "id" }), "text ✓");
    const url = "https://wal-aggregator-testnet.staketab.org/v1/blobs/id";
    assert.equal(requests[0].url, url);
    assert.equal(await walrus.getWalrusUrl({ blobId: "id" }), url);
  });

  it("returns undefined and logs the status when the server refuses", async () => {
    answerRequests(
      new Response(null, { status: 500 }),
      new Response(null, { status: 404 })
    );
    assert.equal(await walrus.saveToWalrus({ data: "text" }), undefined);
    assert.equal(await walrus.readFromWalrus({ blobId: "id" }), undefined);
    const statuses = printed.map(([, details]: any) => details?.status);
    assert.deepEqual(statuses.filter(Boolean), [500, 404]);
  });
});

describe("The Silvana faucet", () => {
  const ENDPOINT = "https://faucet.example.com";

  it("gets what the functions are called with, and never a secret key", async () => {
    process.env.SILVANA_FAUCET_ENDPOINT = ENDPOINT;
    const keyPair = new Ed25519Keypair();
    const address = keyPair.toSuiAddress();
    const answer = { message: "done", success: true };
    const calls: [() => Promise<unknown>, path: string, body: object][] = [
      [() => silvanaFaucet({ address: ID }), "fund", { address: ID, amount: 1 }],
      [
        () => silvanaFaucet({ address: ID, amount: 5 }),
        "fund",
        { address: ID, amount: 5 },
      ],
      [() => silvanaFaucetGetKey(), "get_key", { auto_return: false }],
      [
        () => silvanaFaucetGetKey({ autoReturn: true }),
        "get_key",
        { auto_return: true },
      ],
      [() => silvanaFaucetPingKey({ address: ID }), "ping_key", { address: ID }],
      [
        () => silvanaFaucetReturnKey({ address: ID }),
        "return_key",
        { address: ID },
      ],
      [
        () => silvanaFaucetReturnKey({ secretKey: keyPair.getSecretKey() }),
        "return_key",
        { address },
      ],
    ];
    for (const [call, path, body] of calls) {
      const requests = answerRequests(Response.json(answer));
      assert.deepEqual(await call(), answer);
      const [request, ...others] = requests;
      assert.deepEqual(others, []);
      assert.equal(request.method, "POST");
      assert.equal(request.url, `${ENDPOINT}/${path}`);
      assert.deepEqual(await request.json(), body);
    }
  });

  it("isn't asked without an address or a URL", async () => {
    const requests = answerRequests();
    delete process.env.SILVANA_FAUCET_ENDPOINT;
    await assert.rejects(silvanaFaucet({ address: ID }), {
      message: "SILVANA_FAUCET_ENDPOINT is not set",
    });
    process.env.SILVANA_FAUCET_ENDPOINT = ENDPOINT;
    assert.equal((await silvanaFaucetPingKey({ address: "" })).success, false);
    assert.equal((await silvanaFaucetReturnKey({})).success, false);
    assert.equal(requests.length, 0);
  });

  it("makes the functions reject when it refuses", async () => {
    process.env.SILVANA_FAUCET_ENDPOINT = ENDPOINT;
    for (const call of [
      () => silvanaFaucet({ address: ID }),
      () => silvanaFaucetGetKey(),
      () => silvanaFaucetPingKey({ address: ID }),
      () => silvanaFaucetReturnKey({ address: ID }),
    ]) {
      answerRequests(new Response(null, { status: 429 }));
      await assert.rejects(call(), /429/);
    }
  });
});

describe("buildMovePackage", () => {
  it("passes the path to sui as one argument", async () => {
    // this takes the place of the program `sui` and returns its arguments
    const folder = mkdtempSync(path.join(tmpdir(), "coordination-test-"));
    try {
      const sui = `#!${process.execPath}
        const modules = process.argv.slice(2);
        console.log(JSON.stringify({ modules, dependencies: [], digest: [] }));`;
      writeFileSync(path.join(folder, "sui"), sui, { mode: 0o755 });
      process.env.PATH = folder + path.delimiter + process.env.PATH;

      const movePath = "/work/my project; echo a shell was here";
      const { modules } = await buildMovePackage(movePath);
      assert.deepEqual(modules, [
        "move",
        "build",
        "--dump-bytecode-as-base64",
        "--no-tree-shaking",
        "--path",
        movePath,
      ]);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe("buildUpgradeTx", () => {
  it("leaves the gas coins and the budget to the SDK", async () => {
    const { tx } = await buildUpgradeTx({
      modules: ["AQ=="],
      dependencies: [ID],
      digest: Array(32).fill(1),
      address: ID,
      keypair: new Secp256k1Keypair(),
      packageID: ID,
      upgradeCap: ID,
    });
    const { sender, gasData, inputs, commands } = tx.getData();
    assert.equal(commands[0].MoveCall?.function, "authorize_upgrade");
    const [, policy] = inputs;
    assert.equal(policy.Pure?.bytes, "AA==", "0, the policy `compatible`");
    assert.equal(sender, ID);
    assert.deepEqual(gasData, {
      budget: null,
      owner: ID,
      payment: null,
      price: null,
    });
  });
});

describe("createTestRegistry and createTestApp", () => {
  const recorded = (name: string) =>
    transactions.find((transaction) => transaction.name === name)!;
  const failed = recorded("fails, because the app exists");
  const created = recorded("creates a TestApp");
  const TEST_APP =
    "0x6ecff2432ffcbb1720cdbed60f2884f3205c08768afdf0a897c21ef9dc305ec9";

  /**
   * Runs a function with a client that answers with these transactions, one after another. The function must not
   * print the key, and must not return it, because a test that fails would show it.
   */
  async function run<T>(
    answers: RecordedTransaction[],
    call: () => Promise<T>
  ) {
    const calls: string[] = [];
    let sent = 0;
    const core = {
      executeTransaction: async () => {
        const transaction = answers[sent++];
        calls.push(`send, ${transaction.name}`);
        return clientResult(transaction);
      },
      waitForTransaction: async ({ digest }: { digest: string }) => {
        const transaction = answers.find(({ raw }) => raw.digest === digest)!;
        calls.push(`wait, ${transaction.name}`);
        return clientResult(transaction);
      },
    };
    setSuiClient({ core } as unknown as ClientWithCoreApi);
    mock.method(Transaction.prototype, "sign", async () => {
      calls.push("build");
      return { bytes: "", signature: "" };
    });
    const key = new Ed25519Keypair().getSecretKey(); // made up and of no use
    process.env.SUI_KEY = key;
    try {
      return { calls, result: await call() };
    } finally {
      assertNotPrinted(key, decodeSuiPrivateKey(key).secretKey);
    }
  }
  const createApp = async () => {
    const { testAppAddress, appInstanceAddress } = await createTestApp(ID);
    return { testAppAddress, appInstanceAddress };
  };

  it("create a registry, a developer, an app and an agent, and wait for each", async () => {
    // as if the transaction had created a registry instead of the TestApp
    const raw = structuredClone(created.raw);
    raw.objectTypes[TEST_APP] = raw.objectTypes[TEST_APP].replace(
      "::test_app::TestApp",
      "::registry::SilvanaRegistry"
    );
    const { calls, result } = await run(
      Array(4).fill({ ...created, raw }),
      async () => {
        const { registryAddress, developerName, appName, agentName } =
          await createTestRegistry({
            testAgentName: "prover",
            testAgentChains: ["sui:testnet"],
          });
        return { registryAddress, developerName, appName, agentName };
      }
    );
    const { name } = created;
    assert.deepEqual(
      calls,
      Array(4).fill(["build", `send, ${name}`, `wait, ${name}`]).flat()
    );
    assert.deepEqual(result, {
      registryAddress: TEST_APP,
      developerName: "TestDev",
      appName: "TestApp",
      agentName: "prover",
    });
  });

  it("wait for a transaction that failed too, before they build the next one", async () => {
    // Otherwise the next one is built with a version of the gas coin that is gone, and the node rejects it
    const { calls, result } = await run([failed, created], createApp);
    assert.deepEqual(calls, [
      "build",
      `send, ${failed.name}`,
      `wait, ${failed.name}`,
      "build",
      `send, ${created.name}`,
      `wait, ${created.name}`,
    ]);
    assert.deepEqual(result, {
      testAppAddress: TEST_APP,
      appInstanceAddress:
        "0x405d94b8602013e026c68fea2d53b89985b4cb11918b3c9ccf2a9d496347d7f6",
    });
  });

  it("go on after an error only when the app exists already", async () => {
    const { raw } = failed;
    const error = structuredClone(raw.status.error!);
    assert(error.$kind === "MoveAbort");
    error.MoveAbort.abortCode = "1"; // dynamic_field aborts with it when a field is missing
    const status = { success: false, error } as const;
    const other = { ...failed, raw: { ...raw, status } };
    await assert.rejects(run([other, created], createApp), {
      message: `Failed to create app for TestApp: ${error.message}`,
    });
  });

  it("refuse an app that the contract doesn't use", async () => {
    // create_test_app() always takes "test_app". There are no answers, so nothing may be sent.
    await assert.rejects(
      run([], () => createTestApp(ID, "my_app")),
      { message: /"my_app".*"test_app"/ }
    );
  });
});
