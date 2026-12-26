import { Bool, Field, Mina, PrivateKey, PublicKey, UInt64, UInt8 } from "o1js";
import { FungibleToken, FungibleTokenAdmin } from "../../src/index.js";
import {
  compile,
  payForNewAccounts,
  send,
} from "../../../../test/local-chain.js";

/** An amount of tokens or MINA, both have 9 decimals. */
export const units = (amount: number) =>
  UInt64.from(BigInt(Math.round(amount * 1_000_000_000)));

export const balanceOf = (address: PublicKey, tokenId?: Field) =>
  Mina.getBalance(address, tokenId).toBigInt();

export const isDeployed = (address: PublicKey, tokenId?: Field) =>
  Mina.hasAccount(address, tokenId);

/** A token with the standard admin contract, and its holders. */
export async function launchToken(
  creator: Mina.TestPublicKey,
  holders: { address: PublicKey; amount: number }[]
) {
  await compile(FungibleTokenAdmin);
  await compile(FungibleToken);
  const key = PrivateKey.random();
  const adminKey = PrivateKey.random();
  const token = new FungibleToken(key.toPublicKey());
  const admin = new FungibleTokenAdmin(adminKey.toPublicKey());
  await send(creator, [key, adminKey], async () => {
    payForNewAccounts(creator, 3);
    await admin.deploy({ adminPublicKey: creator });
    await token.deploy({
      symbol: "TEST",
      src: "https://example.com/token",
      allowUpdates: false,
    });
    await token.initialize(admin.address, UInt8.from(9), Bool(false));
  });
  for (const { address, amount } of holders)
    await send(creator, [], async () => {
      payForNewAccounts(creator);
      await token.mint(address, units(amount));
    });
  return { token, key, admin, tokenId: token.deriveTokenId() };
}
