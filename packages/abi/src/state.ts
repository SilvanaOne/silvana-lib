import { Field } from "o1js";
import { assertUnusedStateZero } from "@silvana-one/storage";

/**
 * The number of the state fields that each contract uses, by its name in the verification key tables.
 * Update it together with the state of the contract.
 */
export const contractStateSize: Record<string, number> = {
  BulletinBoard: 3,
  NFT: 8,
  Collection: 8,
  AdvancedCollection: 8,
  NFTAdmin: 7,
  NFTAdvancedAdmin: 8,
  NonFungibleTokenOfferContract: 8,
  NonFungibleTokenAdvancedOfferContract: 8,
  VerificationKeyUpgradeAuthority: 8,
  FungibleToken: 4,
  AdvancedFungibleToken: 4,
  BondingCurveFungibleToken: 4,
  FungibleTokenAdmin: 2,
  FungibleTokenAdvancedAdmin: 8,
  FungibleTokenBondingCurveAdmin: 8,
  FungibleTokenBidContract: 8,
  FungibleTokenOfferContract: 8,
};

/**
 * Throws an error if any of the state fields that the contract does not use is not zero.
 * @param name The name of the contract in the verification key tables.
 * @param appState The state of the account.
 */
export function assertContractState(
  name: string,
  appState: Field[] | undefined
): void {
  const size = contractStateSize[name];
  if (size === undefined) throw new Error(`Unknown contract: ${name}`);
  if (appState === undefined) throw new Error(`The state of ${name} not found`);
  assertUnusedStateZero(appState, size, name);
}
