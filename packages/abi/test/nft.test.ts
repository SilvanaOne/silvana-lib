// Every NFT transaction that the builders create, sent to a chain in memory.
import { before, describe, it, mock } from "node:test";
import assert from "node:assert";
import { Field, Mina, Permissions, PrivateKey, PublicKey, TokenId } from "o1js";
import { NFT, NFTData } from "@silvana-one/nft";
import {
  buildNftCollectionLaunchTransaction,
  buildNftMintTransaction,
  buildNftTransaction,
  getContractInfo,
  getNftSymbolAndAdmin,
  tokenVerificationKeys,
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
  withChangedContract,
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

/** The last slot in which each account update is valid. */
const expiryOf = (tx: Mina.Transaction<false, false>) =>
  tx.transaction.accountUpdates.map(({ body }) =>
    body.preconditions.network.globalSlotSinceGenesis.value.upper.toString()
  );

/** Runs the body as if 150 slots have passed. The current slot of a local chain follows the clock. */
async function later<T>(body: () => Promise<T>): Promise<T> {
  const slot = Mina.currentSlot().add(150);
  const currentSlot = mock.method(localChain, "currentSlot", () => slot);
  try {
    return await body();
  } finally {
    currentSlot.mock.restore();
  }
}

describe("NFT collection", () => {
  it("should not be launched for a creator who has no account", async () => {
    // a transfer with a fee would fail, because nobody pays for the account of the creator
    const address = () => PrivateKey.random().toPublicKey().toBase58();
    await rejects(
      buildNftCollectionLaunchTransaction({
        chain,
        args: {
          txType: "nft:launch",
          adminContract: "standard",
          sender: creator.toBase58(),
          nonce: nonceOf(creator),
          creator: address(),
          collectionName: "Test collection",
          symbol: "TEST",
          collectionAddress: address(),
          adminContractAddress: address(),
          masterNFT: {
            name: "Test collection",
            data: { owner: creator.toBase58() },
            metadata: metadataOf("Test collection"),
          },
        },
      }),
      "Creator does not have account"
    );
  });
});

for (const requireTransferApproval of [false, true])
  describe(`NFT collection, requireTransferApproval: ${requireTransferApproval}`, () => {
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
    const nftData = () =>
      NFTData.unpack(new NFT(nft, tokenId).packedData.get());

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
      const { tx, request, storage, metadataRoot } =
        await buildNftCollectionLaunchTransaction({
          chain,
          args: {
            txType: "nft:launch",
            adminContract: "standard",
            sender: creator.toBase58(),
            nonce: nonceOf(creator),
            collectionName: "Test collection",
            symbol: "TEST",
            collectionData: { requireTransferApproval },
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
      // The prover builds the transaction again
      const rebuilt = await later(() =>
        buildNftCollectionLaunchTransaction({ chain, args: request })
      );
      assert.deepStrictEqual(expiryOf(rebuilt.tx), expiryOf(tx));
      // It can wait for 5 hours, 200 slots of 90 seconds
      localChain.setGlobalSlot(200);
      await submit(tx, [creator.key, collectionKey, adminKey]);
      assertUnusedState(collection, 8);
      assert.strictEqual(Mina.getAccount(collection).tokenSymbol, "TEST");
      assert.strictEqual(Mina.getAccount(collection).zkapp?.zkappUri, URL);
      const masterNFT = new NFT(collection, tokenId);
      assert.strictEqual(masterNFT.storage.get().toString(), storage);
      assert.strictEqual(masterNFT.metadata.get().toJSON(), metadataRoot);
    });

    it("should mint an NFT", async () => {
      const mint = await buildNftMintTransaction({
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
      const { tx, collectionName, nftName } = mint;
      const rebuilt = await later(() =>
        buildNftMintTransaction({ chain, args: mint.request })
      );
      assert.deepStrictEqual(expiryOf(rebuilt.tx), expiryOf(tx));
      localChain.setGlobalSlot(200);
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
        nftTransferParams: {
          from: alice.toBase58(),
          to: bob.toBase58(),
          requireApproval: requireTransferApproval,
        },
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
      const buy = (price?: number) =>
        execute(buyer, { txType: "nft:buy", nftBuyParams: { price: price! } });
      await rejects(buy(undefined), "Price is required");
      await rejects(buy(9.99), "The price of the offer has changed to 10 MINA");
      const { data, hash } = tokenVerificationKeys.devnet.vk.NFTAdmin;
      const falseOffers: [string, Parameters<typeof withChangedContract>[2]][] =
        [
          [
            "Unknown verification key of the offer",
            ({ verificationKey }) => {
              Object.assign(verificationKey!, { data, hash: Field(hash) });
            },
          ],
          [
            "The offer is for another NFT", // collection
            ({ appState }) => {
              appState[3] = alice.x;
            },
          ],
          [
            "The offer is for another NFT",
            ({ appState }) => {
              appState[5] = alice.x;
            },
          ],
        ];
      for (const [reason, change] of falseOffers)
        await rejects(
          withChangedContract(localChain, offer, change, () => buy(10)),
          reason
        );
      // with these permissions the seller could take the NFT back, if the seller has deployed the collection
      for (const [name, address] of [
        ["collection", collection],
        ["NFT", nft],
      ] as const)
        for (const permission of ["access", "editState"] as const)
          await rejects(
            withChangedContract(
              localChain,
              address,
              (_, { permissions }) => {
                permissions[permission] = Permissions.proofOrSignature();
              },
              () => buy(10)
            ),
            `The ${name} has wrong permissions`
          );
      await buy(10);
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

      // contracts with the code of somebody else
      for (const name of ["NFT", "Collection"] as const)
        await rejects(
          withChangedContract(
            localChain,
            contracts[name],
            ({ verificationKey }) => {
              const { data, hash } = tokenVerificationKeys.devnet.vk.NFTAdmin;
              Object.assign(verificationKey!, { data, hash: Field(hash) });
            },
            read
          ),
          `Unknown verification key of the ${
            name === "NFT" ? "NFT" : "collection"
          }`
        );

      // the same admin contract with the key of the advanced one
      const { data, hash } = tokenVerificationKeys.devnet.vk.NFTAdvancedAdmin;
      await rejects(
        withChangedContract(
          localChain,
          contracts.NFTAdmin,
          ({ appState, verificationKey }) => {
            Object.assign(verificationKey!, { data, hash: Field(hash) });
            appState[appState.length - 1] = Field(1);
          },
          read
        ),
        " of NFTAdvancedAdmin is not zero"
      );
    });
  });
