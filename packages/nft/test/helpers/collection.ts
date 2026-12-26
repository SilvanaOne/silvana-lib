// A collection on the local chain, for the suites that test single contracts and not the whole user flow.
import { Field, Mina, PrivateKey, PublicKey, UInt32, UInt64 } from "o1js";
import { Storage } from "@silvana-one/storage";
import {
  CollectionData,
  CollectionFactory,
  fieldFromString,
  MintParams,
  NFT,
  NFTAdmin,
  NFTData,
} from "../../src/index.js";
import { payForNewAccounts, send } from "../../../../test/local-chain.js";
import { compile } from "./compile.js";

/** A valid IPFS address, but nothing is stored there. */
export const testStorage = Storage.fromString("bafkrei" + "a".repeat(52));

type CollectionContract = InstanceType<ReturnType<typeof CollectionFactory>>;

export interface TestCollection<T extends CollectionContract> {
  collection: T;
  creator: Mina.TestPublicKey;
  key: PrivateKey;
  tokenId: Field;
  adminKey: PrivateKey;
  /** Mints an NFT and returns its address. */
  mint(params?: {
    owner?: PublicKey;
    data?: Partial<Parameters<typeof NFTData.new>[0]>;
  }): Promise<PublicKey>;
}

export function createMintParams(params: {
  address: PublicKey;
  tokenId: Field;
  data: Parameters<typeof NFTData.new>[0];
}): MintParams {
  return new MintParams({
    name: fieldFromString("Test NFT"),
    address: params.address,
    tokenId: params.tokenId,
    data: NFTData.new(params.data),
    fee: UInt64.zero,
    metadata: Field(1),
    storage: testStorage,
    metadataVerificationKeyHash: Field(0),
    expiry: UInt32.MAXINT(),
  });
}

/** Compiles the contracts of a collection, or gives them their keys with PROOFS=false. */
export async function compileCollection(
  ...contracts: unknown[]
): Promise<void> {
  await compile(NFT, "NFT");
  for (const contract of contracts) await compile(contract);
}

/** Deploys a collection and its admin contract. The contracts must be compiled. */
export async function createCollection<T extends CollectionContract>(params: {
  Collection: new (address: PublicKey) => T;
  creator: Mina.TestPublicKey;
  data?: Parameters<typeof CollectionData.new>[0];
  /** Deploys the admin contract, an NFTAdmin of the creator by default. */
  deployAdmin?: (address: PublicKey) => Promise<void>;
}): Promise<TestCollection<T>> {
  const {
    Collection,
    creator,
    data,
    deployAdmin = (address) =>
      new NFTAdmin(address).deploy({
        admin: creator,
        uri: "https://example.com/admin",
      }),
  } = params;
  const key = PrivateKey.random();
  const adminKey = PrivateKey.random();
  const address = key.toPublicKey();
  const collection = new Collection(address);
  const tokenId = collection.deriveTokenId();

  // deploy() and initialize() do not need the same instance
  const deployment = new Collection(address);
  await send(creator, [key, adminKey], async () => {
    payForNewAccounts(creator, 3);
    await deployAdmin(adminKey.toPublicKey());
    await deployment.deploy({
      creator,
      collectionName: fieldFromString("Test"),
      baseURL: fieldFromString("ipfs"),
      admin: adminKey.toPublicKey(),
      symbol: "NFT",
      url: "https://example.com/collection",
    });
    await collection.initialize(
      createMintParams({ address, tokenId, data: { owner: creator } }),
      CollectionData.new(data ?? {})
    );
  });

  return {
    collection,
    creator,
    key,
    tokenId,
    adminKey,
    async mint({ owner = creator, data = {} } = {}) {
      const nftKey = PrivateKey.random();
      // the method itself pays for the new account
      await send(creator, [nftKey], async () => {
        await collection.mintByCreator(
          createMintParams({
            address: nftKey.toPublicKey(),
            tokenId,
            data: { owner, ...data },
          })
        );
      });
      return nftKey.toPublicKey();
    },
  };
}
