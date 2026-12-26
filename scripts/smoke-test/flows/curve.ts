// A token with a bonding curve.
import assert from "node:assert";
import { buildTokenLaunchTransaction } from "@silvana-one/abi";
import {
  ACCOUNT_FEE,
  CleanupStep,
  FlowDefinition,
  MINA,
  PAYER,
  Step,
  units,
} from "../flow.js";
import { assertTokens, tokenTransaction, URI } from "./token.js";

const AMOUNT = 100_000; // tokens
const START_PRICE = 10_000; // nanomina for one token
const PAYMENT = MINA; // for all the tokens
/** The payer is the fee master too, so the fees come back in the same transaction. */
const LAUNCH_FEE = 5n * MINA;
const TRADE_FEE = MINA / 10n; // the minimum

const redeem = {
  name: "redeem",
  sender: PAYER,
  build: (flow, tx) =>
    tokenTransaction(flow, tx, {
      txType: "token:redeem",
      amount: Number(flow.balance(PAYER, "token")),
      price: START_PRICE * 0.9,
      // Nobody else has these tokens, so the price cannot change. The whole payment comes back.
      slippage: 0,
    }),
  check: (flow) => {
    assertTokens(flow, PAYER, 0);
    assert.strictEqual(flow.balance("admin"), 0n, "MINA of the curve");
  },
} satisfies Partial<Step>;

const returnPayment: CleanupStep = {
  ...redeem,
  needed: (flow) => flow.balance(PAYER, "token") > 0n,
};

export const curveFlow: FlowDefinition = {
  name: "curve",
  title: "Token with a bonding curve: launch, mint, redeem",
  participants: [],
  addresses: ["token", "admin"],
  contracts: {
    token: { contract: "BondingCurveFungibleToken", address: "token" },
    admin: { contract: "FungibleTokenBondingCurveAdmin", address: "admin" },
  },
  tokenAccounts: [
    { owner: "token", token: "token" }, // the total supply
    { owner: "admin", token: "admin" }, // the supply that sets the price
    { owner: PAYER, token: "token" },
  ],
  steps: [
    {
      name: "launch",
      sender: PAYER,
      pays: 4n * ACCOUNT_FEE + LAUNCH_FEE,
      receives: { [PAYER]: LAUNCH_FEE },
      signers: ["token", "admin"],
      deploys: ["token", "admin"],
      async build(flow, { sender, nonce, fee }) {
        const { tx } = await buildTokenLaunchTransaction({
          chain: flow.chain.id,
          args: {
            adminContract: "bondingCurve",
            symbol: "SMOKE",
            uri: URI,
            sender: sender.toBase58(),
            nonce,
            fee,
            tokenAddress: flow.base58("token"),
            adminContractAddress: flow.base58("admin"),
          },
        });
        return tx;
      },
      check: (flow) => assertTokens(flow, "token", 0),
    },
    {
      name: "mint",
      sender: PAYER,
      pays: ACCOUNT_FEE + PAYMENT + TRADE_FEE,
      receives: { [PAYER]: TRADE_FEE },
      build: (flow, tx) =>
        tokenTransaction(flow, tx, {
          txType: "token:mint",
          to: flow.base58(PAYER),
          amount: units(AMOUNT),
          price: START_PRICE,
        }),
      check: (flow) => {
        assertTokens(flow, PAYER, AMOUNT);
        assertTokens(flow, "token", AMOUNT);
        assert.strictEqual(flow.balance("admin"), PAYMENT, "MINA of the curve");
      },
    },
    { ...redeem, pays: 0n, receives: { [PAYER]: PAYMENT } },
  ],
  cleanup: [returnPayment],
};
