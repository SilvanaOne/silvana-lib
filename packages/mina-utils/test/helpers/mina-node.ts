import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { TokenId } from "o1js";

/** A Mina node with one GraphQL endpoint. It knows its network and the nonces of the accounts. */
export async function startMinaNode(options: {
  networkID: string;
  nonces?: Record<string, { nonce: number; inferredNonce: number | null }>;
}) {
  const { networkID, nonces = {} } = options;
  const queries: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { query, variables } = JSON.parse(body);
    queries.push(query);
    const publicKey =
      variables?.publicKey ?? /publicKey: "(\w+)"/.exec(query)?.[1];
    const nonce = nonces[publicKey];
    const account = nonce && {
      publicKey,
      token: TokenId.toBase58(TokenId.default),
      nonce: String(nonce.nonce),
      inferredNonce: nonce.inferredNonce && String(nonce.inferredNonce),
      balance: { total: "1000000000" },
      timing: {},
      permissions: null,
      zkappState: null,
      verificationKey: null,
      actionState: null,
      zkappUri: null,
      provedState: null,
    };
    response.setHeader("Content-Type", "application/json");
    const data = { networkID, syncStatus: "SYNCED", account };
    response.end(JSON.stringify({ data }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/graphql`,
    queries,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
