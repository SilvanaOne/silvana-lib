import { afterEach, describe, it } from "node:test";
import assert from "node:assert";
import { PrivateKey } from "o1js";
import {
  Cloud,
  isEnvironmentPoisoned,
  type JobData,
  type zkCloudWorker,
} from "@silvana-one/prover";
import type { NftTransaction, TokenTransaction } from "@silvana-one/api";
import { LocalCloud, NftAPI, TokenAPI, zkCloudWorkerClient } from "../src/index.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Answers instead of zkCloudWorker and returns the requests. */
function useCloud() {
  const requests: { url: string; body: string }[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), body: String(init?.body) });
    return Response.json({ success: true, jobId: "job" });
  };
  return requests;
}

describe("Jobs of the prover", () => {
  const key = PrivateKey.random().toBase58();
  const key2 = PrivateKey.random().toBase58();
  // A proof is base64 and can contain any text
  const proof = `AAAB${key}CCC+/${key}==`;
  const transaction = {
    symbol: "TEST",
    request: {
      txType: "nft:launch",
      collectionAddress: "B62collection",
      collectionContractPrivateKey: key,
      adminContractPrivateKey: key,
      nftMintParams: { name: "NFT", addressPrivateKey: key },
      memo: `the key is ${key}`,
    },
    signedData: JSON.stringify({
      memo: key,
      url: `https://example.com/?key=${key2}`,
      text: `the key:\n${key}\n\t${key2}`,
      proof,
    }),
  };

  for (const Api of [NftAPI, TokenAPI]) {
    it(`should not contain private keys, sent with ${Api.name}`, async () => {
      const requests = useCloud();
      const api = new Api({ jwt: "test", chain: "mina:devnet" });
      const jobId = await api.proveTransaction(
        transaction as unknown as NftTransaction & TokenTransaction
      );
      assert.strictEqual(jobId, "job");
      const { transactions } = JSON.parse(requests[0].body).data;
      assert.deepStrictEqual(JSON.parse(transactions[0]), {
        symbol: "TEST",
        request: {
          txType: "nft:launch",
          collectionAddress: "B62collection",
          nftMintParams: { name: "NFT" },
          memo: "the key is [private key]",
        },
        signedData: JSON.stringify({
          memo: "[private key]",
          url: "https://example.com/?key=[private key]",
          text: "the key:\n[private key]\n\t[private key]",
          proof,
        }),
      });
    });
  }
});

describe("apiUrl", () => {
  const endpointOf = (
    chain: "mina:devnet" | "mina:mainnet" | "mina:local",
    apiUrl?: string
  ) => new zkCloudWorkerClient({ jwt: "test", chain, apiUrl }).endpoint;

  it("should be the server of zkCloudWorker by default", () => {
    assert.deepStrictEqual(
      (["mina:devnet", "mina:mainnet", "mina:local"] as const).map((chain) =>
        endpointOf(chain)
      ),
      [
        "https://api.zkcloudworker.com/v1/devnet",
        "https://api.zkcloudworker.com/v1/mainnet",
        undefined,
      ]
    );
  });

  it("should choose another server", async () => {
    for (const apiUrl of ["https://example.com/mesa", "https://example.com/mesa/"])
      assert.strictEqual(
        endpointOf("mina:devnet", apiUrl),
        "https://example.com/mesa/devnet"
      );
    for (const Api of [NftAPI, TokenAPI]) {
      const { client } = new Api({
        jwt: "test",
        chain: "mina:mainnet",
        apiUrl: "https://example.com/mesa",
      });
      assert.strictEqual(client.endpoint, "https://example.com/mesa/mainnet");
    }
  });

  it("should be encrypted, because the requests contain the JWT", () => {
    assert.throws(() => endpointOf("mina:devnet", "http://example.com/"), {
      message: "apiUrl should start with https://",
    });
  });
});

describe("LocalCloud", () => {
  const newCloud = (env?: Record<string, string>) =>
    new LocalCloud({
      job: { id: "id", jobId: "job" } as unknown as JobData,
      chain: "mina:local",
      localWorker: async (cloud: Cloud) => cloud as unknown as zkCloudWorker,
      env,
    });

  it("should give the environment to the agent, but not to the logs", () => {
    const { env } = newCloud({ SECRET: "secret-value" });
    assert.strictEqual(env?.SECRET, "secret-value");
    assert.throws(() => {
      (env as Record<string, string>).SECRET = "changed";
    }, TypeError);
    const cloud = newCloud({ SECRET: "secret-value" });
    assert(!Object.keys(cloud).includes("env"));
    assert(!JSON.stringify(cloud).includes("secret-value"));

    process.env.PROVER_TEST = "from-process";
    assert.strictEqual(newCloud().env?.PROVER_TEST, "from-process");
    delete process.env.PROVER_TEST;
  });

  it("should tell whether the cache is read-only", () => {
    const params = { ...newCloud(), chain: "mina:local" };
    const HostCloud = Cloud as unknown as new (params: object) => Cloud;
    assert.strictEqual(new HostCloud(params).cacheReadOnly, undefined);
    assert.strictEqual(
      new HostCloud({ ...params, cacheReadOnly: true }).cacheReadOnly,
      true
    );
  });

  it("should not hide an error of the agent, when it restarts", async () => {
    await newCloud().forceWorkerRestart();
  });
});

describe("isEnvironmentPoisoned()", () => {
  /** A real crash of a WebAssembly module: the function `a` is one instruction, `unreachable`. */
  function crash(): unknown {
    const module = new WebAssembly.Module(
      Uint8Array.from([
        0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 7, 5,
        1, 1, 0x61, 0, 0, 10, 5, 1, 3, 0, 0, 11,
      ])
    );
    const { a } = new WebAssembly.Instance(module).exports;
    try {
      (a as () => void)();
    } catch (error) {
      return error;
    }
  }

  it("should be true after a crash or a lack of memory", () => {
    const cyclic = new Error("out of memory");
    cyclic.cause = cyclic;
    for (const error of [
      crash(),
      new Error("Cannot prove", { cause: crash() }),
      new RangeError("WebAssembly.Memory(): could not allocate memory"),
      new RangeError("Array buffer allocation failed"),
      "JavaScript heap out of memory",
      `Cannot prove: ${crash()}`,
      // o1js 3.1.0, src/bindings/js/node/node-backend.js
      new Error("Timed out waiting for wasm worker startup"),
      new Error("WASM worker exited before ready (code 1)"),
      new Error("Worker initialization failure: EAGAIN"),
      cyclic,
    ])
      assert.strictEqual(isEnvironmentPoisoned(error), true, String(error));
  });

  it("should be false for other errors", () => {
    const cyclic = new Error("a cycle");
    cyclic.cause = new Error("the cause", { cause: cyclic });
    for (const error of [
      new Error("Verification key mismatch"),
      new Error("Account_nonce_precondition_unsatisfied"),
      new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") }),
      new RangeError("Invalid array length"),
      cyclic,
      undefined,
      null,
      5,
      {},
    ])
      assert.strictEqual(isEnvironmentPoisoned(error), false, String(error));
  });
});
