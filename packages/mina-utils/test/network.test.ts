import { afterEach, before, after, describe, it } from "node:test";
import assert from "node:assert";
import { Mina, PrivateKey } from "o1js";
import { config, getTokenInfo } from "@silvana-one/api";
import { getAccountNonce, initBlockchain } from "../src/index.js";
import { startMinaNode } from "./helpers/mina-node.js";

const account = PrivateKey.random().toPublicKey().toBase58();
const noInferredNonce = PrivateKey.random().toPublicKey().toBase58();
const nonces = {
  [account]: { nonce: 5, inferredNonce: 8 },
  [noInferredNonce]: { nonce: 5, inferredNonce: null },
};
const devnet = await startMinaNode({ networkID: "mina:devnet", nonces });
const mainnet = await startMinaNode({ networkID: "mina:mainnet" });
const originalFetch = globalThis.fetch;

for (const name of ["MINA_NODE_URL", "MINA_ARCHIVE_NODE_URL"]) {
  delete process.env[name];
  delete process.env[`NEXT_PUBLIC_${name}`];
}
afterEach(() => {
  delete process.env.MINA_NODE_URL;
  delete process.env.MINA_ARCHIVE_NODE_URL;
  delete process.env.DEPLOYERS;
  globalThis.fetch = originalFetch;
});
after(() => {
  devnet.stop();
  mainnet.stop();
});

const MINASCAN = "https://api.minascan.io/node/mainnet/v1/graphql";
const AURO = "https://mina-mainnet-graphql.aurowallet.com/graphql";

/** Answers instead of the public nodes. All other requests go through. */
function useNodes(nodes: Record<string, () => Response>) {
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (new URL(url).hostname === "127.0.0.1") return originalFetch(input, init);
    assert(nodes[url], `unexpected request to ${url}`);
    return nodes[url]();
  };
}
const node = (networkID: string, syncStatus = "SYNCED") => () =>
  Response.json({ data: { networkID, syncStatus } });

describe("getAccountNonce() without initBlockchain()", () => {
  it("should use the nonce of the account", async () => {
    Mina.setActiveInstance(Mina.Network(devnet.url));
    const nonce = await getAccountNonce({ account, chain: "mina:devnet" });
    assert.strictEqual(nonce, 5);
  });
});

describe("initBlockchain()", () => {
  /** Only the first call in a process has an effect, so every call here gets its own copy of the module. */
  let copies = 0;
  const start: typeof initBlockchain = async (params) => {
    const copy = await import(`../src/utils/mina.js?copy=${copies++}`);
    const network = await copy.initBlockchain(params);
    assert.strictEqual(copy.getCurrentNetwork(), network);
    return network;
  };

  it("should use the endpoints of the chain", async () => {
    const devnetUrl = "https://mina-devnet-graphql.aurowallet.com/graphql";
    useNodes({
      [devnetUrl]: node("mina:devnet"),
      [MINASCAN]: node("mina:mainnet"),
    });
    const { network } = await start({ chain: "mina:devnet" });
    assert.deepStrictEqual(network.mina, [devnetUrl]);
    assert.deepStrictEqual(network.archive, [
      "https://devnet-archive-node-api.minaprotocol.com",
    ]);
    assert.strictEqual(Mina.getNetworkId(), "testnet");

    const mainnet = await start({ chain: "mina:mainnet" });
    assert.deepStrictEqual(mainnet.network.mina, [MINASCAN]);
    assert.deepStrictEqual(mainnet.network.archive, [
      "https://archive-node-api.minaprotocol.com",
    ]);
    assert.strictEqual(Mina.getNetworkId(), "mainnet");
  });

  it("should use the second node, if the first one does not work", async () => {
    const broken: (() => Response)[] = [
      () => {
        throw new TypeError("fetch failed");
      },
      () => new Response("Bad gateway", { status: 502 }),
      () => Response.json({ errors: [{ message: "Too many requests" }] }),
      node("mina:mainnet", "CATCHUP"),
    ];
    for (const first of broken) {
      useNodes({ [MINASCAN]: first, [AURO]: node("mina:mainnet") });
      const { network } = await start({ chain: "mina:mainnet" });
      assert.deepStrictEqual(network.mina, [AURO]);
      useNodes({ [MINASCAN]: first, [AURO]: first });
      const none = await start({ chain: "mina:mainnet" });
      assert.deepStrictEqual(none.network.mina, [MINASCAN]);
    }
  });

  it("should refuse a second chain during the initialization", async () => {
    const copy = await import(`../src/utils/mina.js?copy=${copies++}`);
    useNodes({ [MINASCAN]: node("mina:mainnet") });
    const results = await Promise.allSettled([
      copy.initBlockchain({
        chain: "mina:devnet",
        customMinaNodeUrl: devnet.url,
      }),
      copy.initBlockchain({ chain: "mina:mainnet" }),
    ]);
    const refused = results.filter(({ status }) => status === "rejected");
    assert.strictEqual(refused.length, 1);
    assert.match(
      String((refused[0] as PromiseRejectedResult).reason),
      /Network is already initialized to different chain/
    );
  });

  it("should prefer the environment to the endpoints of the chain", async () => {
    process.env.MINA_NODE_URL = devnet.url;
    process.env.MINA_ARCHIVE_NODE_URL = "http://localhost:1/archive";
    const { network } = await start({ chain: "mina:devnet" });
    assert.deepStrictEqual(network.mina, [devnet.url]);
    assert.deepStrictEqual(network.archive, ["http://localhost:1/archive"]);
  });

  it("should prefer the parameters to the environment", async () => {
    process.env.MINA_NODE_URL = "http://localhost:1/graphql";
    process.env.MINA_ARCHIVE_NODE_URL = "http://localhost:1/archive";
    const { network } = await start({
      chain: "mina:devnet",
      customMinaNodeUrl: devnet.url,
      customMinaArchiveNodeUrl: "http://localhost:2/archive",
    });
    assert.deepStrictEqual(network.mina, [devnet.url]);
    assert.deepStrictEqual(network.archive, ["http://localhost:2/archive"]);
  });

  it("should reject a node of another network", async () => {
    const nodes = [
      ["mina:devnet", "mina:mainnet", mainnet.url],
      ["mina:mainnet", "mina:devnet", devnet.url],
    ] as const;
    for (const [chain, other, url] of nodes) {
      const message = `The Mina node belongs to the network ${other}, not to ${chain}`;
      await assert.rejects(start({ chain, customMinaNodeUrl: url }), {
        message,
      });
      process.env.MINA_NODE_URL = url;
      await assert.rejects(start({ chain }), { message });
      delete process.env.MINA_NODE_URL;
    }
  });

  it("should accept a node that does not answer", async () => {
    const customMinaNodeUrl = "http://127.0.0.1:1/graphql";
    const { network } = await start({
      chain: "mina:devnet",
      customMinaNodeUrl,
    });
    assert.deepStrictEqual(network.mina, [customMinaNodeUrl]);
  });

  it("should read the deployers from the environment", async () => {
    const deployers = [PrivateKey.random(), PrivateKey.random()];
    process.env.DEPLOYERS = deployers.map((key) => key.toBase58()).join(", ");
    const { keys } = await start({
      chain: "mina:devnet",
      customMinaNodeUrl: devnet.url,
      deployersNumber: 2,
    });
    assert.deepStrictEqual(
      keys.map((key) => key.toBase58()),
      deployers.map((key) => key.toPublicKey().toBase58())
    );
    await assert.rejects(
      start({
        chain: "mina:devnet",
        customMinaNodeUrl: devnet.url,
        deployersNumber: 3,
      }),
      { message: "Deployers are not set" }
    );
  });
});

describe("getAccountNonce()", () => {
  before(() =>
    initBlockchain({ chain: "mina:devnet", customMinaNodeUrl: devnet.url })
  );

  /** BlockBerry knows a payment with this nonce. */
  function useBlockberry(nonce: number) {
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (!url.startsWith("https://api.blockberry.one/mina-devnet/"))
        return originalFetch(input, init);
      return Response.json({
        data: url.includes("direction=OUT") ? [{ nonce }] : [],
      });
    };
  }

  it("should count the transactions in the pool of the node", async () => {
    assert.strictEqual(await getAccountNonce({ account }), 8);
  });

  it("should use the nonce of the account, if the node does not infer it", async () => {
    assert.strictEqual(await getAccountNonce({ account: noInferredNonce }), 5);
  });

  it("should count the transactions that only BlockBerry knows", async () => {
    const params = { account, blockBerryApiKey: "test" };
    useBlockberry(9);
    assert.strictEqual(await getAccountNonce(params), 10);
    useBlockberry(6);
    assert.strictEqual(await getAccountNonce(params), 8);
  });
});

describe("config()", () => {
  it("should choose the server", async () => {
    const urls: string[] = [];
    globalThis.fetch = async (input) => {
      urls.push(new URL((input as Request).url).href);
      return Response.json({});
    };
    const servers = [
      {},
      { chain: "mina:devnet" },
      { chain: "mina:devnet", baseUrl: "https://preview.example.com/api/v1/" },
    ] as const;
    for (const server of servers) {
      config({ apiKey: "test", ...server });
      await getTokenInfo({ body: { tokenAddress: account } });
    }
    assert.deepStrictEqual(
      urls.map((url) => url.split("/api/v1/")[0]),
      [
        "https://minatokens.com",
        "https://devnet.minatokens.com",
        "https://preview.example.com",
      ]
    );
  });
});
