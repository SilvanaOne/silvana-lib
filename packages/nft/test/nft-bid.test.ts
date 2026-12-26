import { before, describe, it } from "node:test";
import assert from "node:assert";
import {
  AccountUpdate,
  Field,
  Mina,
  Poseidon,
  PrivateKey,
  PublicKey,
  UInt64,
} from "o1js";
import { OffChainList, Whitelist } from "@silvana-one/storage";
import {
  Bid,
  BidFactory,
  Collection,
  NFT,
  NFTAddress,
  NFTAdmin,
  NFTData,
} from "../src/index.js";
import {
  assertInitialized,
  assertPermissions,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import {
  compileCollection,
  createCollection,
  type TestCollection,
} from "./helpers/collection.js";

const { accounts } = await startLocalChain();
const [creator, buyer, seller, attacker] = accounts;
const NFTBid = BidFactory({ collectionContract: () => Collection });
const mina = (amount: number) => UInt64.from(amount * 1_000_000_000);
const balanceOf = (address: PublicKey) =>
  Mina.getAccount(address).balance.toBigInt();

describe("NFT bid", () => {
  let created: TestCollection<InstanceType<typeof Collection>>;
  let bid: InstanceType<typeof NFTBid>;
  let nfts: NFTAddress[];
  /** Bids of 20 MINA and 60 points for each NFT, open to the seller only. */
  let lists: Parameters<InstanceType<typeof NFTBid>["bid"]>;

  before(async () => {
    await compileCollection(Collection, NFTAdmin, NFTBid);
    created = await createCollection({ Collection, creator });
    const { collection } = created;
    nfts = [];
    for (let i = 0; i < 2; i++) {
      const nft = await created.mint({ owner: seller });
      nfts.push(new NFTAddress({ collection: collection.address, nft }));
    }
    const value = new Bid({ price: mina(20), points: UInt64.from(60) }).pack();
    const bids = await OffChainList.create({
      list: nfts.map((nft) => ({
        key: Poseidon.hashPacked(NFTAddress, nft),
        value,
      })),
      name: "bids",
      pin: false,
    });
    const { whitelist } = await Whitelist.create({
      list: [{ address: seller, amount: mina(1000) }],
      name: "whitelist",
      json: bids.json,
    });
    lists = [bids.list.root, whitelist.list.root, whitelist.list.storage];

    const key = PrivateKey.random();
    bid = new NFTBid(key.toPublicKey());
    const deployment = new NFTBid(bid.address);
    const [bidsRoot, whitelistRoot, storage] = lists;
    // initialize() itself pays for the new account
    await send(buyer, [key], async () => {
      await deployment.deploy();
      await bid.initialize(
        mina(30),
        UInt64.from(100),
        whitelistRoot,
        bidsRoot,
        storage
      );
    });
  });

  it("should set the whole state", () => {
    assertInitialized(bid.address, 8);
    assertPermissions(bid.address, {
      access: "proof",
      setVerificationKey: "impossible",
      setPermissions: "impossible",
    });
    assert.strictEqual(bid.buyer.get().toBase58(), buyer.toBase58());
    assert.deepStrictEqual(
      [bid.bids.get(), bid.whitelist.get(), bid.storage.get()],
      lists
    );
    assert.strictEqual(balanceOf(bid.address), 30_000_000_000n);
  });

  it("should reject the second initialize()", async () => {
    // it would make the attacker the buyer, who can withdraw the deposit
    await rejects(
      send(attacker, [], () =>
        bid.initialize(mina(1), UInt64.from(100), Field(0), Field(0), lists[2])
      ),
      "Account_proved_state_precondition_unsatisfied"
    );
  });

  it("should accept deposits only from the buyer", async () => {
    await rejects(
      send(attacker, [], () => bid.deposit(mina(5), UInt64.from(100))),
      "assertEquals"
    );
    await rejects(
      send(attacker, [], async () => {
        AccountUpdate.createSigned(attacker).send({
          to: bid.address,
          amount: mina(5),
        });
      }),
      "Update_not_permitted_access"
    );
    await send(buyer, [], () => bid.deposit(mina(5), UInt64.from(100)));
    assert.strictEqual(balanceOf(bid.address), 35_000_000_000n);
  });

  it("should let only the buyer change the bids", async () => {
    await rejects(
      send(attacker, [], () => bid.bid(...lists)),
      "assertEquals"
    );
    await send(buyer, [], () => bid.bid(...lists));
  });

  it("should buy an NFT for at most the price of the bid", async () => {
    const balance = balanceOf(seller);
    await rejects(
      send(seller, [], () => bid.sell(nfts[0], mina(21))),
      "price is too high"
    );
    await send(seller, [], () => bid.sell(nfts[0], mina(19)));
    const nft = new NFT(nfts[0].nft, created.tokenId);
    const { owner } = NFTData.unpack(nft.packedData.get());
    assert.strictEqual(owner.toBase58(), buyer.toBase58());
    assert.strictEqual(
      balanceOf(seller),
      balance + 19_000_000_000n - 100_000_000n
    );
    assert.strictEqual(balanceOf(bid.address), 16_000_000_000n);
  });

  it("should not use more points than allowed", async () => {
    // the bid for the second NFT needs 60 points, and 40 are left
    await rejects(
      send(seller, [], () => bid.sell(nfts[1], mina(1))),
      "consumed points exceed max points"
    );
  });

  it("should return the deposit only to the buyer", async () => {
    const points = UInt64.from(100);
    await rejects(
      send(attacker, [], () => bid.withdraw(mina(1), points)),
      "assertEquals"
    );
    await rejects(
      send(buyer, [], () => bid.withdraw(mina(17), points)),
      "Account_balance_precondition_unsatisfied"
    );
    const balance = balanceOf(buyer);
    await send(buyer, [], () => bid.withdraw(mina(16), points));
    assert.strictEqual(
      balanceOf(buyer),
      balance + 16_000_000_000n - 100_000_000n
    );
    assert.strictEqual(balanceOf(bid.address), 0n);
  });
});
