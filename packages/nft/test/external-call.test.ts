// The collection checks for every contract it calls that this contract got no right to use the token of the collection.
import { describe, it, mock } from "node:test";
import assert from "node:assert";
import {
  AccountUpdate,
  Bool,
  method,
  PrivateKey,
  Provable,
  PublicKey,
} from "o1js";
import {
  Collection,
  NFT,
  NFTAdmin,
  NFTData,
  NFTStandardOwner,
  NonFungibleTokenContractsFactory,
  withoutTokenRights,
} from "../src/index.js";
import {
  payForNewAccounts,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import { compileCollection, createCollection } from "./helpers/collection.js";

const { No, ParentsOwnToken, InheritFromParent, type } =
  AccountUpdate.MayUseToken;

let askedRights = No;
/** The contract of an NFT owner. It approves every pause, and it can ask for the token rights of the collection. */
class TestOwner extends NFTStandardOwner {
  // o1js shares the list with the parent class, and the decorator would change it
  static override _methods = NFTStandardOwner._methods!.filter(
    ({ methodName }) => methodName !== "canPause"
  );
  @method.returns(Bool)
  override async canPause(_collection: PublicKey, _nft: PublicKey) {
    this.self.body.mayUseToken = Provable.witness(type, () => askedRights);
    return Bool(true);
  }
}

describe("Calls of the contracts of others", () => {
  it("should check the token rights in every call", async () => {
    const events: string[] = [];
    const { prototype } = Collection as any;
    const names = Object.getOwnPropertyNames(prototype).filter((name) =>
      /^get(Admin|Owner|Approval|Update)Contract$/.test(name)
    );
    assert.strictEqual(names.length, 4);
    // the collection gets every contract of others from one of these functions
    for (const name of names) {
      const original = prototype[name];
      mock.method(
        prototype,
        name,
        function (this: unknown, ...args: unknown[]) {
          events.push("call");
          return original.apply(this, args);
        }
      );
    }
    const { isNo } = AccountUpdate.MayUseToken;
    mock.method(AccountUpdate.MayUseToken, "isNo", (update: AccountUpdate) => {
      events.push("check");
      return isNo(update);
    });
    await Collection.analyzeMethods();
    mock.restoreAll();

    const calls = events.filter((event) => event === "call").length;
    assert(calls >= 21, `only ${calls} calls`);
    assert.deepStrictEqual(
      events,
      Array.from({ length: calls }, () => ["call", "check"]).flat()
    );
  });

  it("should refuse an owner contract that asks for the token rights", async () => {
    const [creator] = (await startLocalChain()).accounts;
    const { Collection: TestCollection } = NonFungibleTokenContractsFactory({
      ownerFactory: () => TestOwner,
    });
    await compileCollection(TestCollection, NFTAdmin, TestOwner);
    const { collection, tokenId, mint } = await createCollection({
      Collection: TestCollection,
      creator,
    });
    const ownerKey = PrivateKey.random();
    const owner = ownerKey.toPublicKey();
    await send(creator, [ownerKey], async () => {
      payForNewAccounts(creator);
      await new TestOwner(owner).deploy({ admin: creator, uri: "test" });
    });
    const nft = await mint({ owner, data: { canPause: true } });
    const pause = () =>
      send(creator, [], () => collection.pauseNFTByProof(nft));
    const isPaused = () =>
      NFTData.unpack(
        new NFT(nft, tokenId).packedData.get()
      ).isPaused.toBoolean();

    for (const rights of [ParentsOwnToken, InheritFromParent]) {
      askedRights = rights;
      await rejects(
        pause(),
        "The called contract may not use the token of the caller"
      );
      assert.strictEqual(isPaused(), false);
    }

    // the same contract may pause the NFT if it does not ask for the rights
    askedRights = No;
    await pause();
    assert.strictEqual(isPaused(), true);
  });

  it("should refuse a call that it cannot check", () => {
    const Admin = withoutTokenRights(NFTAdmin);
    const admin = new Admin(PrivateKey.random().toPublicKey());
    // outside of a contract o1js does not hand over the account update
    assert.throws(() => admin.canPause(), /are not checked/);
  });
});
