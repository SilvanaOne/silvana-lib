# @silvana-one/orderbook

Client of the Silvana orderbook. It uses gRPC with [Connect](https://connectrpc.com), in Node and in the browser.

## Install

For Node 26 or newer:

```sh
npm install @silvana-one/orderbook @connectrpc/connect-node
```

For the browser:

```sh
npm install @silvana-one/orderbook @connectrpc/connect-web
```

## Usage

```ts
import { createGrpcTransport } from "@connectrpc/connect-node";
import { OrderbookClient, OrderType, TimeInForce } from "@silvana-one/orderbook";

const client = new OrderbookClient({
  transport: createGrpcTransport({ baseUrl: "https://orderbook.example.com" }),
  token: process.env.ORDERBOOK_JWT!,
});

const { markets } = await client.getMarkets();
console.log(markets.map((market) => market.marketId));

const { order } = await client.submitOrder({
  marketId: "BTC-USD",
  orderType: OrderType.BID,
  price: "50000.00",
  quantity: "0.1",
  timeInForce: TimeInForce.GTC,
});
if (order) await client.cancelOrder({ orderId: order.orderId });

for await (const update of client.subscribeOrderbook({ marketId: "BTC-USD" })) {
  console.log(update);
}
```

In the browser, only the transport is different:

```ts
import { createGrpcWebTransport } from "@connectrpc/connect-web";
import { PricingClient } from "@silvana-one/orderbook";

const pricing = new PricingClient({
  transport: createGrpcWebTransport({ baseUrl: "https://pricing.example.com" }),
});
const price = await pricing.getPrice({ marketId: "BTC-USD" });
console.log(price.last);
```

## Clients

| Client | What it does | Authentication |
| --- | --- | --- |
| `OrderbookClient` | Orders, markets, depth, quotes, settlement proposals | JWT |
| `RfqV2Client` | Quotes that settle in one transaction (AtomicDVP) | JWT |
| `SettlementClient` | Settlement of trades (DVP), and the stream for liquidity providers | JWT |
| `LedgerClient` | Balances, contracts, transactions on the Canton ledger, registration of agents | JWT. The registration needs no JWT. |
| `PricingClient` | Prices and candles from exchanges | none |
| `NewsClient` | News | none |

Methods with names that start with `subscribe` or `stream`, and `getActiveContracts()`, `getUpdates()` and `settlementStream()` return a stream: read it with `for await`.

If a request fails, the methods throw an error of the client, for example `OrderbookError` or `LedgerError`, with a `code`. Some methods answer with `success: false` and a `message`, so check this too.

The package also exports the messages and the service definitions of the other gRPC services: `AgentAccountService`, `AgentControlService`, `UsdcxBridgeService`, `UsdcxRelayService`, `ScanProxyService`. Use them with `createClient()` of `@connectrpc/connect`.

## Quotes

```ts
import type { OrderbookClient } from "@silvana-one/orderbook";

export async function buy(client: OrderbookClient, quantity: string) {
  const { rfqId, quotes } = await client.requestQuotes({
    marketId: "BTC-USD",
    direction: "buy", // or "sell"
    quantity,
  });
  if (quotes.length === 0) throw new Error("No quotes");
  return await client.acceptQuote({ rfqId, quoteId: quotes[0].quoteId });
}
```

## Transactions on the ledger

A transaction has two steps, so that the private key stays with you. For `create()`, install `@bufbuild/protobuf` too.

```ts
import { create } from "@bufbuild/protobuf";
import {
  ExecuteTransactionRequestSchema,
  PrepareTransactionRequestSchema,
  TransactionOperation,
  type LedgerClient,
  type PrepareTransactionResponse,
} from "@silvana-one/orderbook";

/** Checks the transaction, calculates its hash and signs the hash. Returns base64. */
declare function checkAndSign(tx: PrepareTransactionResponse): Promise<string>;

export async function transfer(
  client: LedgerClient,
  receiverParty: string,
  amount: string
) {
  const prepared = await client.prepareTransaction(
    create(PrepareTransactionRequestSchema, {
      operation: TransactionOperation.TRANSFER_CC,
      params: {
        case: "transferCc",
        value: { receiverParty, amount, commandId: crypto.randomUUID() },
      },
    })
  );
  return await client.executeTransaction(
    create(ExecuteTransactionRequestSchema, {
      transactionId: prepared.transactionId,
      signature: await checkAndSign(prepared),
      feesJson: prepared.feesJson,
    })
  );
}
```

Do not trust `preparedTransactionHash`: check that `preparedTransaction` is what you asked for, and calculate its hash yourself. Both requests also have the field `requestSignature`, a signature of the request with the key of the agent. The files in `src/proto` describe all fields.

## License

Apache-2.0
