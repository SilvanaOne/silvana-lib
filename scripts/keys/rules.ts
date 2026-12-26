// The rules that the verification keys must follow. They need no compilation,
// so packages/abi/test/vk.test.ts checks the tables with them, too.

export type Network = "devnet" | "mainnet";
export type Key = { hash: string; data: string };
/** The keys of one network by the name of the contract. */
export type Keys = Record<string, Key>;

/** The contracts of each group must have the same key. */
const sharedKeys = [
  [
    "OfficialFungibleToken",
    "FungibleToken",
    "AdvancedFungibleToken",
    "BondingCurveFungibleToken",
  ],
  ["OfficialFungibleTokenAdmin", "FungibleTokenAdmin"],
  ["Collection", "AdvancedCollection"],
  ["NonFungibleTokenOfferContract", "NonFungibleTokenAdvancedOfferContract"],
];

/**
 * The hashes of the official token contracts (mina-fungible-token v1.1.0) for each version of o1js.
 * They were determined without this repo. VK.md explains how to get them for a new version of o1js.
 */
const officialHashes: Record<
  string,
  Record<Network, { FungibleToken: string; FungibleTokenAdmin: string }>
> = {
  "3.1.0": {
    devnet: {
      FungibleToken:
        "6674627253064359195305036457205983310106375158796811048762094086228164531728",
      FungibleTokenAdmin:
        "5816122824607183722928731060004612360577316059345043949496658622042620950752",
    },
    mainnet: {
      FungibleToken:
        "14761769338657302961160104225009553121027475752492957621901826672224754537053",
      FungibleTokenAdmin:
        "12831457246623365217609536533179047283113129616334260386717928715358018368306",
    },
  },
};

/** Returns a sentence for each broken rule. Contracts that are missing in `keys` are not checked. */
export function findBrokenRules(params: {
  network: Network;
  /** The version of o1js that made the keys. */
  o1js: string;
  keys: Keys;
  /** The keys of the other network. */
  otherKeys: Keys;
  /** The names of the contracts from before the Mesa hard fork, by the hash of their key. */
  preMesaContracts: Record<string, string>;
}): string[] {
  const { network, o1js, keys, otherKeys, preMesaContracts } = params;
  const problems: string[] = [];

  for (const group of sharedKeys) {
    const [first, ...others] = group.filter((name) => name in keys);
    for (const name of others)
      if (
        keys[name].hash !== keys[first].hash ||
        keys[name].data !== keys[first].data
      )
        problems.push(
          `${first} and ${name} must have the same key on ${network}, but they have ${keys[first].hash} and ${keys[name].hash}`
        );
  }

  const official = officialHashes[o1js]?.[network];
  if (official === undefined)
    problems.push(
      `The official token keys for o1js ${o1js} are not known. VK.md explains how to add them.`
    );
  else
    for (const [name, hash] of Object.entries(official))
      for (const contract of sharedKeys.find((group) => group.includes(name))!)
        if (contract in keys && keys[contract].hash !== hash)
          problems.push(
            `${contract} must have the official key ${hash} on ${network}, but it has ${keys[contract].hash}`
          );

  for (const [name, { hash }] of Object.entries(keys)) {
    const other = Object.keys(otherKeys).find(
      (otherName) => otherKeys[otherName].hash === hash
    );
    if (other !== undefined)
      problems.push(
        `${name} has the same key on ${network} as ${other} on the other network: ${hash}`
      );
    if (hash in preMesaContracts)
      problems.push(
        `${name} has the key of ${preMesaContracts[hash]} from before the Mesa hard fork on ${network}: ${hash}`
      );
  }
  return problems;
}
