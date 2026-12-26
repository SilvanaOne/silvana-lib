import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SuiClientTypes } from "@mysten/sui/client";
import {
  type CoordinationObjectChange,
  getCreatedObjects,
  isMoveAbort,
  toCoordinationTx,
  TX_INCLUDE,
} from "../src/tx-result.js";
import { clientResult, transactions } from "./fixtures.js";

type Tx = SuiClientTypes.Transaction<typeof TX_INCLUDE>;
type Change = SuiClientTypes.ChangedObject;

const full = (hex: string) => `0x${hex.padStart(64, "0")}`;
const SENDER = full("5e4de7");
const PACKAGE = full("ab12");
const LAMPORT = "700";

/** One changed object as the SDK returns it. By default an owned object that was changed. */
function change(objectId: string, values: Partial<Change> = {}): Change {
  return {
    objectId,
    inputState: "Exists",
    inputVersion: "600",
    inputDigest: `${objectId}-before`,
    inputOwner: { $kind: "AddressOwner", AddressOwner: SENDER },
    outputState: "ObjectWrite",
    outputVersion: LAMPORT,
    outputDigest: `${objectId}-after`,
    outputOwner: { $kind: "AddressOwner", AddressOwner: SENDER },
    idOperation: "None",
    ...values,
  };
}
const notBefore = {
  inputState: "DoesNotExist",
  inputVersion: null,
  inputDigest: null,
  inputOwner: null,
} as const;
const notAfter = {
  outputState: "DoesNotExist",
  outputVersion: null,
  outputDigest: null,
  outputOwner: null,
} as const;

function transaction(values: {
  changedObjects?: Change[];
  objectTypes?: Record<string, string>;
  events?: SuiClientTypes.Event[];
  balanceChanges?: SuiClientTypes.BalanceChange[];
  error?: SuiClientTypes.ExecutionError;
}): Tx {
  const { error } = values;
  const status: SuiClientTypes.ExecutionStatus = error
    ? { success: false, error }
    : { success: true, error: null };
  return {
    digest: "TxDigest",
    sender: SENDER,
    signatures: [],
    epoch: "1323",
    timestampMs: null,
    checkpoint: null,
    status,
    balanceChanges: values.balanceChanges ?? [],
    effects: {
      bcs: null,
      version: 2,
      status,
      gasUsed: {
        computationCost: "1",
        storageCost: "2",
        storageRebate: "3",
        nonRefundableStorageFee: "4",
      },
      transactionDigest: "TxDigest",
      gasObject: null,
      eventsDigest: null,
      dependencies: [],
      lamportVersion: LAMPORT,
      changedObjects: values.changedObjects ?? [],
      unchangedConsensusObjects: [],
      auxiliaryDataDigest: null,
    },
    events: values.events ?? [],
    objectTypes: values.objectTypes ?? {},
    transaction: undefined,
    bcs: undefined,
  };
}
const succeeded = (tx: Tx) =>
  toCoordinationTx({ $kind: "Transaction", Transaction: tx });
const failed = (tx: Tx) =>
  toCoordinationTx({ $kind: "FailedTransaction", FailedTransaction: tx });

const abort = (
  values: Partial<SuiClientTypes.MoveAbort> = {},
  command?: number
): SuiClientTypes.ExecutionError => ({
  $kind: "MoveAbort",
  message: "MoveAbort in 1st command, abort code: 0",
  command,
  MoveAbort: {
    abortCode: "0",
    location: {
      package: full("2"),
      module: "dynamic_field",
      functionName: "add",
      instruction: 0,
    },
    ...values,
  },
});

describe("toCoordinationTx", () => {
  it("converts a successful transaction", () => {
    const raw = transaction({
      events: [
        {
          packageId: PACKAGE,
          module: "main",
          sender: SENDER,
          eventType: `${PACKAGE}::main::ValueAddedEvent`,
          bcs: new Uint8Array([1, 2, 3]),
          json: { new_sum: "30", commitment: "AQID" },
        },
      ],
      balanceChanges: [
        {
          coinType: `${full("2")}::sui::SUI`,
          address: SENDER,
          amount: "-1009880",
        },
      ],
    });
    const result = succeeded(raw);

    assert.equal(result.raw, raw, "raw is the object the SDK returned");
    assert.deepEqual(result, {
      digest: "TxDigest",
      effects: { status: { status: "success" } },
      events: [
        {
          type: `${PACKAGE}::main::ValueAddedEvent`,
          parsedJson: { new_sum: "30", commitment: "AQID" },
          packageId: PACKAGE,
          transactionModule: "main",
          sender: SENDER,
          bcs: "AQID",
        },
      ],
      objectChanges: [],
      balanceChanges: [
        {
          owner: { AddressOwner: SENDER },
          coinType: "0x2::sui::SUI",
          amount: "-1009880",
        },
      ],
      raw,
    });
    assert(!("errors" in result), "errors is absent, consumers test for it");
  });

  it("converts a failed transaction", () => {
    const error = abort();
    const gas = change("gas");
    const raw = transaction({
      error,
      changedObjects: [gas],
      objectTypes: { gas: `${full("2")}::coin::Coin<${full("2")}::sui::SUI>` },
    });
    const result = failed(raw);

    assert.deepEqual(result.effects.status, {
      status: "failure",
      error: error.message,
    });
    assert.deepEqual(result.errors, [error.message]);
    assert.equal(result.digest, "TxDigest");
    assert.equal(result.raw, raw);
    // the gas is paid all the same
    assert.deepEqual(
      result.objectChanges.map(({ type }) => type),
      ["mutated"]
    );
  });

  it("reports a failure without a message as a failure", () => {
    const error = { $kind: "Unknown", message: "", Unknown: null } as const;
    const result = failed(transaction({ error }));
    assert.deepEqual(result.effects.status, { status: "failure", error: "" });
    assert.deepEqual(result.errors, [""]);
  });

  it("converts every kind of object change", () => {
    const type = `${PACKAGE}::main::App`;
    const ids = ["created", "mutated", "unwrapped", "deleted", "wrapped"];
    const { objectChanges } = succeeded(
      transaction({
        objectTypes: {
          ...Object.fromEntries(ids.map((id) => [id, type])),
          published: "package",
        },
        changedObjects: [
          change("published", {
            ...notBefore,
            outputState: "PackageWrite",
            outputVersion: "1",
            outputOwner: { $kind: "Immutable", Immutable: true },
            idOperation: "Created",
          }),
          change("created", { ...notBefore, idOperation: "Created" }),
          change("mutated"),
          change("unwrapped", notBefore),
          change("deleted", { ...notAfter, idOperation: "Deleted" }),
          change("wrapped", notAfter),
        ],
      })
    );

    const common = { sender: SENDER, objectType: type, version: LAMPORT };
    const owner = { AddressOwner: SENDER };
    assert.deepEqual(objectChanges, [
      {
        type: "published",
        packageId: "published",
        version: "1",
        digest: "published-after",
      },
      {
        type: "created",
        objectId: "created",
        digest: "created-after",
        owner,
        ...common,
      },
      {
        type: "mutated",
        objectId: "mutated",
        digest: "mutated-after",
        previousVersion: "600",
        owner,
        ...common,
      },
      {
        type: "mutated",
        objectId: "unwrapped",
        digest: "unwrapped-after",
        owner,
        ...common,
      },
      { type: "deleted", objectId: "deleted", ...common },
      { type: "wrapped", objectId: "wrapped", ...common },
    ]);
  });

  it("leaves out changes that JSON-RPC did not report", () => {
    // The chain reports no type for any of these. create_test_app makes the first kind: its AppInstanceCap
    // goes into the TestApp at once, and must not be taken for the AppInstance.
    const { objectChanges } = succeeded(
      transaction({
        changedObjects: [
          change("created and wrapped", {
            ...notBefore,
            ...notAfter,
            idOperation: "Created",
          }),
          change("unwrapped and deleted", {
            ...notBefore,
            ...notAfter,
            idOperation: "Deleted",
          }),
          change("address balance", {
            ...notBefore,
            ...notAfter,
            outputState: "AccumulatorWriteV1",
          }),
          change("unknown to this SDK", { ...notAfter, outputState: "Unknown" }),
        ],
      })
    );
    assert.deepEqual(objectChanges, []);
  });

  it("writes owners in the old form", () => {
    const owners: [SuiClientTypes.ObjectOwner | null, unknown][] = [
      [
        { $kind: "AddressOwner", AddressOwner: SENDER },
        { AddressOwner: SENDER },
      ],
      [{ $kind: "ObjectOwner", ObjectOwner: PACKAGE }, { ObjectOwner: PACKAGE }],
      [
        { $kind: "Shared", Shared: { initialSharedVersion: "5" } },
        { Shared: { initial_shared_version: "5" } },
      ],
      [
        {
          $kind: "ConsensusAddressOwner",
          ConsensusAddressOwner: { startVersion: "6", owner: SENDER },
        },
        { ConsensusAddressOwner: { start_version: "6", owner: SENDER } },
      ],
      [{ $kind: "Immutable", Immutable: true }, "Immutable"],
      [{ $kind: "Unknown" }, undefined],
      [null, undefined],
    ];
    for (const [outputOwner, expected] of owners) {
      const { objectChanges } = succeeded(
        transaction({ changedObjects: [change("object", { outputOwner })] })
      );
      const [written] = objectChanges;
      assert(written.type === "mutated");
      assert.deepEqual(written.owner, expected);
    }
  });

  it("writes type names in the old form", () => {
    const names: [string, string][] = [
      [
        `${full("2")}::coin::Coin<${full("2")}::sui::SUI>`,
        "0x2::coin::Coin<0x2::sui::SUI>",
      ],
      [
        `${full("2")}::dynamic_field::Field<${full("1")}::string::String,vector<${full("2")}::object::ID>>`,
        "0x2::dynamic_field::Field<0x1::string::String, vector<0x2::object::ID>>",
      ],
      [`${PACKAGE}::pool::Pool<u8, bool>`, `${PACKAGE}::pool::Pool<u8, bool>`],
      ["0x2::sui::SUI", "0x2::sui::SUI"],
      [`${full("0")}::a::B`, "0x0::a::B"],
      [`${full("dee9")}::clob_v2::PoolOwnerCap`, "0xdee9::clob_v2::PoolOwnerCap"],
      // JSON-RPC shortened only 0x0, 0x1, 0x2, 0x3, 0x5, 0x6 and 0xdee9
      [`${full("4")}::a::B`, `${full("4")}::a::B`],
      [`${full("b")}::bridge::Bridge`, `${full("b")}::bridge::Bridge`],
      [`${full("12")}::a::B`, `${full("12")}::a::B`],
      [`0x2${"0".repeat(63)}::a::B`, `0x2${"0".repeat(63)}::a::B`],
    ];
    for (const [sdk, expected] of names) {
      const result = succeeded(
        transaction({
          changedObjects: [change("object")],
          objectTypes: { object: sdk },
          balanceChanges: [{ coinType: sdk, address: SENDER, amount: "1" }],
          events: [
            {
              packageId: PACKAGE,
              module: "main",
              sender: SENDER,
              eventType: sdk,
              bcs: new Uint8Array(),
              json: null,
            },
          ],
        })
      );
      const [written] = result.objectChanges;
      assert(written.type === "mutated");
      assert.equal(written.objectType, expected);
      assert.equal(result.balanceChanges[0].coinType, expected);
      assert.equal(result.events[0].type, expected);
    }
  });
});

describe("toCoordinationTx on recorded transactions", () => {
  /** By the id of the object, because the two lists have another order. */
  const byId = (changes: CoordinationObjectChange[]) =>
    new Map(
      changes.map((change) => [
        change.type === "published" ? change.packageId : change.objectId,
        change,
      ])
    );
  // JSON-RPC, and so the reference, left out an object that came out of another one. Here it is mutated.
  const unwrapped: CoordinationObjectChange = {
    type: "mutated",
    sender: "0xd61186512f3b2a4f5fa2d98bcab8f6a73a3806b1ed9611637f6944c7b4e079e7",
    owner: {
      AddressOwner: "0xd61186512f3b2a4f5fa2d98bcab8f6a73a3806b1ed9611637f6944c7b4e079e7",
    },
    objectType: "0x2::coin::Coin<0x2::sui::SUI>",
    objectId: "0x0f68d8a1ff7bb42934224f866eaf5b82bd6a2c99ed0874adf402ffee69d98d1b",
    version: "1140672551",
    digest: "GqdkvYRM9gmFSEUQD6UdWkLBJ7qyrF6u3nMTStS37XWE",
  };

  for (const transaction of transactions) {
    const { name, raw, expected } = transaction;
    it(`converts a transaction that ${name}`, () => {
      const { objectChanges, ...result } = toCoordinationTx(
        clientResult(transaction)
      );
      const { objectChanges: reference, ...rest } = expected;
      assert.deepEqual(result, { ...rest, raw });
      assert.deepEqual(
        byId(objectChanges),
        byId(name === "unwraps" ? [...reference, unwrapped] : reference)
      );
    });
  }

  it("has seen every kind of change and every kind of owner", () => {
    const changes = transactions.flatMap((tx) => tx.expected.objectChanges);
    assert.deepEqual(
      [...new Set(changes.map(({ type }) => type))].sort(),
      ["created", "deleted", "mutated", "published", "wrapped"]
    );
    const owners = changes.flatMap((change) =>
      "owner" in change && change.owner ? change.owner : []
    );
    assert.deepEqual(
      [
        ...new Set(
          owners.map((o) => (typeof o === "string" ? o : Object.keys(o)[0]))
        ),
      ].sort(),
      [
        "AddressOwner",
        "ConsensusAddressOwner",
        "Immutable",
        "ObjectOwner",
        "Shared",
      ]
    );
  });
});

describe("getCreatedObjects", () => {
  const created = { ...notBefore, idOperation: "Created" } as const;
  const result = succeeded(
    transaction({
      objectTypes: {
        app: `${PACKAGE}::app_instance::AppInstance`,
        cap: `${PACKAGE}::app_instance::AppInstanceCap`,
        coin: `${full("2")}::coin::Coin<${full("2")}::sui::SUI>`,
        changed: `${PACKAGE}::app_instance::AppInstance`,
      },
      changedObjects: [
        change("app", created),
        change("cap", created),
        change("coin", created),
        change("changed"),
      ],
    })
  );
  const ids = (typeSuffix?: string) =>
    getCreatedObjects(result, typeSuffix).map(({ objectId }) => objectId);

  it("returns every created object and nothing else", () => {
    assert.deepEqual(ids(), ["app", "cap", "coin"]);
  });

  it("compares the end of the type", () => {
    assert.deepEqual(ids("::app_instance::AppInstance"), ["app"]);
    assert.deepEqual(ids("::app_instance::AppInstanceCap"), ["cap"]);
    assert.deepEqual(ids("::main::App"), []);
  });

  it("finds a generic type with and without its arguments", () => {
    assert.deepEqual(ids("0x2::coin::Coin<0x2::sui::SUI>"), ["coin"]);
    assert.deepEqual(ids("::coin::Coin"), ["coin"]);
    assert.deepEqual(ids("::coin::Coin<0x2::usdc::USDC>"), []);
  });
});

describe("isMoveAbort", () => {
  it("recognizes an abort", () => {
    assert.equal(isMoveAbort(abort()), true);
  });

  it("recognizes the abort of a recorded transaction", () => {
    const [{ raw }] = transactions.filter((tx) => tx.kind === "FailedTransaction");
    const { error } = raw.status;
    assert.equal(
      isMoveAbort(error, { code: 0n, module: "dynamic_field", command: 0 }),
      true
    );
    assert.equal(isMoveAbort(error, { code: 1n }), false);
    assert.equal(isMoveAbort(error, { module: "registry" }), false);
    assert.equal(isMoveAbort(error, { command: 1 }), false);
  });

  it("is false when there is no error or another one", () => {
    assert.equal(isMoveAbort(undefined), false);
    assert.equal(isMoveAbort(null), false);
    assert.equal(
      isMoveAbort({ $kind: "Unknown", message: "MoveAbort", Unknown: null }),
      false
    );
  });

  it("compares the code as a number", () => {
    for (const code of [0, 0n, "0"]) {
      assert.equal(isMoveAbort(abort(), { code }), true);
    }
    assert.equal(isMoveAbort(abort(), { code: 1 }), false);
    // abort codes use all 64 bits when Move declares them with #[error]
    const abortCode = "13906834629578031107";
    assert.equal(isMoveAbort(abort({ abortCode }), { code: abortCode }), true);
    assert.equal(
      isMoveAbort(abort({ abortCode }), { code: BigInt(abortCode) + 1n }),
      false
    );
  });

  it("compares the module and the command", () => {
    const error = abort({}, 0);
    assert.equal(isMoveAbort(error, { module: "dynamic_field" }), true);
    assert.equal(isMoveAbort(error, { module: "registry" }), false);
    assert.equal(isMoveAbort(error, { command: 0 }), true);
    assert.equal(isMoveAbort(error, { command: 1 }), false);
    assert.equal(
      isMoveAbort(error, { code: 0n, module: "dynamic_field", command: 0 }),
      true
    );
    assert.equal(
      isMoveAbort(error, { code: 1n, module: "dynamic_field", command: 0 }),
      false
    );
  });

  it("doesn't match a module or command that the node didn't report", () => {
    const error = abort({ location: undefined });
    assert.equal(isMoveAbort(error), true);
    assert.equal(isMoveAbort(error, { module: "dynamic_field" }), false);
    assert.equal(isMoveAbort(error, { command: 0 }), false);
  });
});
