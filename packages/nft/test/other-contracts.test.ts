// Contracts and methods that the other local suites do not call. `send()` checks that each call can be proved.
import { describe, it } from "node:test";
import assert from "node:assert";
import {
  Bool,
  Field,
  method,
  Poseidon,
  PrivateKey,
  Provable,
  PublicKey,
  SmartContract,
  UInt64,
  VerificationKey,
} from "o1js";
import {
  OffChainList,
  pinJSON,
  Storage,
  Whitelist,
} from "@silvana-one/storage";
import {
  PublicKeyOption,
  UpgradeAuthorityAnswer,
  VerificationKeyUpgradeData,
} from "@silvana-one/upgradable";
import {
  AdminData,
  Bid,
  BidFactory,
  Collection,
  Metadata,
  MintParams,
  MintParamsOption,
  MintRequest,
  NFT,
  NFTAddress,
  NFTAdmin,
  NFTAdvancedAdminContract,
  NFTData,
  NFTGameProgram,
  NFTStandardApproval,
  NFTStandardOwner,
  NFTStandardUpdate,
  NFTState,
  NFTStateStruct,
  NFTTransactionContext,
  NonFungibleTokenContractsFactory,
  TransferByProofParams,
  TransferExtendedParams,
  UInt64Option,
} from "../src/index.js";
import {
  compile,
  MISSING_SIGNATURE,
  payForNewAccounts,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import {
  compileCollection,
  createCollection,
  createMintParams,
} from "./helpers/collection.js";

const { accounts } = await startLocalChain();
const [creator, seller, buyer, stranger] = accounts;
const uri = "https://example.com";
const context = NFTTransactionContext.empty();
const mina = (amount: number) => UInt64.from(amount * 1_000_000_000);

/** Sends one call. */
const call = (body: () => Promise<unknown>, sender = creator) =>
  send(sender, [], async () => {
    await body();
  });

/** Deploys a contract with a new address. */
async function deploy<T extends SmartContract>(
  Contract: new (address: PublicKey) => T,
  body: (contract: T) => Promise<void>
): Promise<T> {
  const key = PrivateKey.random();
  const contract = new Contract(key.toPublicKey());
  await send(creator, [key], async () => {
    payForNewAccounts(creator);
    await body(contract);
  });
  return contract;
}

const ownerOf = (nft: PublicKey, tokenId: Field) =>
  NFTData.unpack(new NFT(nft, tokenId).packedData.get()).owner.toBase58();

const transfer = new TransferExtendedParams({
  from: creator,
  to: seller,
  collection: creator,
  nft: creator,
  fee: UInt64Option.none(),
  price: UInt64Option.none(),
  transferByOwner: Bool(true),
  approved: PublicKey.empty(),
  context,
});
const nftState = NFTState.fromNFTState({
  nftState: new NFTStateStruct({
    name: Field(1),
    metadata: Field(1),
    storage: Storage.empty(),
    packedData: NFTData.new({ owner: creator }).pack(),
    metadataVerificationKeyHash: Field(0),
  }),
  creator,
  address: creator,
  tokenId: Field(1),
});

/** Approves every upgrade. */
class UpgradeAuthority extends SmartContract {
  @method.returns(UpgradeAuthorityAnswer)
  async verifyUpgradeData(_data: VerificationKeyUpgradeData) {
    return new UpgradeAuthorityAnswer({
      nextUpgradeAuthority: PublicKeyOption.none(),
      isVerified: Bool(true),
    });
  }
}

let mintParams: MintParams;
/** The standard admin contract, but anyone may mint. */
class OpenAdmin extends NFTAdmin {
  // o1js shares the list with the parent class, and the decorator would change it
  static override _methods = NFTAdmin._methods!.filter(
    ({ methodName }) => methodName !== "canMint"
  );
  @method.returns(MintParamsOption)
  override async canMint(_request: MintRequest): Promise<MintParamsOption> {
    return Provable.witness(MintParamsOption, () =>
      MintParamsOption.fromValue(mintParams)
    ) as MintParamsOption;
  }
}

describe("Contracts that the other suites do not call", () => {
  it("should call the standard admin contract", async () => {
    await compileCollection(NFTAdmin);
    const admin = await deploy(NFTAdmin, (admin) =>
      admin.deploy({ admin: creator, uri })
    );
    const request = { address: stranger, owner: stranger, context };
    await call(() => admin.canMint(new MintRequest(request)));
    await call(() => admin.pause());
    await call(() => admin.resume());
  });

  it("should call the advanced admin contract", async () => {
    const AdvancedAdmin = NFTAdvancedAdminContract({
      upgradeContract: UpgradeAuthority as any,
    });
    await compileCollection(AdvancedAdmin, UpgradeAuthority);
    const { whitelist } = await Whitelist.create({
      list: [creator, seller].map((address) => ({ address })),
    });
    const authority = await deploy(UpgradeAuthority, (contract) =>
      contract.deploy()
    );
    const admin = await deploy(AdvancedAdmin, (admin) =>
      admin.deploy({
        admin: creator,
        uri,
        upgradeAuthority: authority.address,
        whitelist,
        adminData: AdminData.new(),
      })
    );
    const vk = await VerificationKey.dummy();
    const request = { address: stranger, owner: seller, context };
    await call(() => admin.canMint(new MintRequest(request)));
    await call(() => admin.canTransfer(transfer));
    await call(() => admin.canUpdate(nftState, nftState));
    const canChangeKey = () =>
      admin.canChangeVerificationKey(vk, admin.address, Field(1));
    await call(canChangeKey);
    // the upgrade authority allows it, but only the admin may start it
    await rejects(call(canChangeKey, stranger), MISSING_SIGNATURE);
    await call(() => admin.updateWhitelist(whitelist));
    await call(() => admin.pause());
    await call(() => admin.resume());
    await call(() => admin.upgradeVerificationKey(vk));
  });

  it("should call the standard owner and update contracts", async () => {
    await compileCollection(NFTStandardOwner, NFTStandardUpdate);
    const owner = await deploy(NFTStandardOwner, (contract) =>
      contract.deploy({ admin: creator, uri })
    );
    const update = await deploy(NFTStandardUpdate, (contract) =>
      contract.deploy({ admin: creator, uri })
    );
    await call(() => owner.canTransfer(transfer));
    await call(() => update.canUpdate(creator, creator, nftState, nftState));
  });

  it("should mint if the admin contract allows it, and transfer by proof", async () => {
    const { Collection } = NonFungibleTokenContractsFactory({
      adminContract: OpenAdmin,
      approvalFactory: () => NFTStandardApproval,
    });
    await compileCollection(Collection, OpenAdmin, NFTStandardApproval);
    const { collection, tokenId } = await createCollection({
      Collection,
      creator,
      deployAdmin: (address) =>
        new OpenAdmin(address).deploy({ admin: creator, uri }),
    });
    const owner = await deploy(NFTStandardApproval, (contract) =>
      contract.deploy({ admin: creator, uri })
    );
    const key = PrivateKey.random();
    const nft = key.toPublicKey();
    const data = { owner: owner.address };
    mintParams = createMintParams({ address: nft, tokenId, data });
    await send(stranger, [key], async () => {
      payForNewAccounts(stranger);
      const request = { address: nft, owner: owner.address, context };
      await collection.mint(new MintRequest(request));
    });
    await call(() =>
      collection.transferByProof(
        new TransferByProofParams({
          address: nft,
          from: owner.address,
          to: stranger,
          price: UInt64Option.none(),
          context,
        })
      )
    );
    assert.strictEqual(ownerOf(nft, tokenId), stranger.toBase58());
  });

  it("should remove the approved address when the winner of the game gets the NFT", async () => {
    await compile(NFTGameProgram);
    const contract = stranger;
    const metadata = (traits: Record<string, Field> = {}) => {
      const metadata = new Metadata({ name: "Test NFT", image: "image" });
      const all = {
        contractX: contract.x,
        contractIsOdd: contract.isOdd.toField(),
        ...traits,
      };
      for (const [key, value] of Object.entries(all))
        metadata.addTrait({ key, type: "field", value });
      return metadata;
    };

    /** Returns the approved address after the game. */
    const play = async (score: number, newOwner: PublicKey) => {
      const color = Field(3);
      const { map } = metadata();
      const played = metadata({ color, score: Field(score) });
      const hash = await pinJSON({ data: played.toJSON(true), name: "game" });
      const state = new NFTState({
        ...nftState,
        metadata: map.root,
        owner: seller,
        approved: buyer,
        oracleAddress: contract,
        context: new NFTTransactionContext({
          custom: [Field(score), color, Field(0)],
        }),
      });
      const { proof } = await NFTGameProgram.updateMetadataAndOwner(
        state,
        map,
        contract,
        Field(score),
        color,
        Storage.fromString(hash!),
        newOwner
      );
      return proof.publicOutput.approved.toBase58();
    };
    assert.strictEqual(await play(6, seller), buyer.toBase58());
    assert.strictEqual(await play(7, creator), PublicKey.empty().toBase58());
  });

  it("should sell to a bid with the approval of the admin contract", async () => {
    const NFTBid = BidFactory({ collectionContract: () => Collection });
    await compileCollection(Collection, NFTAdmin, NFTBid);
    const { collection, tokenId, mint } = await createCollection({
      Collection,
      creator,
      data: { requireTransferApproval: true },
    });
    const nft = await mint({ owner: seller });
    const address = new NFTAddress({ collection: collection.address, nft });
    const { list } = await OffChainList.create({
      list: [
        {
          key: Poseidon.hashPacked(NFTAddress, address),
          value: new Bid({ price: mina(20), points: UInt64.from(60) }).pack(),
        },
      ],
      name: "bids",
    });
    const key = PrivateKey.random();
    const bid = new NFTBid(key.toPublicKey());
    const deployment = new NFTBid(bid.address);
    // initialize() itself pays for the new account
    await send(buyer, [key], async () => {
      await deployment.deploy();
      await bid.initialize(
        mina(30),
        UInt64.from(100),
        Field(0),
        list.root,
        list.storage
      );
    });
    await call(() => bid.approvedSell(address, mina(19)), seller);
    assert.strictEqual(ownerOf(nft, tokenId), buyer.toBase58());
  });
});
