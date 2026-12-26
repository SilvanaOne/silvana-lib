// A Mina node, an archive node and IPFS on 127.0.0.1, for the tests of the devnet run.
// Behind it is Mina.LocalBlockchain. It has a new block every BLOCK_TIME milliseconds.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { Mina, PublicKey, TokenId, UInt32 } from "o1js";

const { Types } = await import(
  new URL("bindings/mina-transaction/v1/types.js", import.meta.resolve("o1js"))
    .href
);
const BLOCK_TIME = Number(process.env.BLOCK_TIME ?? 2000);
const DEFAULT_TOKEN = TokenId.toBase58(TokenId.default);

const ledger = await Mina.LocalBlockchain({
  proofsEnabled: process.env.PROOFS !== "false",
});
Mina.setActiveInstance(ledger);
const { accounts } = JSON.parse(
  readFileSync(process.env.TEST_KEYS_FILE!, "utf8")
) as { accounts: { publicKey: string }[] };
for (const { publicKey } of accounts)
  ledger.addAccount(
    PublicKey.fromBase58(publicKey),
    String(BigInt(process.env.BALANCE ?? 100) * 1_000_000_000n)
  );

interface Command {
  hash: string;
  sender: string;
  nonce: number;
  json: any;
}
interface Block {
  height: number;
  slot: number;
  commands: { hash: string; failures: string[] | null }[];
}
interface Event {
  address: string;
  tokenId: string;
  block: Block;
  hash: string;
  status: "applied" | "failed";
  events: string[][];
}
let pool: Command[] = [];
const blocks: Block[] = [{ height: 1, slot: 1, commands: [] }];
const events: Event[] = [];
const files = new Map<string, Buffer>();
/** The next transactions disappear from the pool. */
let toDrop = 0;

const lastBlock = () => blocks[blocks.length - 1];

const accountOf = (address: string, token = DEFAULT_TOKEN) => {
  const publicKey = PublicKey.fromBase58(address);
  const tokenId = TokenId.fromBase58(token);
  return ledger.hasAccount(publicKey, tokenId)
    ? Types.Account.toJSON(ledger.getAccount(publicKey, tokenId))
    : undefined;
};
const nonceOf = (address: string) => Number(accountOf(address)?.nonce ?? 0);

async function apply(command: Command, block: Block): Promise<void> {
  let failures: string[] | null = null;
  try {
    const tx = Mina.Transaction.fromJSON(command.json);
    const { errors } = await ledger.sendTransaction(tx as any);
    if (errors.length > 0) failures = errors;
  } catch (error: any) {
    // the real node checks the signatures and the proofs before the pool
    console.error("not valid:", error.message);
    return;
  }
  block.commands.push({ hash: command.hash, failures });
  for (const { body } of command.json.accountUpdates)
    if (body.events.length > 0)
      events.push({
        address: body.publicKey,
        tokenId: body.tokenId,
        block,
        hash: command.hash,
        status: failures ? "failed" : "applied",
        events: body.events,
      });
}

async function makeBlock(): Promise<void> {
  const { height, slot } = lastBlock();
  const block: Block = { height: height + 1, slot: slot + 1, commands: [] };
  // as in Mina, the network preconditions see the previous block
  ledger.setBlockchainLength(UInt32.from(height));
  ledger.setGlobalSlot(slot);
  const commands = pool;
  pool = [];
  for (const command of commands) await apply(command, block);
  blocks.push(block);
}

function send(query: string) {
  const start = query.indexOf("zkappCommand:") + "zkappCommand:".length;
  const end = query.indexOf("\n  }) {");
  const json = JSON.parse(
    query.slice(start, end).replace(/^(\s*)(\w+):/gm, '$1"$2":')
  );
  const { publicKey: sender, nonce } = json.feePayer.body;
  const waiting = pool.filter((command) => command.sender === sender).length;
  if (Number(nonce) !== nonceOf(sender) + waiting)
    throw new Error("Invalid_nonce");
  return Mina.Transaction.hash(json).then((hash) => {
    if (toDrop > 0) toDrop--;
    else pool.push({ hash, sender, nonce: Number(nonce), json });
    return { sendZkapp: { zkapp: { hash, id: "", failureReason: null } } };
  });
}

function readAccount(address: string, token: string | undefined) {
  const account = accountOf(address, token);
  if (!account) return { account: null };
  const waiting = pool.filter(({ sender }) => sender === address).length;
  const { zkapp } = account;
  return {
    account: {
      publicKey: account.publicKey,
      token: account.tokenId,
      nonce: account.nonce,
      inferredNonce: String(Number(account.nonce) + waiting),
      balance: { total: account.balance },
      tokenSymbol: account.tokenSymbol,
      receiptChainHash: null,
      timing: {},
      permissions: account.permissions,
      delegateAccount: account.delegate && { publicKey: account.delegate },
      votingFor: account.votingFor,
      zkappState: zkapp?.appState ?? null,
      verificationKey: zkapp?.verificationKey
        ? {
            verificationKey: zkapp.verificationKey.data,
            hash: zkapp.verificationKey.hash,
          }
        : null,
      actionState: zkapp?.actionState ?? null,
      provedState: zkapp?.provedState ?? null,
      zkappUri: zkapp?.zkappUri ?? null,
    },
  };
}

function readEvents(address: string, tokenId: string) {
  return {
    events: events
      .filter((event) => event.address === address && event.tokenId === tokenId)
      .map(({ block, hash, status, events }) => ({
        blockInfo: {
          distanceFromMaxBlockHeight: lastBlock().height - block.height,
          height: block.height,
          globalSlotSinceGenesis: block.slot,
          stateHash: "",
          parentHash: "",
          chainStatus: "canonical",
        },
        eventData: events.map((data) => ({
          transactionInfo: { hash, memo: "", status },
          data,
        })),
      })),
  };
}

const epochData = {
  ledger: {
    hash: "jx7buQVWFLsXTtzRgSxbYcT8EYLS8KCZbLrfDcJxMtyy4thw2Ee",
    totalCurrency: "0",
  },
  seed: "2vafPBQ3zQdHUEDDnFGuiNvJz7s2MhTLJgSzQSnu5fnZavT27cms",
  startCheckpoint: "3NK2tkzqqK5spR2sZ7tujjqPksL45M3UUrcA4WhCkeiPtnugyE2x",
  lockCheckpoint: "3NK2tkzqqK5spR2sZ7tujjqPksL45M3UUrcA4WhCkeiPtnugyE2x",
  epochLength: "1",
};

const readBlocks = (count: number) => ({
  bestChain: blocks.slice(-count).map(({ height, slot, commands }) => ({
    stateHash: "",
    transactions: {
      zkappCommands: commands.map(({ hash, failures }) => ({
        hash,
        failureReason: failures && [{ index: "1", failures }],
      })),
    },
    protocolState: {
      blockchainState: {
        snarkedLedgerHash: epochData.ledger.hash,
        stagedLedgerHash: "",
        date: "0",
        utcDate: "0",
        stagedLedgerProofEmitted: false,
      },
      previousStateHash: "",
      consensusState: {
        blockHeight: String(height),
        slotSinceGenesis: String(slot),
        slot: String(slot),
        epoch: "0",
        epochCount: "0",
        minWindowDensity: "0",
        totalCurrency: "0",
        nextEpochData: epochData,
        stakingEpochData: epochData,
      },
    },
  })),
});

const SETTINGS = {
  networkID: "mina:devnet",
  syncStatus: "SYNCED",
  genesisConstants: {
    genesisTimestamp: "2020-01-01T00:00:00Z",
    coinbase: "720000000000",
    accountCreationFee: "1000000000",
  },
  daemonStatus: {
    consensusConfiguration: {
      epochDuration: "0",
      k: "290",
      slotDuration: String(BLOCK_TIME),
      slotsPerEpoch: "7140",
    },
  },
};

function answer(query: string): unknown {
  if (query.startsWith("mutation")) return send(query);
  const account = query.match(
    /account\(publicKey: "(\w+)"(?:, token: "(\w+)")?/
  );
  if (account) return readAccount(account[1], account[2]);
  const archive = query.match(
    /events\(input: { address: "(\w+)", tokenId: "(\w+)"/
  );
  if (archive) return readEvents(archive[1], archive[2]);
  const chain = query.match(/bestChain\(maxLength: (\d+)\)/);
  if (chain) return readBlocks(Number(chain[1]));
  return SETTINGS;
}

const server = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const json = (value: unknown) => {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(value));
  };
  const [, folder, name] = request.url!.split("/");
  if (folder === "ipfs" && request.method === "POST") {
    // 59 characters, as a real CID, because the contracts have room for 62
    const hash = createHash("sha256").update(body).digest("hex");
    const cid = `b${hash.slice(0, 58)}`;
    files.set(cid, body);
    json({ cid });
  } else if (folder === "ipfs") {
    const file = files.get(name);
    response.statusCode = file ? 200 : 404;
    response.end(file);
  } else if (folder === "drop") {
    toDrop = Number(name);
    json({});
  } else if (folder === "slots") {
    lastBlock().slot += Number(name); // no blocks for some time
    json({});
  } else if (folder === "commands") {
    json(blocks.flatMap(({ commands }) => commands));
  } else {
    try {
      json({ data: await answer(JSON.parse(body.toString()).query) });
    } catch (error: any) {
      json({ data: null, errors: [{ message: error.message }] });
    }
  }
});
server.listen(0, "127.0.0.1", () => {
  console.log(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});

for (;;) {
  await new Promise((resolve) => setTimeout(resolve, BLOCK_TIME));
  await makeBlock();
}
