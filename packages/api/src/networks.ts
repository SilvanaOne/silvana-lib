export {
  CanonicalBlockchain,
  MinaNetwork,
  networks,
  Mainnet,
  Devnet,
  Lightnet,
  Local,
};

type CanonicalBlockchain =
  | "mina:local"
  | "mina:lightnet"
  | "mina:devnet"
  | "mina:mainnet";

/**
 * MinaNetwork is the data structure for a Mina network, keeping track of the Mina and archive endpoints, chain ID, name, account manager, explorer account URL, explorer transaction URL, and faucet.
 */
interface MinaNetwork {
  /**
   * The Mina endpoints, the best one first. Give only one of them to `Mina.Network()`, as `initBlockchain()` does:
   * o1js sends each request to two nodes of a list and takes the fastest answer, even if it is an error.
   */
  mina: string[];

  /** The archive endpoints */
  archive: string[];

  /** The chain ID */
  chainId: CanonicalBlockchain;

  /** The name of the network (optional) */
  name?: string;

  /** The account manager for Lightnet (optional) */
  accountManager?: string;

  /** The explorer account URL (optional) */
  explorerAccountUrl?: string;

  /** The explorer transaction URL (optional) */
  explorerTransactionUrl?: string;

  /** The explorer token URL (optional) */
  explorerTokenUrl?: string;

  /** The launchpad URL (optional) */
  launchpadUrl?: string;

  /** The faucet URL (optional) */
  faucet?: string;
}

const Mainnet: MinaNetwork = {
  mina: [
    "https://api.minascan.io/node/mainnet/v1/graphql",
    "https://mina-mainnet-graphql.aurowallet.com/graphql",
  ],
  archive: ["https://archive-node-api.minaprotocol.com"],
  explorerAccountUrl: "https://minascan.io/mainnet/account/",
  explorerTransactionUrl: "https://minascan.io/mainnet/tx/",
  explorerTokenUrl: "https://minascan.io/mainnet/token/",
  launchpadUrl: "https://minatokens.com",
  chainId: "mina:mainnet",
  name: "Mainnet",
};

const Local: MinaNetwork = {
  mina: [],
  archive: [],
  chainId: "mina:local",
};

const Devnet: MinaNetwork = {
  mina: ["https://mina-devnet-graphql.aurowallet.com/graphql"],
  archive: ["https://devnet-archive-node-api.minaprotocol.com"],
  explorerAccountUrl: "https://minascan.io/devnet/account/",
  explorerTransactionUrl: "https://minascan.io/devnet/tx/",
  explorerTokenUrl: "https://minascan.io/devnet/token/",
  launchpadUrl: "https://minatokens.com",
  chainId: "mina:devnet",
  name: "Devnet",
  faucet: "https://faucet.minaprotocol.com",
};

const Lightnet: MinaNetwork = {
  mina: ["http://localhost:8080/graphql"],
  archive: ["http://localhost:8282"],
  accountManager: "http://localhost:8181",
  chainId: "mina:lightnet",
  name: "Lightnet",
};

const networks: MinaNetwork[] = [
  Mainnet,
  Local,
  Devnet,
  Lightnet,
];
