// What every account of a contract must look like after the smoke test.
import assert from "node:assert";
import { Field, Mina, PublicKey, TransactionVersion } from "o1js";
import { contractStateSize } from "@silvana-one/abi";
import {
  assertPermissions,
  assertUnusedState,
} from "../../test/local-chain.js";
import type { Keys } from "./keys.js";

type ExpectedPermissions = Parameters<typeof assertPermissions>[1];

interface ContractRules {
  /** How many of the 32 state fields the contract uses. */
  fields: number;
  /** The permissions that differ from `Permissions.default()`. */
  permissions: ExpectedPermissions;
  /** True only if one method sets all the 32 fields. */
  provedState: boolean;
}

/** Nobody can change the key of these contracts. */
const FINAL: ExpectedPermissions = {
  access: "proof",
  setVerificationKey: "impossible",
  setPermissions: "impossible",
};
/** The key of these contracts can be changed with a proof, the upgrade authority decides. */
const UPGRADABLE: ExpectedPermissions = {
  access: "proof",
  setVerificationKey: "proof",
  setPermissions: "impossible",
};

const rules = (
  name: string,
  permissions: ExpectedPermissions,
  provedState = false,
  fields = contractStateSize[name]
): ContractRules => ({ fields, permissions, provedState });

const collection = rules("Collection", {
  ...UPGRADABLE,
  send: "proof",
  setZkappUri: "proof",
  setTokenSymbol: "proof",
});

/** By the names of the contracts, see contracts.ts. */
export const contractRules: Record<string, ContractRules> = {
  Collection: collection,
  AuctionCollection: collection,
  NFTAdmin: rules("NFTAdmin", {
    ...UPGRADABLE,
    setZkappUri: "proof",
    setTokenSymbol: "proof",
  }),
  NFT: rules("NFT", {
    ...UPGRADABLE,
    send: "impossible",
    setZkappUri: "impossible",
    setTokenSymbol: "impossible",
  }),
  NonFungibleTokenOfferContract: rules("NonFungibleTokenOfferContract", FINAL),
  NFTBid: rules("NFTBid", FINAL, true, 8),
  Auction: rules("Auction", FINAL, false, 11),
  FungibleToken: rules("FungibleToken", UPGRADABLE),
  AdvancedFungibleToken: rules("AdvancedFungibleToken", UPGRADABLE),
  BondingCurveFungibleToken: rules("BondingCurveFungibleToken", UPGRADABLE),
  FungibleTokenAdmin: rules("FungibleTokenAdmin", {
    setVerificationKey: "impossible",
    setPermissions: "impossible",
  }),
  FungibleTokenAdvancedAdmin: rules("FungibleTokenAdvancedAdmin", UPGRADABLE),
  FungibleTokenBondingCurveAdmin: rules(
    "FungibleTokenBondingCurveAdmin",
    FINAL,
    true
  ),
  // The offer is an account of the token, and the token does not accept `access: proof` there
  FungibleTokenOfferContract: rules(
    "FungibleTokenOfferContract",
    { setVerificationKey: "impossible", setPermissions: "impossible" },
    true
  ),
  FungibleTokenBidContract: rules("FungibleTokenBidContract", FINAL, true),
};

/** Throws if something in the account is not as expected. */
export function checkContract(
  name: string,
  keys: Keys,
  address: PublicKey,
  tokenId?: Field
): void {
  const { fields, permissions, provedState } = contractRules[name];
  const account = Mina.getAccount(address, tokenId);
  const { zkapp } = account;
  try {
    assert(zkapp, "no contract");
    assert.strictEqual(
      zkapp.verificationKey?.hash.toJSON(),
      keys[name].hash,
      `verification key: the hash is ${zkapp.verificationKey?.hash.toJSON()} instead of ${keys[name].hash}`
    );
    assert(
      zkapp.verificationKey.data === keys[name].data,
      "verification key: right hash, wrong data"
    );
    assert.strictEqual(zkapp.appState.length, 32, "number of state fields");
    assertUnusedState(address, fields, tokenId);
    assert.strictEqual(
      zkapp.provedState.toBoolean(),
      provedState,
      "provedState"
    );
    assertPermissions(address, permissions, tokenId);
    // with an older version the permission to change the key falls back to a signature
    assert.deepStrictEqual(
      account.permissions.setVerificationKey.txnVersion,
      TransactionVersion.current(),
      "txnVersion"
    );
  } catch (error: any) {
    throw new Error(
      `${name} ${address.toBase58()}: ${error?.message ?? error}`
    );
  }
}
