import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TESTNET_PACKAGE =
  "0x6bae7fdb076da8fb64bc6c43244dbd6fe65db9500fed935b8305c27d2225c4f0";

/** Loads the package in a new process that has only these variables, and returns what it chose. */
const script = `
  let url;
  globalThis.fetch = async (request) => {
    url = new URL(request).origin;
    throw new Error("offline");
  };
  const { network, suiClient, getSuiClient } = await import("./src/sui-client.ts");
  const { silvanaRegistryPackage, silvanaRegistryAddress } = await import("./src/package.ts");
  await getSuiClient().core.getReferenceGasPrice().catch(() => {});
  console.log(JSON.stringify({
    network,
    clientNetwork: suiClient.network,
    url,
    registryPackage: silvanaRegistryPackage,
    registryAddress: silvanaRegistryAddress,
  }));`;
const command: [string, string[]] = [
  process.execPath,
  ["--import", "tsx", "--input-type=module", "--eval", script],
];
const cwd = fileURLToPath(new URL("..", import.meta.url));
const load = (env: NodeJS.ProcessEnv) =>
  JSON.parse(execFileSync(...command, { cwd, env, encoding: "utf8" }));

describe("network, client and registry from the environment", () => {
  it("uses testnet by default", () => {
    assert.deepEqual(load({}), {
      network: "testnet",
      clientNetwork: "testnet",
      url: "https://fullnode.testnet.sui.io",
      registryPackage: TESTNET_PACKAGE,
    });
  });

  it("knows the fullnode of every network", () => {
    const urls = {
      devnet: "https://fullnode.devnet.sui.io",
      localnet: "http://127.0.0.1:9000",
      mainnet: "https://fullnode.mainnet.sui.io",
    };
    for (const [network, url] of Object.entries(urls)) {
      assert.deepEqual(load({ SUI_CHAIN: network }), {
        network,
        clientNetwork: network,
        url,
        registryPackage: "@silvana/agent",
      });
    }
  });

  it("takes the values from the variables", () => {
    assert.deepEqual(
      load({
        NEXT_PUBLIC_SUI_CHAIN: "devnet",
        SUI_CHAIN: "mainnet",
        SUI_DEVNET_URL: "https://devnet.example.com",
        NEXT_PUBLIC_SUI_DEVNET_URL: "https://public.example.com",
        SUI_MAINNET_URL: "https://mainnet.example.com",
        NEXT_PUBLIC_SILVANA_REGISTRY_PACKAGE: "0xa",
        NEXT_PUBLIC_SILVANA_REGISTRY_ADDRESS: "0xb",
      }),
      {
        network: "devnet",
        clientNetwork: "devnet",
        url: "https://devnet.example.com",
        registryPackage: "0xa",
        registryAddress: "0xb",
      }
    );
  });

  it("takes the URL of every network from the variables", () => {
    for (const network of ["testnet", "devnet", "mainnet"]) {
      const name = `SUI_${network.toUpperCase()}_URL`;
      const withPublic = {
        SUI_CHAIN: network,
        [`NEXT_PUBLIC_${name}`]: "https://public.example.com",
      };
      const withBoth = { ...withPublic, [name]: "https://own.example.com" };
      assert.equal(load(withPublic).url, "https://public.example.com", network);
      assert.equal(load(withBoth).url, "https://own.example.com", network);
    }
  });

  it("treats an empty value as not set", () => {
    // a line without a value in a .env file
    assert.deepEqual(
      load({
        NEXT_PUBLIC_SUI_CHAIN: "",
        SUI_CHAIN: "",
        SUI_TESTNET_URL: "",
        NEXT_PUBLIC_SUI_TESTNET_URL: "",
        SILVANA_REGISTRY_PACKAGE: "",
        NEXT_PUBLIC_SILVANA_REGISTRY_PACKAGE: "",
        SILVANA_REGISTRY_ADDRESS: "",
        NEXT_PUBLIC_SILVANA_REGISTRY_ADDRESS: "",
      }),
      load({})
    );
    const { registryPackage, registryAddress } = load({
      SILVANA_REGISTRY_PACKAGE: "",
      NEXT_PUBLIC_SILVANA_REGISTRY_PACKAGE: "0xa",
      SILVANA_REGISTRY_ADDRESS: "",
      NEXT_PUBLIC_SILVANA_REGISTRY_ADDRESS: "0xb",
    });
    assert.deepEqual([registryPackage, registryAddress], ["0xa", "0xb"]);
  });

  it("rejects an unknown network", () => {
    for (const name of ["tesnet", "constructor"]) {
      const { status, stderr } = spawnSync(...command, {
        cwd,
        env: { SUI_CHAIN: name },
        encoding: "utf8",
      });
      assert.notEqual(status, 0);
      assert.match(stderr, new RegExp(`Unknown Sui network "${name}"`));
      assert.match(stderr, /testnet, devnet, localnet, mainnet/);
    }
  });
});
