// Every NFT transaction that the builders create, sent to a chain in memory.
import { before, describe, it } from "node:test";
import assert from "node:assert";
import { Mina, PrivateKey, PublicKey, TokenId } from "o1js";
import { NFT, NFTData } from "@silvana-one/nft";
import {
  buildNftCollectionLaunchTransaction,
  buildNftMintTransaction,
  buildNftTransaction,
  getContractInfo,
  getNftSymbolAndAdmin,
} from "../src/index.js";
import {
  assertPermissions,
  assertUnusedState,
  rejects,
  startLocalChain,
  submit,
} from "../../../test/local-chain.js";
import {
  compileContracts,
  nonceOf,
  units,
  withExtraState,
  type OmitEach,
} from "./helpers/builders.js";

const { chain: localChain, accounts } = await startLocalChain();
const [creator, alice, bob, buyer, prover] = accounts;
const chain = "mina:local";
const URL = "https://example.com/collection";

type NftArgs = Parameters<typeof buildNftTransaction>[0]["args"];

const metadataOf = (name: string) => ({
  name,
  image: "https://example.com/image.png",
  description: `The description of ${name}`,
  traits: [{ key: "color", type: "string" as const, value: "blue" }],
});

describe("NFT collection", () => {
  const collectionKey = PrivateKey.random();
  const adminKey = PrivateKey.random();
  const nftKey = PrivateKey.random();
  const collection = collectionKey.toPublicKey();
  const nft = nftKey.toPublicKey();
  const tokenId = TokenId.derive(collection);
  const addresses = {
    collectionAddress: collection.toBase58(),
    nftAddress: nft.toBase58(),
  };
  const nftData = () => NFTData.unpack(new NFT(nft, tokenId).packedData.get());

  /** Builds and sends a transaction with the NFT. */
  async function execute(
    sender: Mina.TestPublicKey,
    args: OmitEach<NftArgs, "sender" | "collectionAddress" | "nftAddress">,
    signers: PrivateKey[] = []
  ) {
    const { tx, ...result } = await buildNftTransaction({
      chain,
      args: {
        ...args,
        ...addresses,
        sender: sender.toBase58(),
        nonce: nonceOf(sender),
      } as NftArgs,
      provingKey: prover.toBase58(),
      provingFee: units(0.1),
    });
    await submit(tx, [sender.key, ...signers]);
    return result;
  }

  before(() =>
    compileContracts(
      "NFT",
      "Collection",
      "NFTAdmin",
      "NonFungibleTokenOfferContract"
    )
  );

  it("should be launched", async () => {
    const { tx, storage, metadataRoot } =
      await buildNftCollectionLaunchTransaction({
        chain,
        args: {
          txType: "nft:launch",
          adminContract: "standard",
          sender: creator.toBase58(),
          nonce: nonceOf(creator),
          collectionName: "Test collection",
          symbol: "TEST",
          url: URL,
          collectionAddress: addresses.collectionAddress,
          adminContractAddress: adminKey.toPublicKey().toBase58(),
          masterNFT: {
            name: "Test collection",
            data: { owner: creator.toBase58() },
            metadata: metadataOf("Test collection"),
          },
        },
      });
    await submit(tx, [creator.key, collectionKey, adminKey]);
    assertUnusedState(collection, 8);
    assert.strictEqual(Mina.getAccount(collection).tokenSymbol, "TEST");
    assert.strictEqual(Mina.getAccount(collection).zkapp?.zkappUri, URL);
    const masterNFT = new NFT(collection, tokenId);
    assert.strictEqual(masterNFT.storage.get().toString(), storage);
    assert.strictEqual(masterNFT.metadata.get().toJSON(), metadataRoot);
  });

  it("should mint an NFT", async () => {
    const { tx, collectionName, nftName } = await buildNftMintTransaction({
      chain,
      args: {
        txType: "nft:mint",
        sender: creator.toBase58(),
        nonce: nonceOf(creator),
        collectionAddress: addresses.collectionAddress,
        nftMintParams: {
          name: "First",
          address: addresses.nftAddress,
          data: { owner: alice.toBase58() },
          metadata: metadataOf("First"),
        },
      },
    });
    await submit(tx, [creator.key, nftKey]);
    assert.deepStrictEqual(
      [collectionName, nftName],
      ["Test collection", "First"]
    );
    assertUnusedState(nft, 8, tokenId);
    assert.strictEqual(nftData().owner.toBase58(), alice.toBase58());
  });

  it("should let the owner transfer the NFT", async () => {
    const { symbol, nftName } = await execute(alice, {
      txType: "nft:transfer",
      nftTransferParams: { from: alice.toBase58(), to: bob.toBase58() },
    });
    assert.deepStrictEqual([symbol, nftName], ["TEST", "First"]);
    assert.strictEqual(nftData().owner.toBase58(), bob.toBase58());
  });

  it("should let the owner approve an address", async () => {
    const approve = (to?: PublicKey) =>
      execute(bob, {
        txType: "nft:approve",
        nftApproveParams: { to: to?.toBase58() },
      });
    await approve(alice);
    assert.strictEqual(nftData().approved.toBase58(), alice.toBase58());
    await approve(undefined);
    assert(nftData().approved.isEmpty().toBoolean());
  });

  it("should let the owner sell the NFT", async () => {
    const offerKey = PrivateKey.random();
    const offer = offerKey.toPublicKey();
    await execute(
      bob,
      {
        txType: "nft:sell",
        nftSellParams: { price: 10, offerAddress: offer.toBase58() },
      },
      [offerKey]
    );
    assertUnusedState(offer, 8);
    assertPermissions(offer, {
      access: "proof",
      setVerificationKey: "impossible",
      setPermissions: "impossible",
    });
    const balance = Mina.getBalance(bob).toBigInt();
    await execute(buyer, { txType: "nft:buy", nftBuyParams: {} });
    assert.strictEqual(nftData().owner.toBase58(), buyer.toBase58());
    assert.strictEqual(
      Mina.getBalance(bob).toBigInt(),
      balance + BigInt(units(10))
    );
  });

  it("should not be read, if an unused state field is not zero", async () => {
    const read = () =>
      getNftSymbolAndAdmin({
        txType: "nft:transfer",
        collectionAddress: collection,
        nftAddress: nft,
        chain,
      });
    const { adminType } = await read();
    assert.strictEqual(adminType, "standard");
    const contracts = {
      NFT: nft,
      Collection: collection,
      NFTAdmin: adminKey.toPublicKey(),
    };
    for (const [name, address] of Object.entries(contracts))
      await rejects(
        withExtraState(localChain, address, read),
        ` of ${name} is not zero`
      );
    await rejects(
      withExtraState(localChain, nft, () =>
        getContractInfo({ address: nft, tokenId, chain })
      ),
      " of NFT is not zero"
    );
  });
});
