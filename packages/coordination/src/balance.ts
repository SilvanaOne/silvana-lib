import { MIST_PER_SUI } from "@mysten/sui/utils";
import { errorText } from "./error-text.js";
import { toKeyPair } from "./secret-key.js";
import { getSuiClient } from "./sui-client.js";

/**
 * Converts a balance to SUI.
 * @param balance the `balance` that `core.getBalance()` of the SDK returns, or the object that the former
 * JSON-RPC client returned
 */
export function suiBalance(
  balance: { balance: string } | { totalBalance: string }
): number {
  const mist = "balance" in balance ? balance.balance : balance.totalBalance;
  return Number.parseInt(mist) / Number(MIST_PER_SUI);
}

export async function getSuiBalance(address: string): Promise<number> {
  try {
    const { balance } = await getSuiClient().core.getBalance({
      owner: address,
    });
    return suiBalance(balance);
  } catch (error: any) {
    console.error("getSuiBalance error:", errorText(error));
    return 0;
  }
}

export async function getSuiAddress(params: {
  secretKey: string;
}): Promise<string> {
  return toKeyPair(params.secretKey).getPublicKey().toSuiAddress();
}
