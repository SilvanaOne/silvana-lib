// The steps that the NFT flow and the auction flow share.
import assert from "node:assert";
import {
  buildNftCollectionLaunchTransaction,
  buildNftMintTransaction,
  buildNftTransaction,
} from "@silvana-one/abi";
import { NFT, NFTData } from "@silvana-one/nft";
import {
  ACCOUNT_FEE,
  FlowContext,
  FlowDefinition,
  PAYER,
  Step,
  Tx,
  TxParams,
} from "../flow.js";

type NftArgs = Parameters<typeof buildNftTransaction>[0]["args"];
/** `Omit` for each member of a union. */
type OmitEach<T, Key extends PropertyKey> = T extends unknown
  ? Omit<T, Key>
  : never;

/** The files that go to IPFS stay small. */
const metadataOf = (name: string) => ({
  name,
  image: "https://example.com/image.png",
  description: "Smoke test",
  traits: [{ key: "color", type: "string" as const, value: "blue" }],
});

export const nftData = (flow: FlowContext) =>
  NFTData.unpack(
    new NFT(flow.address("nft"), flow.tokenId("collection")).packedData.get()
  );

export const assertOwner = (flow: FlowContext, owner: string) =>
  assert.strictEqual(
    nftData(flow).owner.toBase58(),
    flow.base58(owner),
    `the owner of the NFT is not ${owner}`
  );

/** `approved` is the name of an account, or undefined for nobody. */
export const assertApproved = (flow: FlowContext, approved?: string) => {
  const address = nftData(flow).approved;
  if (approved)
    assert.strictEqual(address.toBase58(), flow.base58(approved), "approved");
  else assert(address.isEmpty().toBoolean(), "the NFT is still approved");
};

/** A transaction with the NFT of the flow. */
export async function nftTransaction(
  flow: FlowContext,
  { sender, nonce, fee }: TxParams,
  args: OmitEach<
    NftArgs,
    "sender" | "nonce" | "fee" | "collectionAddress" | "nftAddress"
  >
): Promise<Tx> {
  const { tx } = await buildNftTransaction({
    chain: flow.chain.id,
    args: {
      ...args,
      sender: sender.toBase58(),
      nonce,
      fee,
      collectionAddress: flow.base58("collection"),
      nftAddress: flow.base58("nft"),
    } as NftArgs,
  });
  return tx;
}

/** `contract` is the name of the collection contract. */
export const collectionContracts = (
  contract: string
): FlowDefinition["contracts"] => ({
  collection: { contract, address: "collection" },
  admin: { contract: "NFTAdmin", address: "admin" },
  masterNFT: { contract: "NFT", address: "collection", token: "collection" },
  nft: { contract: "NFT", address: "nft", token: "collection" },
});

export const launchCollection: Step = {
  name: "launch",
  sender: PAYER,
  pays: 3n * ACCOUNT_FEE, // the collection, the admin contract and the master NFT
  signers: ["collection", "admin"],
  deploys: ["collection", "admin", "masterNFT"],
  async build(flow, { sender, nonce, fee }) {
    const name = "Smoke test";
    const { tx } = await buildNftCollectionLaunchTransaction({
      chain: flow.chain.id,
      args: {
        txType: "nft:launch",
        adminContract: "standard",
        sender: sender.toBase58(),
        nonce,
        fee,
        collectionName: name,
        symbol: "SMOKE",
        url: "https://example.com/collection",
        collectionAddress: flow.base58("collection"),
        adminContractAddress: flow.base58("admin"),
        masterNFT: {
          name,
          data: { owner: sender.toBase58() },
          metadata: metadataOf(name),
        },
      },
    });
    return tx;
  },
  check() {}, // the checks of the contracts are enough
};

export const mintNft = (owner: string): Step => ({
  name: "mint",
  sender: PAYER,
  pays: ACCOUNT_FEE,
  signers: ["nft"],
  deploys: ["nft"],
  async build(flow, { sender, nonce, fee }) {
    const name = "Smoke NFT";
    const { tx } = await buildNftMintTransaction({
      chain: flow.chain.id,
      args: {
        txType: "nft:mint",
        sender: sender.toBase58(),
        nonce,
        fee,
        collectionAddress: flow.base58("collection"),
        nftMintParams: {
          name,
          address: flow.base58("nft"),
          data: { owner: flow.base58(owner) },
          metadata: metadataOf(name),
        },
      },
    });
    return tx;
  },
  check: (flow) => assertOwner(flow, owner),
});

export const transferNft = (params: {
  name: string;
  from: string;
  to: string;
  after: string[];
}): Step => ({
  name: params.name,
  sender: params.from,
  after: params.after,
  pays: 0n,
  build: (flow, tx) =>
    nftTransaction(flow, tx, {
      txType: "nft:transfer",
      nftTransferParams: {
        from: flow.base58(params.from),
        to: flow.base58(params.to),
      },
    }),
  check: (flow) => assertOwner(flow, params.to),
});
