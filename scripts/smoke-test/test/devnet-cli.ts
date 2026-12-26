// The command line of the smoke test with a fake devnet, see fake-node.ts. It cannot reach any other host.
// With PROOFS=false the transactions get dummy proofs, and the circuits are only checked.
import { Mina } from "o1js";
import { tokenVerificationKeys } from "@silvana-one/abi";
import { nftVerificationKeys } from "@silvana-one/nft";
import { devnet as sourceTable } from "../../../packages/abi/src/vk/devnet.js";
import { proofsEnabled, startLocalChain } from "../../../test/local-chain.js";
import { startDevnet } from "../chain.js";
import { flows } from "../flows/index.js";
import { o1jsVersion, prepareKeys } from "../keys.js";
import { main } from "../main.js";

const node = process.env.FAKE_NODE!;
const PINATA = ["uploads.pinata.cloud", "gateway.pinata.cloud"];

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === node) return originalFetch(input, init);
  if (!PINATA.includes(url.hostname))
    throw new Error(`The test has no access to ${url.hostname}`);
  if (url.pathname !== "/v3/files") return originalFetch(node + url.pathname);
  const file = (init!.body as FormData).get("file") as File;
  const response = await originalFetch(`${node}/ipfs`, {
    method: "POST",
    body: await file.arrayBuffer(),
  });
  return Response.json({ data: await response.json() });
};
process.env.MINA_NODE_URL = node;
process.env.MINA_ARCHIVE_NODE_URL = node;
process.env.PINATA_JWT = "fake";

const table = tokenVerificationKeys.devnet;
if (process.env.OLD_TABLES) table.o1js = "1.0.0";
else {
  // The tables look as after `npm run compile:devnet`
  table.o1js = o1jsVersion();
  Object.assign(nftVerificationKeys.devnet.vk.NFT, table.vk.NFT);
  if (proofsEnabled) {
    const names = process.argv[process.argv.indexOf("--flows") + 1].split(",");
    await startLocalChain();
    await prepareKeys(
      names.flatMap((name) =>
        Object.values(flows[name].contracts).map(({ contract }) => contract)
      ),
      { trustTables: false }
    );
    for (const [name, key] of Object.entries(table.vk))
      Object.assign(sourceTable.vk[name], key);
  }
}

/** `tx.prove()` adds proofs that nobody can verify. The fake node does not look at them. */
async function useDummyProofs(): Promise<void> {
  const { dummyBase64Proof } = await import(
    new URL("lib/proof-system/zkprogram.js", import.meta.resolve("o1js")).href
  );
  const proof: string = await dummyBase64Proof();
  const network = Mina.activeInstance;
  network.proofsEnabled = false;
  const { transaction } = network;
  network.transaction = (sender, body) => {
    const promise = transaction.call(network, sender, body);
    promise.then(
      (tx) => {
        (tx as any).prove = async () => {
          for (const update of tx.transaction.accountUpdates)
            if (update.lazyAuthorization?.kind === "lazy-proof") {
              update.authorization = { proof };
              update.lazyAuthorization = undefined;
            }
          return tx;
        };
      },
      () => {} // the caller gets the error
    );
    return promise;
  };
}

try {
  await main(process.argv.slice(2), {
    async startDevnet() {
      const chain = await startDevnet();
      if (!proofsEnabled) await useDummyProofs();
      return chain;
    },
    folder: process.env.JOURNALS!,
  });
  process.exit();
} catch (error: any) {
  console.error(`\n${error?.message ?? error}`);
  process.exit(1);
}
