import { after, describe, it } from "node:test";
import assert from "node:assert";
import * as minaUtils from "../src/storage/pinata.js";
import * as storage from "../../storage/src/storage/pinata.js";

const CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
const originalFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = originalFetch;
});

// The function exists in two packages, because they do not depend on each other
for (const [name, { pinJSON }] of Object.entries({ minaUtils, storage })) {
  describe(`pinJSON() in ${name}`, () => {
    /** Answers instead of Pinata and returns the requests. */
    function usePinata(answer: () => Response) {
      const requests: { url: string; auth: string | null; form: FormData }[] =
        [];
      globalThis.fetch = async (input, init) => {
        requests.push({
          url: String(input),
          auth: new Headers(init?.headers).get("Authorization"),
          form: init?.body as FormData,
        });
        return answer();
      };
      return requests;
    }

    it("should upload a public file", async () => {
      const requests = usePinata(() => Response.json({ data: { cid: CID } }));
      const cid = await pinJSON({
        data: { a: 1 },
        name: "test.json",
        keyvalues: { project: "test" },
        auth: "test-jwt",
      });
      assert.strictEqual(cid, CID);
      assert.strictEqual(requests.length, 1);
      const [{ url, auth, form }] = requests;
      assert.strictEqual(url, "https://uploads.pinata.cloud/v3/files");
      assert.strictEqual(auth, "Bearer test-jwt");
      assert.strictEqual(form.get("network"), "public");
      assert.strictEqual(form.get("name"), "test.json");
      assert.strictEqual(form.get("keyvalues"), '{"project":"test"}');
      const file = form.get("file") as File;
      assert.strictEqual(file.type, "application/json");
      assert.strictEqual(await file.text(), '{"a":1}');
    });

    it("should return undefined, if Pinata refuses the file", async () => {
      usePinata(() => new Response("no", { status: 403 }));
      assert.strictEqual(
        await pinJSON({ data: {}, auth: "test-jwt" }),
        undefined
      );
    });
  });
}
