import { PinataSDK } from "pinata";
import { readEnv } from "./env.js";
import { errorText } from "./error-text.js";

const DEFAULT_GATEWAY = "https://gateway.pinata.cloud";

// Read on every call, so that no key is touched when a browser only loads the package.
function getPinataConfig() {
  return {
    pinataJwt: readEnv(() => process.env.PINATA_JWT),
    pinataGateway: readEnv(() => process.env.PINATA_GATEWAY_URL),
    pinataGatewayKey: readEnv(() => process.env.PINATA_GATEWAY_API_KEY),
  };
}

function requirePinataConfig() {
  const { pinataJwt, pinataGateway, pinataGatewayKey } = getPinataConfig();
  if (!pinataJwt || !pinataGateway || !pinataGatewayKey) {
    throw new Error(
      "PINATA_JWT, PINATA_GATEWAY_URL, or PINATA_GATEWAY_API_KEY is not set"
    );
  }
  return {
    pinataJwt,
    pinataGateway: normalizeGateway(pinataGateway),
    pinataGatewayKey,
  };
}

/** Accepts a host or a URL, and a trailing slash or `/ipfs/`. */
function normalizeGateway(gateway: string): string {
  const url = /^https?:\/\//.test(gateway) ? gateway : `https://${gateway}`;
  return url.replace(/\/+$/, "").replace(/\/ipfs$/, "");
}

/**
 * The reason of an error for the log. When `fetch()` can't use a URL or a header, its error quotes it, and with it
 * the key in the URL or the JWT in the header. Both are left out here.
 */
function errorTextWithoutKeys(error: any): string {
  // the reason why a request failed is in `cause`
  return [error, error?.cause]
    .filter(Boolean)
    .map(errorText)
    .join(": ")
    .replace(/(pinataGatewayToken=|Bearer ).*/s, "$1***")
    .replace(/\/\/.*@/s, "//***@"); // a user name and a password
}

export async function saveToIPFS(params: {
  data: string;
  filename?: string;
  owner?: string;
  days?: number;
  description?: string;
}): Promise<string | undefined> {
  try {
    const pinata = new PinataSDK(requirePinataConfig());
    const { data, filename, owner, days, description } = params;
    if (data === undefined || data === null) throw new Error("data is not set");
    if (typeof data !== "string") throw new Error("data is not a string");
    if (data.length === 0) throw new Error("data is empty");

    const file = new File([data], filename ?? "da", {
      type: "text/plain",
    });
    const expiry = days ? Date.now() + days * 24 * 60 * 60 * 1000 : undefined;
    const keyvalues = {
      app: "dex:devnet",
      owner: owner ?? "",
      expires: expiry ? new Date(expiry).toISOString() : "never",
      expiry: expiry ? expiry.toString() : "0",
      description: description ?? "",
      type: "text/plain",
      mime_type: "text/plain",
    };

    const upload = await pinata.upload.public
      .file(file, {
        metadata: {
          name: filename ?? "da",
          keyvalues,
        },
      })
      .name(filename ?? "da");

    console.log("IPFS: ", upload.cid);
    return upload.cid;
  } catch (error: any) {
    console.error("Save to IPFS failed", errorTextWithoutKeys(error));
    return undefined;
  }
}

export async function readFromIPFS(params: {
  blobId: string;
}): Promise<string | undefined> {
  const { blobId } = params;
  if (!blobId) {
    throw new Error("blobId is not set");
  }
  try {
    requirePinataConfig();
    const url = await getIPFSUrl({ blobId });
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error("Failed to fetch from IPFS");
    }
    const data = await response.text();
    return data;
  } catch (error: any) {
    console.error("Read from IPFS failed", errorTextWithoutKeys(error));
    return undefined;
  }
}

export async function getIPFSUrl(params: { blobId: string }): Promise<string> {
  const { blobId } = params;
  if (!blobId) {
    throw new Error("blobId is not set");
  }
  const { pinataGateway, pinataGatewayKey } = getPinataConfig();

  const url =
    normalizeGateway(pinataGateway || DEFAULT_GATEWAY) +
    "/ipfs/" +
    blobId +
    (pinataGatewayKey ? "?pinataGatewayToken=" + pinataGatewayKey : "");
  return url;
}
