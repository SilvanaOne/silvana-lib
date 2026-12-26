export {
  initBlockchain,
  accountBalance,
  accountBalanceMina,
  MinaNetworkInstance,
  currentNetwork,
  getNetworkIdHash,
  getCurrentNetwork,
  getDeployer,
  isLocalBlockchain,
};

import {
  Mina,
  PublicKey,
  PrivateKey,
  UInt64,
  fetchAccount,
  Field,
  Lightnet,
  CircuitString,
  NetworkId,
} from "o1js";
import {
  networks,
  MinaNetwork,
  Local,
  CanonicalBlockchain,
} from "@silvana-one/api";

/**
 * MinaNetworkInstance is the data structure for a Mina network instance, keeping track of the keys, network, and network ID hash.
 */
interface MinaNetworkInstance {
  /** The keys for the deployers */
  keys: Mina.TestPublicKey[];

  /** The network */
  network: MinaNetwork;

  /** The network ID hash */
  networkIdHash: Field;
}

let currentNetwork: MinaNetworkInstance | undefined = undefined;

function getNetworkIdHash(): Field {
  if (currentNetwork === undefined) {
    throw new Error("Network is not initialized");
  }
  return currentNetwork.networkIdHash;
}

function getCurrentNetwork(): MinaNetworkInstance {
  if (currentNetwork === undefined) {
    throw new Error("Network is not initialized");
  }
  return currentNetwork;
}

/** Returns true after `initBlockchain({ chain: "mina:local" })`. */
function isLocalBlockchain(): boolean {
  return currentNetwork?.network.chainId === "mina:local";
}

function getDeployer(): Mina.TestPublicKey | undefined {
  if (currentNetwork === undefined) {
    throw new Error("Network is not initialized");
  }
  if (currentNetwork.keys.length < 1) return undefined;
  return currentNetwork.keys[0];
}

/**
 * Initializes the Mina blockchain network
 * Due to the limitations of the Mina SDK, only one network can be initialized at a time
 * This function should be called before any other Mina functions
 * The next calls with the same chain change nothing and return the network of the first call
 *
 * The endpoints come from the parameters, else from the environment variables MINA_NODE_URL and
 * MINA_ARCHIVE_NODE_URL (or the same with the prefix NEXT_PUBLIC_), else from the `networks` table.
 * If the table has several Mina nodes, the first one that answers and is synced is used.
 * @param params.chain the blockchain to initialize
 * @param params.deployersNumber the number of deployers. On devnet and mainnet, their private keys
 * are read from the environment variable DEPLOYERS, separated by commas
 * @param params.customMinaNodeUrl the Mina node, must be in the same network as the chain
 * @param params.customMinaArchiveNodeUrl the archive node
 * @returns the Mina network instance, with the endpoints that are used
 * @throws if the Mina node belongs to another network than the chain
 */
async function initBlockchain(params: {
  chain: CanonicalBlockchain;
  deployersNumber?: number;
  proofsEnabled?: boolean;
  customMinaNodeUrl?: string;
  customMinaArchiveNodeUrl?: string;
  networkId?: NetworkId;
}): Promise<MinaNetworkInstance> {
  const {
    chain,
    deployersNumber = 0,
    proofsEnabled = true,
    customMinaNodeUrl = undefined,
    customMinaArchiveNodeUrl = undefined,
    networkId = undefined,
  } = params;
  if (isInitialized(chain)) return getCurrentNetwork();
  const networkIdHash = CircuitString.fromString(chain).hash();

  // await used for compatibility with future versions of o1js
  if (chain === "mina:local") {
    const local = await Mina.LocalBlockchain({
      proofsEnabled,
    });
    Mina.setActiveInstance(local);
    if (deployersNumber > local.testAccounts.length)
      throw new Error("Not enough test accounts");
    currentNetwork = {
      keys: local.testAccounts,
      network: Local,
      networkIdHash,
    };
    return currentNetwork;
  }

  const defaults = networks.find((n) => n.chainId === chain);
  if (defaults === undefined) {
    throw new Error("Unknown network");
  }
  const minaNodeUrl =
    customMinaNodeUrl ??
    process.env.MINA_NODE_URL ??
    process.env.NEXT_PUBLIC_MINA_NODE_URL;
  const archiveNodeUrl =
    customMinaArchiveNodeUrl ??
    process.env.MINA_ARCHIVE_NODE_URL ??
    process.env.NEXT_PUBLIC_MINA_ARCHIVE_NODE_URL;
  const minaNode = await selectMinaNode(
    minaNodeUrl ? [minaNodeUrl] : defaults.mina,
    chain
  );
  // Another call can be faster
  if (isInitialized(chain)) return getCurrentNetwork();
  const network: MinaNetwork = {
    ...defaults,
    mina: [minaNode],
    archive: archiveNodeUrl ? [archiveNodeUrl] : defaults.archive,
  };
  console.log("mina endpoint:", network.mina);
  console.log("archive endpoint:", network.archive);

  const networkInstance = Mina.Network({
    mina: network.mina,
    archive: network.archive,
    lightnetAccountManager: network.accountManager,
    networkId: networkId ?? (chain === "mina:mainnet" ? "mainnet" : "testnet"),
  });
  Mina.setActiveInstance(networkInstance);

  const keys: Mina.TestPublicKey[] = [];

  if (deployersNumber > 0) {
    if (chain === "mina:lightnet") {
      for (let i = 0; i < deployersNumber; i++) {
        const keyPair = await Lightnet.acquireKeyPair();
        const key = Mina.TestPublicKey(keyPair.privateKey);
        keys.push(key);
      }
    } else {
      const deployers = (process.env.DEPLOYERS ?? "")
        .split(",")
        .map((key) => key.trim())
        .filter((key) => key !== "");
      if (deployers.length < deployersNumber)
        throw new Error("Deployers are not set");
      for (let i = 0; i < deployersNumber; i++) {
        const privateKey = PrivateKey.fromBase58(deployers[i]);
        const key = Mina.TestPublicKey(privateKey);
        keys.push(key);
      }
    }
  }

  currentNetwork = {
    keys,
    network,
    networkIdHash,
  };
  return currentNetwork;
}

/** Returns true if the network is initialized to this chain, throws if it is initialized to another one. */
function isInitialized(chain: CanonicalBlockchain): boolean {
  if (currentNetwork === undefined) return false;
  if (currentNetwork.network.chainId !== chain)
    throw new Error(
      `Network is already initialized to different chain ${currentNetwork.network.chainId}, cannot initialize to ${chain}`
    );
  return true;
}

/**
 * Returns the first node that answers and is synced, or the first node of the list if there is none.
 * Throws if a node belongs to another network than the chain, so that a wrong URL cannot send
 * the transactions of one network to another one.
 */
async function selectMinaNode(
  urls: string[],
  chain: CanonicalBlockchain
): Promise<string> {
  if (chain !== "mina:devnet" && chain !== "mina:mainnet") return urls[0];
  for (const url of urls) {
    let networkId: string | undefined;
    let syncStatus: string | undefined;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "{ networkID syncStatus }" }),
        signal: AbortSignal.timeout(5_000),
      });
      const { data } = await response.json();
      networkId = data?.networkID;
      syncStatus = data?.syncStatus;
    } catch (error: any) {
      console.error(`Mina node ${url}:`, error?.message);
    }
    if (networkId !== undefined && networkId !== chain)
      throw new Error(
        `The Mina node belongs to the network ${networkId}, not to ${chain}`
      );
    if (networkId === chain && syncStatus === "SYNCED") return url;
    console.error(`Mina node ${url} is not available or not synced`);
  }
  return urls[0];
}

/**
 * Fetches the account balance for a given public key
 * @param address the public key
 * @returns the account balance
 */
async function accountBalance(address: PublicKey): Promise<UInt64> {
  if (!isLocalBlockchain()) await fetchAccount({ publicKey: address });
  if (Mina.hasAccount(address)) return Mina.getBalance(address);
  else return UInt64.from(0);
}

/**
 * Fetches the account balance for a given public key and returns it in Mina
 * @param address the public key
 * @returns the account balance in MINA
 */
async function accountBalanceMina(address: PublicKey): Promise<number> {
  return Number((await accountBalance(address)).toBigInt()) / 1e9;
}
