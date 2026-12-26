import { createHash } from "node:crypto";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** CIDv1 (raw, sha-256), the id that IPFS itself gives to these bytes. */
function cidOf(content: Buffer): string {
  const bytes = Buffer.concat([
    Buffer.from([0x01, 0x55, 0x12, 0x20]),
    createHash("sha256").update(content).digest(),
  ]);
  let bits = 0;
  let value = 0;
  let cid = "b";
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      cid += BASE32[(value >> bits) & 31];
    }
  }
  if (bits > 0) cid += BASE32[(value << (5 - bits)) & 31];
  return cid;
}

let installed = false;

/**
 * Replaces Pinata with a store in memory, so that the tests need neither a key nor the network.
 * It answers the upload API and the gateway. All other requests go through unchanged.
 */
export function useLocalIpfs(): void {
  if (installed) return;
  installed = true;
  const files = new Map<string, Buffer>();
  const add = (content: string | Buffer): string => {
    const bytes = Buffer.from(content);
    const cid = cidOf(bytes);
    files.set(cid, bytes);
    return cid;
  };
  // pinJSON() insists on a key. This one is never sent anywhere.
  process.env.PINATA_JWT = "local-ipfs";
  delete process.env.PINATA_IPFS_GATEWAY;
  delete process.env.PINATA_GATEWAY_TOKEN;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.hostname.endsWith("pinata.cloud"))
      return originalFetch(input, init);

    if (url.pathname === "/v3/files") {
      const form = init?.body as FormData;
      // Pinata expects an object with strings
      const keyvalues = JSON.parse(String(form.get("keyvalues")));
      if (
        Array.isArray(keyvalues) ||
        !Object.values(keyvalues).every((value) => typeof value === "string")
      )
        return new Response("wrong keyvalues", { status: 400 });
      const file = form.get("file") as File;
      const cid = add(Buffer.from(await file.arrayBuffer()));
      return Response.json({ data: { cid } });
    }
    if (url.pathname.startsWith("/ipfs/")) {
      const file = files.get(url.pathname.slice("/ipfs/".length));
      return file
        ? new Response(new Uint8Array(file))
        : new Response("not found", { status: 404 });
    }
    throw new Error(`Local IPFS: no answer for ${url.hostname}${url.pathname}`);
  };
}
