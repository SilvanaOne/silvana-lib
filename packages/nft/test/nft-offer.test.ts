import { describe, it } from "node:test";
import assert from "node:assert";
import { Mina, PrivateKey, PublicKey, UInt64 } from "o1js";
import { Collection, NFT, NFTAdmin, NFTData, Offer } from "../src/index.js";
import {
  assertPermissions,
  payForNewAccounts,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import { compileCollection, createCollection } from "./helpers/collection.js";

const { accounts } = await startLocalChain();
const [creator, seller, buyer] = accounts;
const price = UInt64.from(10_000_000_000);
const balanceOf = (address: PublicKey) =>
  Mina.getAccount(address).balance.toBigInt();

await compileCollection(Collection, NFTAdmin, Offer);

/** An NFT of the seller with an offer that is approved to sell it. */
async function createOffer(requireTransferApproval: boolean) {
  const { collection, tokenId, mint } = await createCollection({
    Collection,
    creator,
    data: { requireTransferApproval },
  });
  const nft = await mint({ owner: seller });
  const key = PrivateKey.random();
  const offer = new Offer(key.toPublicKey());
  await send(seller, [key], async () => {
    payForNewAccounts(seller);
    await offer.deploy({
      collection: collection.address,
      nft,
      owner: seller,
      price,
    });
    await collection.approveAddress(nft, offer.address);
  });
  return {
    offer,
    ownerOfNFT: () =>
      NFTData.unpack(new NFT(nft, tokenId).packedData.get()).owner.toBase58(),
  };
}

describe("NFT offer", () => {
  it("should sell the NFT once", async () => {
    const { offer, ownerOfNFT } = await createOffer(false);
    // deploy() sets the state with a signature, so `provedState` stays false
    const { zkapp } = Mina.getAccount(offer.address);
    assert(zkapp?.appState.slice(8).every((f) => f.toBigInt() === 0n));
    assertPermissions(offer.address, {
      access: "proof",
      setVerificationKey: "impossible",
      setPermissions: "impossible",
    });
    const before = balanceOf(seller);
    const buy = () => send(buyer, [], () => offer.buy(buyer));
    await buy();
    assert.strictEqual(ownerOfNFT(), buyer.toBase58());
    assert.strictEqual(balanceOf(seller), before + price.toBigInt());
    await rejects(buy(), "Cannot change owner");
  });

  it("should sell an NFT whose transfers need the approval of the admin contract", async () => {
    const { offer, ownerOfNFT } = await createOffer(true);
    const before = balanceOf(seller);
    await rejects(
      send(buyer, [], () => offer.buy(buyer)),
      "assertFalse"
    );
    await send(buyer, [], () => offer.approvedBuy(buyer));
    assert.strictEqual(ownerOfNFT(), buyer.toBase58());
    assert.strictEqual(balanceOf(seller), before + price.toBigInt());
  });
});
