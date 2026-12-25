import { CanonicalBlockchain } from "@silvana-one/api";
import { useLocalIpfs } from "./ipfs.js";

const CHAINS = ["mina:local", "mina:lightnet", "mina:devnet"];

export function processArguments(): {
  chain: CanonicalBlockchain;
  /** PROOFS=false runs the contract logic on mina:local without creating proofs. */
  proofsEnabled: boolean;
  useAdvancedAdmin: boolean;
  useLocalCloudWorker: boolean;
  withdraw: boolean;
  noLog: boolean;
  approveTransfer: boolean;
  shares: boolean;
  readOnly: boolean;
  deploy: boolean;
  mint: boolean;
  transfer: boolean;
  sell: boolean;
  buy: boolean;
} {
  const chainName = process.env.CHAIN ?? "mina:local";
  const useAdvancedAdmin = process.env.ADVANCED ?? "false";
  const withdraw = process.env.WITHDRAW ?? "false";
  const noLog = process.env.NO_LOG ?? "false";
  const approveTransfer = process.env.APPROVE_TRANSFER ?? "false";
  const shares = process.env.SHARES ?? "false";
  const readOnly = process.env.READ_ONLY ?? "false";
  const useLocalCloudWorker = process.env.CLOUD === "local";
  const deploy = process.env.DEPLOY === "true";
  const mint = process.env.MINT === "true";
  const transfer = process.env.TRANSFER === "true";
  const sell = process.env.SELL === "true";
  const buy = process.env.BUY === "true";
  if (!CHAINS.includes(chainName))
    throw new Error(`CHAIN is "${chainName}", use ${CHAINS.join(", ")}`);
  const proofsEnabled = process.env.PROOFS !== "false";
  if (!proofsEnabled && chainName !== "mina:local")
    throw new Error("PROOFS=false works only on mina:local");
  if (chainName !== "mina:devnet") useLocalIpfs();

  return {
    chain: chainName as CanonicalBlockchain,
    proofsEnabled,
    useAdvancedAdmin: useAdvancedAdmin === "true",
    useLocalCloudWorker,
    withdraw: withdraw === "true",
    noLog: noLog === "true",
    approveTransfer: approveTransfer === "true",
    shares: shares === "true",
    readOnly: readOnly === "true",
    deploy,
    mint,
    transfer,
    sell,
    buy,
  };
}
