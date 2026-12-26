import { BlockBerryChain } from "./chain.js";
import {
  getZkAppTxsFromBlockBerry,
  getPaymentTxsFromBlockBerry,
} from "./blockberry.js";
import { fetchMinaAccount } from "../utils/fetch.js";
import { getCurrentNetwork } from "../utils/mina.js";
import { Mina, PublicKey } from "o1js";
import { CanonicalBlockchain } from "@silvana-one/api";

export async function getNonce(params: {
  account: string;
  chain: BlockBerryChain;
  blockBerryApiKey: string;
}): Promise<{
  success: boolean;
  nonce: number;
  message?: string;
}> {
  const { account, chain, blockBerryApiKey } = params;
  try {
    if (account === undefined || account === null || account === "") {
      return {
        success: false,
        nonce: -1,
        message: "Account is required",
      };
    }

    if (
      blockBerryApiKey === undefined ||
      blockBerryApiKey === null ||
      blockBerryApiKey === ""
    ) {
      return {
        success: false,
        nonce: -1,
        message: "blockBerryApiKey is required",
      };
    }
    const zkAppTxsPromise = getZkAppTxsFromBlockBerry({
      account,
      chain,
      blockBerryApiKey,
    });
    const paymentTxs = getPaymentTxsFromBlockBerry({
      account,
      chain,
      blockBerryApiKey,
    });

    const paymentNonce = (await paymentTxs)?.data[0]?.nonce ?? -1;
    let zkNonce = -1;
    let found = false;
    const zkAppTxs = await zkAppTxsPromise;
    const size = zkAppTxs?.data?.length ?? 0;
    let i = 0;
    while (!found && i < size) {
      if (zkAppTxs?.data[i]?.proverAddress === account) {
        zkNonce = zkAppTxs?.data[i]?.nonce;
        found = true;
      }
      i++;
    }
    const nonce = Math.max(zkNonce, paymentNonce);

    return {
      success: true,
      nonce,
    };
  } catch (error) {
    return {
      success: false,
      nonce: -1,
      message: String(error),
    };
  }
}

/**
 * Returns the nonce for the next transaction of the account.
 *
 * It takes the nonce that the node infers from the transactions waiting in its pool. With an API key of
 * BlockBerry it also takes into account the transactions that only BlockBerry knows, on devnet and mainnet.
 */
export async function getAccountNonce(params: {
  account: string;
  chain?: CanonicalBlockchain;
  blockBerryApiKey?: string;
  verbose?: boolean;
}): Promise<number> {
  const {
    account,
    chain = getCurrentNetwork().network.chainId,
    blockBerryApiKey,
    verbose = true,
  } = params;
  const publicKey = PublicKey.fromBase58(account);
  const blockberryNoncePromise =
    blockBerryApiKey !== undefined &&
    (chain === "mina:devnet" || chain === "mina:mainnet")
      ? getNonce({
          account,
          blockBerryApiKey,
          chain: chain === "mina:devnet" ? "devnet" : "mainnet",
        })
      : undefined;
  const inferredNoncePromise = getInferredNonce(account);
  await fetchMinaAccount({ publicKey });
  const senderNonce = Number(Mina.getAccount(publicKey).nonce.toBigint());
  const inferredNonce = (await inferredNoncePromise) ?? senderNonce;
  const blockberryNonce = (await blockberryNoncePromise)?.nonce ?? -1;
  const nonce = Math.max(senderNonce, inferredNonce, blockberryNonce + 1);
  if (verbose && nonce > senderNonce)
    console.log(`Nonce changed from ${senderNonce} to ${nonce} for ${account}`);
  return nonce;
}

/** Asks the Mina node for the nonce that includes the pending transactions, undefined if it is not available. */
async function getInferredNonce(account: string): Promise<number | undefined> {
  try {
    const [url] = getCurrentNetwork().network.mina;
    if (url === undefined) return undefined; // the local blockchain has no node
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query:
          "query ($publicKey: PublicKey!) { account(publicKey: $publicKey) { inferredNonce } }",
        variables: { publicKey: account },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const nonce = (await response.json())?.data?.account?.inferredNonce;
    return nonce === undefined || nonce === null ? undefined : Number(nonce);
  } catch (error: any) {
    console.error("Cannot get the inferred nonce:", error?.message);
    return undefined;
  }
}
