// The methods that no other local suite calls. `send()` checks that each of them can be proved.
import { before, describe, it } from "node:test";
import assert from "node:assert";
import {
  Bool,
  Field,
  Mina,
  PrivateKey,
  PublicKey,
  UInt32,
  UInt64,
  VerificationKey,
} from "o1js";
import { Whitelist } from "@silvana-one/storage";
import {
  AdminData,
  AdvancedCollection,
  Collection,
  CollectionData,
  NFT,
  NFTAdmin,
  NFTAdvancedAdmin,
  NFTData,
  NFTStandardOwner,
} from "../src/index.js";
import {
  payForNewAccounts,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import {
  compileCollection,
  createCollection,
  type TestCollection,
} from "./helpers/collection.js";

const { accounts } = await startLocalChain();
const [creator, newCreator, stranger] = accounts;

const collectionData = (collection: { packedData: { get(): Field } }) =>
  CollectionData.unpack(collection.packedData.get());

/** Every question to the admin contract about a change of the collection, and the expected answer. */
async function askAdmin(
  admin: NFTAdmin | InstanceType<typeof NFTAdvancedAdmin>,
  answers: Record<string, boolean>
) {
  const questions: Record<string, () => Promise<Bool>> = {
    canChangeName: () => admin.canChangeName(Field(1)),
    canChangeCreator: () => admin.canChangeCreator(stranger),
    canChangeBaseUri: () => admin.canChangeBaseUri(Field(1)),
    canChangeRoyalty: () => admin.canChangeRoyalty(UInt32.from(1)),
    canChangeTransferFee: () => admin.canChangeTransferFee(UInt64.from(1)),
    canSetAdmin: () => admin.canSetAdmin(stranger),
    canPause: () => admin.canPause(),
    canResume: () => admin.canResume(),
  };
  for (const [name, ask] of Object.entries(questions)) {
    let answer: Bool | undefined;
    await send(creator, [], async () => {
      answer = await ask();
    });
    assert.strictEqual(answer?.toBoolean(), answers[name] ?? false, name);
  }
}

describe("Collection with the standard admin", () => {
  let created: TestCollection<InstanceType<typeof Collection>>;
  let admin: NFTAdmin;
  before(async () => {
    await compileCollection(Collection, NFTAdmin, NFTStandardOwner);
    created = await createCollection({ Collection, creator });
    admin = new NFTAdmin(created.adminKey.toPublicKey());
  });

  it("should answer what the admin allows", () =>
    askAdmin(admin, { canPause: true, canResume: true }));

  it("should return the state of an NFT", async () => {
    const nft = await created.mint();
    let owner: Field | undefined;
    await send(stranger, [], async () => {
      const state = await created.collection.getNFTState(nft);
      owner = state.packedData.ownerX;
    });
    assert.strictEqual(owner?.toString(), creator.x.toString());
  });

  describe("NFT that belongs to a contract", () => {
    let nft: PublicKey;
    const nftData = () =>
      NFTData.unpack(new NFT(nft, created.tokenId).packedData.get());
    before(async () => {
      const key = PrivateKey.random();
      const owner = new NFTStandardOwner(key.toPublicKey());
      await send(creator, [key], async () => {
        payForNewAccounts(creator);
        await owner.deploy({ admin: creator, uri: "https://example.com" });
      });
      nft = await created.mint({
        owner: owner.address,
        data: { canPause: true, requireOwnerAuthorizationToUpgrade: true },
      });
    });

    it("should approve an address", async () => {
      await send(creator, [], () =>
        created.collection.approveAddressByProof(nft, stranger)
      );
      assert.strictEqual(nftData().approved.toBase58(), stranger.toBase58());
    });

    it("should pause and resume", async () => {
      const { collection } = created;
      await send(creator, [], () => collection.pauseNFTByProof(nft));
      assert.strictEqual(nftData().isPaused.toBoolean(), true);
      await send(creator, [], () => collection.resumeNFTByProof(nft));
      assert.strictEqual(nftData().isPaused.toBoolean(), false);
    });

    it("should change the verification key", async () => {
      const key = await VerificationKey.dummy();
      await send(creator, [], () =>
        created.collection.upgradeNFTVerificationKeyByProof(nft, key)
      );
      const { zkapp } = Mina.getAccount(nft, created.tokenId);
      assert.deepStrictEqual(zkapp?.verificationKey?.hash, key.hash);
    });
  });

  it("should limit the minting", async () => {
    await send(creator, [], () => created.collection.limitMinting());
    const { mintingIsLimited } = collectionData(created.collection);
    assert.strictEqual(mintingIsLimited.toBoolean(), true);
  });

  it("should change the owner of the admin contract", async () => {
    await send(creator, [], async () => {
      await admin.transferOwnership(newCreator);
    });
    await send(newCreator, [], async () => {
      await admin.acceptOwnership();
    });
    assert.strictEqual(admin.admin.get().toBase58(), newCreator.toBase58());
  });
});

describe("Collection with the advanced admin that allows every change", () => {
  let created: TestCollection<InstanceType<typeof AdvancedCollection>>;
  let admin: InstanceType<typeof NFTAdvancedAdmin>;
  before(async () => {
    await compileCollection(AdvancedCollection, NFTAdvancedAdmin);
    created = await createCollection({
      Collection: AdvancedCollection,
      creator,
      deployAdmin: (address) =>
        new NFTAdvancedAdmin(address).deploy({
          admin: creator,
          upgradeAuthority: PublicKey.empty(),
          whitelist: Whitelist.empty(),
          uri: "https://example.com/admin",
          adminData: AdminData.new({
            allowChangeRoyalty: true,
            allowChangeTransferFee: true,
            allowChangeBaseUri: true,
            allowChangeCreator: true,
            allowChangeAdmin: true,
            allowChangeName: true,
          }),
        }),
    });
    admin = new NFTAdvancedAdmin(created.adminKey.toPublicKey());
  });

  it("should answer what the admin allows", () =>
    askAdmin(admin, {
      canChangeName: true,
      canChangeCreator: true,
      canChangeBaseUri: true,
      canChangeRoyalty: true,
      canChangeTransferFee: true,
      canSetAdmin: true,
      canPause: true,
      canResume: true,
    }));

  it("should change the name, the URL and the fees", async () => {
    const { collection } = created;
    await send(creator, [], () => collection.setName(Field(1)));
    await send(creator, [], () => collection.setBaseURL(Field(2)));
    await send(creator, [], () => collection.setRoyaltyFee(UInt32.from(3)));
    await send(creator, [], () => collection.setTransferFee(UInt64.from(4)));
    const { royaltyFee, transferFee } = collectionData(collection);
    assert.deepStrictEqual(
      [
        collection.collectionName.get(),
        collection.baseURL.get(),
        royaltyFee,
        transferFee,
      ].map(String),
      ["1", "2", "3", "4"]
    );
  });

  it("should change the creator", async () => {
    const { collection } = created;
    await send(creator, [], async () => {
      await collection.transferOwnership(newCreator);
    });
    await send(creator, [newCreator.key], async () => {
      await collection.acceptOwnership();
    });
    assert.strictEqual(
      collection.creator.get().toBase58(),
      newCreator.toBase58()
    );
  });

  it("should change the owner of the admin contract, and the admin contract", async () => {
    await send(creator, [], async () => {
      await admin.transferOwnership(newCreator);
    });
    assert.strictEqual(admin.admin.get().toBase58(), newCreator.toBase58());
    const { collection } = created;
    await send(newCreator, [], () => collection.setAdmin(stranger));
    assert.strictEqual(collection.admin.get().toBase58(), stranger.toBase58());
  });
});
