import { before, describe, it } from "node:test";
import { PrivateKey, PublicKey } from "o1js";
import { Whitelist } from "@silvana-one/storage";
import { VerificationKeyUpgradeAuthority } from "@silvana-one/upgradable";
import {
  AdminData,
  AdvancedCollection,
  CollectionErrors,
  MintParamsOption,
  MintRequest,
  NFTAdvancedAdmin,
  NFTTransactionContext,
} from "../src/index.js";
import {
  assertPermissions,
  assertUnusedState,
  payForNewAccounts,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import { withForgedWitnesses } from "../../../test/forged-witness.js";
import {
  compileCollection,
  createCollection,
  createMintParams,
  type TestCollection,
} from "./helpers/collection.js";

const { accounts } = await startLocalChain();
const [creator, listed, stranger] = accounts;

describe("Advanced NFT admin", () => {
  let created: TestCollection<InstanceType<typeof AdvancedCollection>>;
  const nftKey = PrivateKey.random();
  const mint = (sender: typeof listed, owner: PublicKey) =>
    send(sender, [nftKey], async () => {
      payForNewAccounts(sender);
      await created.collection.mint(
        new MintRequest({
          address: nftKey.toPublicKey(),
          owner,
          context: NFTTransactionContext.empty(),
        })
      );
    });

  before(async () => {
    await compileCollection(
      AdvancedCollection,
      NFTAdvancedAdmin,
      VerificationKeyUpgradeAuthority
    );
    const { whitelist } = await Whitelist.create({
      list: [creator, listed].map((address) => ({ address })),
    });
    created = await createCollection({
      Collection: AdvancedCollection,
      creator,
      deployAdmin: (address) =>
        new NFTAdvancedAdmin(address).deploy({
          admin: creator,
          upgradeAuthority: PublicKey.empty(),
          whitelist,
          uri: "https://example.com/admin",
          adminData: AdminData.new(),
        }),
    });
  });

  it("should have the permissions and use 8 state fields", () => {
    const address = created.adminKey.toPublicKey();
    assertUnusedState(address, 8);
    assertPermissions(address, {
      access: "proof",
      setVerificationKey: "proof",
      setPermissions: "impossible",
      setZkappUri: "impossible",
      setTokenSymbol: "impossible",
    });
  });

  it("should reject a deployment that would block it for ever", async () => {
    const key = PrivateKey.random();
    const deploy = (canPause: boolean) =>
      send(creator, [key], async () => {
        payForNewAccounts(creator);
        await new NFTAdvancedAdmin(key.toPublicKey()).deploy({
          admin: creator,
          upgradeAuthority: PublicKey.empty(),
          whitelist: Whitelist.empty(),
          uri: "https://example.com/admin",
          adminData: AdminData.new({ isPaused: true, canPause }),
        });
      });
    await rejects(deploy(false), "Cannot deploy paused contract");
    await deploy(true);
  });

  it("should not be given to the empty address", async () => {
    const admin = new NFTAdvancedAdmin(created.adminKey.toPublicKey());
    await rejects(
      send(creator, [], async () => {
        await admin.transferOwnership(PublicKey.empty());
      }),
      "The new admin address is empty"
    );
  });

  it("should let only the creator mint", async () => {
    await created.mint({ owner: listed });
    await rejects(mint(stranger, stranger), "Address not whitelisted");
    await rejects(mint(stranger, listed), "Sender address not whitelisted");
    await rejects(mint(listed, listed), CollectionErrors.cannotMint);
  });

  it("should not take the answer of canMint() from the prover", async () => {
    const answer = MintParamsOption.fromValue(
      createMintParams({
        address: nftKey.toPublicKey(),
        tokenId: created.tokenId,
        data: { owner: listed },
      })
    );
    await rejects(
      withForgedWitnesses({ MintParamsOption: () => answer }, () =>
        mint(listed, listed)
      ),
      "Nothing to forge: MintParamsOption"
    );
  });
});
