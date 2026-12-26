// Checks the files with the verification keys without compiling the contracts.
// `npm run compile:check` in the root folder also compiles them.
import { describe, it } from "node:test";
import assert from "node:assert";
import { nftVerificationKeys } from "../../nft/src/vk.js";
import { contracts, isPublished } from "../../../scripts/keys/contracts.js";
import { installedO1jsVersion } from "../../../scripts/keys/files.js";
import { findBrokenRules } from "../../../scripts/keys/rules.js";
import { preMesaContracts, tokenVerificationKeys } from "../src/vk/index.js";

const o1js = installedO1jsVersion();

for (const [network, otherNetwork] of [
  ["devnet", "mainnet"],
  ["mainnet", "devnet"],
] as const) {
  const table = tokenVerificationKeys[network];
  const nftTable = nftVerificationKeys[network];

  describe(`Verification keys for ${network}`, () => {
    it("should be made with the installed version of o1js", () => {
      assert.strictEqual(table.o1js, o1js, "packages/abi/src/vk");
      assert.strictEqual(nftTable.o1js, o1js, "packages/nft/src/vk.ts");
    });

    it("should have the same NFT key in both packages", () => {
      assert.deepStrictEqual(nftTable.vk, { NFT: table.vk.NFT });
    });

    it("should contain every contract", () => {
      assert.deepStrictEqual(
        Object.entries(table.vk).map(([name, { type }]) => [name, type]),
        contracts.filter(isPublished).map(({ name, type }) => [name, type])
      );
    });

    it("should follow the rules", () => {
      const problems = findBrokenRules({
        network,
        o1js: table.o1js,
        keys: table.vk,
        otherKeys: tokenVerificationKeys[otherNetwork].vk,
        preMesaContracts,
      });
      assert.deepStrictEqual(problems, []);
    });
  });
}

describe("Rules for the verification keys", () => {
  const key = (hash: string) => ({ hash, data: `data of ${hash}` });
  const [preMesaHash] = Object.keys(preMesaContracts);

  const cases: [string, Record<string, ReturnType<typeof key>>, RegExp[]][] = [
    ["accept different keys", { NFT: key("1"), NFTAdmin: key("2") }, []],
    [
      "find different keys of the same contract",
      { Collection: key("1"), AdvancedCollection: key("2") },
      [/^Collection and AdvancedCollection must have the same key/],
    ],
    [
      "find a token key that is not the official one",
      { OfficialFungibleToken: key("1"), FungibleToken: key("1") },
      [
        /^OfficialFungibleToken must have the official key 6674627\d+ on devnet/,
        /^FungibleToken must have the official key 6674627\d+ on devnet/,
      ],
    ],
    [
      "find a key of the other network",
      { NFT: key("3") },
      [/^NFT has the same key on devnet as Collection on the other network/],
    ],
    [
      "find a key from before the Mesa hard fork",
      { NFT: key(preMesaHash) },
      [/^NFT has the key of \w+ from before the Mesa hard fork/],
    ],
  ];
  for (const [title, keys, expected] of cases)
    it(`should ${title}`, () => {
      const problems = findBrokenRules({
        network: "devnet",
        o1js: "3.1.0",
        keys,
        otherKeys: { Collection: key("3") },
        preMesaContracts,
      });
      assert.strictEqual(problems.length, expected.length, problems.join("\n"));
      expected.forEach((text, i) => assert.match(problems[i], text));
    });

  it("should not accept a version of o1js without official keys", () => {
    const [problem] = findBrokenRules({
      network: "mainnet",
      o1js: "0.0.0",
      keys: {},
      otherKeys: {},
      preMesaContracts,
    });
    assert.match(problem, /official token keys for o1js 0\.0\.0 are not known/);
  });
});
