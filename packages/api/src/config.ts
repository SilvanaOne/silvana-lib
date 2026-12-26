import { client } from "./client/client.gen.js";

export function config({
  apiKey,
  chain,
  baseUrl,
  throwOnError,
}: {
  apiKey: string;
  chain?: "mina:mainnet" | "mina:devnet";
  /** Another server with the same API, for example a preview deployment. By default, the server of the chain. */
  baseUrl?: string;
  throwOnError?: boolean;
}) {
  client.setConfig({
    headers: {
      "x-api-key": apiKey,
    },
    baseUrl:
      baseUrl ??
      (chain === "mina:devnet"
        ? "https://devnet.minatokens.com/api/v1/"
        : "https://minatokens.com/api/v1/"),
    throwOnError: throwOnError ?? true,
  });
}
