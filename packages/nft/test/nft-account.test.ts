// The accounts of a collection and of its NFTs: state fields, permissions and the second initialize().
import { before, describe, it } from "node:test";
import assert from "node:assert";
import { Account, Field, Mina, PrivateKey, PublicKey } from "o1js";
import {
  Collection,
  CollectionData,
  fieldFromString,
  NFTAdmin,
  NFTStateStruct,
} from "../src/index.js";
import {
  assertPermissions,
  assertUnusedState,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import {
  compileCollection,
  createCollection,
  createMintParams,
  type TestCollection,
} from "./helpers/collection.js";

const { accounts } = await startLocalChain();
const [creator, owner, stranger] = accounts;
const usedFields = NFTStateStruct.sizeInFields();

describe("Collection and its NFTs", () => {
  let created: TestCollection<InstanceType<typeof Collection>>;
  let nft: PublicKey;
  before(async () => {
    await compileCollection(Collection, NFTAdmin);
    created = await createCollection({ Collection, creator });
    nft = await created.mint({ owner });
  });

  it("should have zeros in all the unused state fields", () => {
    const { collection, tokenId } = created;
    assertUnusedState(collection.address, 8);
    assertUnusedState(collection.address, usedFields, tokenId); // the Master NFT
    assertUnusedState(nft, usedFields, tokenId);
    assertUnusedState(created.adminKey.toPublicKey(), 7);
  });

  it("should set every state field of a new NFT", async () => {
    // The ledger can't show a missing one, because the state of a new account is zero anyway
    const { collection, tokenId } = created;
    const address = PrivateKey.random().toPublicKey();
    const tx = await Mina.transaction(creator, async () => {
      await collection.mintByCreator(
        createMintParams({ address, tokenId, data: { owner } })
      );
    });
    const update = tx.transaction.accountUpdates.find(({ publicKey }) =>
      publicKey.equals(address).toBoolean()
    );
    assert(update);
    const { appState } = update.body.update;
    assert(appState.every(({ isSome }) => isSome.toBoolean()));
    const unused = appState.slice(usedFields);
    assert(unused.every(({ value }) => value.toBigInt() === 0n));
  });

  it("should be read only if the unused state fields are zero", () => {
    const account = Mina.getAccount(nft, created.tokenId);
    const read = (appState: Field[]) =>
      NFTStateStruct.fromAccount({
        ...account,
        zkapp: { ...account.zkapp, appState },
      } as Account);
    const state = account.zkapp?.appState;
    assert(state);
    assert.strictEqual(
      read(state).name.toBigInt(),
      fieldFromString("Test NFT").toBigInt()
    );
    for (let field = usedFields; field < state.length; field++)
      assert.throws(
        () => read(state.map((value, i) => (i === field ? Field(1) : value))),
        /Invalid NFTStateStruct size/,
        `field ${field}`
      );
    // an account from before the Mesa fork
    assert.throws(
      () => read(state.slice(0, usedFields)),
      /Invalid NFTStateStruct size/
    );
  });

  it("should have the permissions", () => {
    const { collection, adminKey, tokenId } = created;
    assertPermissions(collection.address, {
      access: "proof",
      send: "proof",
      setVerificationKey: "proof",
      setPermissions: "impossible",
      setZkappUri: "proof",
      setTokenSymbol: "proof",
    });
    assertPermissions(adminKey.toPublicKey(), {
      access: "proof",
      setVerificationKey: "proof",
      setPermissions: "impossible",
      setZkappUri: "proof",
      setTokenSymbol: "proof",
    });
    for (const address of [nft, collection.address])
      assertPermissions(
        address,
        {
          access: "proof",
          send: "impossible",
          setVerificationKey: "proof",
          setPermissions: "impossible",
          setZkappUri: "impossible",
          setTokenSymbol: "impossible",
        },
        tokenId
      );
  });

  it("should set the state from the arguments of deploy()", () => {
    const { collection, adminKey } = created;
    assert.deepStrictEqual(
      [collection.creator.get(), collection.admin.get()].map((key) =>
        key.toBase58()
      ),
      [creator.toBase58(), adminKey.toPublicKey().toBase58()]
    );
    assert.strictEqual(
      collection.collectionName.get().toBigInt(),
      fieldFromString("Test").toBigInt()
    );
  });

  it("should reject the second initialize()", async () => {
    const { collection, key, tokenId } = created;
    // the creator signs too, so that only the Master NFT can stop the call
    await rejects(
      send(creator, [key], () =>
        collection.initialize(
          createMintParams({
            address: collection.address,
            tokenId,
            data: { owner: stranger },
          }),
          CollectionData.new({})
        )
      ),
      "Bool.assertTrue()" // the Master NFT exists
    );
  });
});
