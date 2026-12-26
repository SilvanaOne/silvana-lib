import { node } from "./testnet.js"; // has to come first
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { executeTx, waitTx } from "../src/execute.js";
import { publishToMVR } from "../src/mvr.js";
import { toKeyPair } from "../src/secret-key.js";
import { getSuiClient } from "../src/sui-client.js";
import {
  type CoordinationTxResult,
  getCreatedObjects,
  toCoordinationTx,
  TX_INCLUDE,
} from "../src/tx-result.js";

// Registers a package with the Move Registry on testnet. By default this only builds and simulates the
// transaction, which needs no key. Every transaction that is sent creates one more PackageInfo object, so that
// has to be asked for:
//   MVR_SEND=true npm run mvr
const SEND = process.env.MVR_SEND === "true";

const UPGRADE_CAP =
  "0x5be8662ac9e1ada2e56a5ce76e433dffa2b9b2e636451892e14a4a91a63173ea";
const PACKAGE_NAME = "Silvana Agent Registry V4";
const MVR_NAME = "@silvana/agent";
const SAFE_ADDRESS =
  "0xb11e20ecdc1ddaccde1d84b865100cc8d549e780dc8394ca9c982218f93d108d";

describe("MVR", () => {
  /** Only the owner of the upgrade cap can register the package. */
  let sender: string;

  before(async () => {
    const { object } = await node.core.getObject({ objectId: UPGRADE_CAP });
    assert(object.owner.$kind === "AddressOwner");
    sender = object.owner.AddressOwner;
  });

  function buildTx() {
    const tx = publishToMVR({
      upgradeCap: UPGRADE_CAP,
      packageName: PACKAGE_NAME,
      mvrName: MVR_NAME,
      safeAddress: SAFE_ADDRESS,
    });
    tx.setSender(sender);
    return tx;
  }

  /** Checks that the transaction made one PackageInfo and gave it to the safe address. */
  function checkResult(result: CoordinationTxResult) {
    assert.deepEqual(result.effects.status, { status: "success" });
    const [info, ...others] = getCreatedObjects(result);
    assert.deepEqual(others, []);
    assert.match(info.objectType, /::package_info::PackageInfo$/);
    assert.deepEqual(info.owner, { AddressOwner: SAFE_ADDRESS });
    return info.objectId;
  }

  it("builds a transaction that would succeed", async () => {
    const client = getSuiClient();
    const transaction = await buildTx().build({ client });
    checkResult(
      toCoordinationTx(
        await client.core.simulateTransaction({
          transaction,
          include: TX_INCLUDE,
        })
      )
    );
  });

  const skip = !SEND && "not sent without MVR_SEND=true";
  it("sends the transaction", { skip }, async () => {
    assert(process.env.SUI_KEY, "SUI_KEY is not set");
    const keyPair = toKeyPair(process.env.SUI_KEY);
    assert.equal(keyPair.toSuiAddress(), sender, "SUI_KEY is another account");
    const result = await executeTx({ tx: buildTx(), keyPair });
    assert(result, "not sent");
    console.log("Transaction", result.digest);
    const objectId = checkResult(await waitTx(result.digest));

    const { object } = await node.core.getObject({
      objectId,
      include: { json: true },
    });
    const { display, metadata, upgrade_cap_id } = object.json as any;
    assert.equal(display.name, PACKAGE_NAME);
    assert.equal(upgrade_cap_id, UPGRADE_CAP);
    assert.deepEqual(metadata, { contents: [{ key: "default", value: MVR_NAME }] });
    console.log("PackageInfo", objectId);
  });
});
