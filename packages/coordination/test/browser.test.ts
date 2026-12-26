import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

/** What the package may use besides the language itself. A web page has all of it. */
const WEB_APIS = {
  AbortController,
  AbortSignal,
  atob,
  Blob,
  btoa,
  clearTimeout,
  crypto,
  DOMException,
  Event,
  EventTarget,
  File,
  FormData,
  Headers,
  performance,
  Request,
  Response,
  setTimeout,
  structuredClone,
  TextDecoder,
  TextEncoder,
  URL,
  URLSearchParams,
};

/**
 * Bundles the package for a browser and loads it where nothing of Node exists, not even `process`. Like Next.js,
 * the bundler puts the values in place of the variables. Returns what the package chose.
 */
async function load(variables: Record<string, string> = {}) {
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
    entryPoints: ["src/index.ts"],
    bundle: true,
    write: false,
    platform: "browser",
    external: ["child_process"], // the README asks for this
    format: "iife",
    globalName: "lib",
    define: Object.fromEntries(
      Object.entries(variables).map(([name, value]) => [
        `process.env.${name}`,
        JSON.stringify(value),
      ])
    ),
  });
  let url: string | undefined;
  const fetch = async (request: string) => {
    url = new URL(request).origin;
    throw new Error("offline");
  };
  const context = vm.createContext({ ...WEB_APIS, console: {}, fetch });
  assert.equal(vm.runInContext("typeof process", context), "undefined");
  vm.runInContext(outputFiles[0].text, context);
  const lib = vm.runInContext("lib", context);
  await lib.getSuiClient().core.getReferenceGasPrice().catch(() => {});
  return {
    network: lib.network,
    url,
    registryPackage: lib.silvanaRegistryPackage,
    registryAddress: lib.silvanaRegistryAddress,
    walrusDaemon: lib.walrusDaemon,
  };
}

describe("In a browser", () => {
  it("the package loads and uses the defaults", async () => {
    assert.deepEqual(await load(), {
      network: "testnet",
      url: "https://fullnode.testnet.sui.io",
      registryPackage:
        "0x6bae7fdb076da8fb64bc6c43244dbd6fe65db9500fed935b8305c27d2225c4f0",
      registryAddress: undefined,
      walrusDaemon: "testnet",
    });
  });

  for (const network of ["testnet", "devnet", "mainnet"]) {
    it(`the package uses the values that Next.js puts in, for ${network}`, async () => {
      const values = {
        NEXT_PUBLIC_SUI_CHAIN: network,
        [`NEXT_PUBLIC_SUI_${network.toUpperCase()}_URL`]:
          "https://node.example.com",
        NEXT_PUBLIC_SILVANA_REGISTRY_PACKAGE: "0xa",
        NEXT_PUBLIC_SILVANA_REGISTRY_ADDRESS: "0xb",
        NEXT_PUBLIC_WALRUS_DAEMON: "local",
      };
      assert.deepEqual(await load(values), {
        network,
        url: "https://node.example.com",
        registryPackage: "0xa",
        registryAddress: "0xb",
        walrusDaemon: "local",
      });
    });
  }
});
