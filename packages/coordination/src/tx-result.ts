import type { SuiClientTypes } from "@mysten/sui/client";
import { toBase64 } from "@mysten/sui/utils";
import { toTypeName } from "./type-name.js";

/** What this package asks the Sui client to return with every transaction. */
export const TX_INCLUDE = {
  effects: true,
  events: true,
  balanceChanges: true,
  objectTypes: true,
} as const satisfies SuiClientTypes.TransactionInclude;

/** An object owner in the form of the former JSON-RPC API. */
export type CoordinationObjectOwner =
  | { AddressOwner: string }
  | { ObjectOwner: string }
  | { Shared: { initial_shared_version: string } }
  | { ConsensusAddressOwner: { owner: string; start_version: string } }
  | "Immutable";

/** What a transaction did to one object or package, in the form of the former JSON-RPC API. */
export type CoordinationObjectChange =
  | {
      type: "published";
      packageId: string;
      version: string;
      digest: string;
    }
  | {
      type: "created";
      sender: string;
      /** Not set when the SDK doesn't know the kind of owner. */
      owner?: CoordinationObjectOwner;
      objectType: string;
      objectId: string;
      version: string;
      digest: string;
    }
  | {
      type: "mutated";
      sender: string;
      /** Not set when the SDK doesn't know the kind of owner. */
      owner?: CoordinationObjectOwner;
      objectType: string;
      objectId: string;
      version: string;
      /** Not set when the object was unwrapped: it had no version of its own before. */
      previousVersion?: string;
      digest: string;
    }
  | {
      type: "deleted" | "wrapped";
      sender: string;
      objectType: string;
      objectId: string;
      version: string;
    };

export type CoordinationCreatedObject = Extract<
  CoordinationObjectChange,
  { type: "created" }
>;

export interface CoordinationEvent {
  type: string;
  /** The fields of the event. `vector<u8>` is a base64 string, `u64` and larger integers are strings. */
  parsedJson: unknown;
  packageId: string;
  transactionModule: string;
  sender: string;
  /** The BCS bytes of the event in base64. */
  bcs: string;
}

/**
 * How much of a coin an address got or paid. The node doesn't report coins that belong to an object or that are
 * shared.
 */
export interface CoordinationBalanceChange {
  owner: { AddressOwner: string };
  coinType: string;
  amount: string;
}

/**
 * The result of a transaction in the form that the JSON-RPC client returned, so that code written for
 * 1.x keeps working. The SDK's own form is in `raw`.
 */
export interface CoordinationTxResult {
  digest: string;
  effects: {
    status: { status: "success" } | { status: "failure"; error: string };
  };
  events: CoordinationEvent[];
  objectChanges: CoordinationObjectChange[];
  balanceChanges: CoordinationBalanceChange[];
  /** Set only when the transaction failed. */
  errors?: string[];
  raw: SuiClientTypes.Transaction<typeof TX_INCLUDE>;
}

/**
 * Converts a transaction result of the SDK. This must not throw: the transaction may already be on chain,
 * and `executeTx()` would then report it as not sent.
 */
export function toCoordinationTx(
  result: SuiClientTypes.TransactionResult<typeof TX_INCLUDE>
): CoordinationTxResult {
  const raw = result.Transaction ?? result.FailedTransaction;
  const error = raw.status.error?.message;
  return {
    digest: raw.digest,
    effects: {
      status:
        error === undefined
          ? { status: "success" }
          : { status: "failure", error },
    },
    events: raw.events.map((event) => ({
      type: toTypeName(event.eventType),
      parsedJson: event.json,
      packageId: event.packageId,
      transactionModule: event.module,
      sender: event.sender,
      bcs: toBase64(event.bcs),
    })),
    objectChanges: raw.effects.changedObjects.flatMap(
      (change) => toObjectChange(change, raw) ?? []
    ),
    balanceChanges: raw.balanceChanges.map((change) => ({
      owner: { AddressOwner: change.address },
      coinType: toTypeName(change.coinType),
      amount: change.amount,
    })),
    // consumers test `if (result.errors)`
    ...(error !== undefined && { errors: [error] }),
    raw,
  };
}

/**
 * The objects a transaction created.
 * @param typeSuffix the end of the object type, such as `"::registry::SilvanaRegistry"`. Type arguments
 * can be left out: `"::coin::Coin"` also finds `0x2::coin::Coin<0x2::sui::SUI>`.
 */
export function getCreatedObjects(
  result: Pick<CoordinationTxResult, "objectChanges">,
  typeSuffix: string = ""
): CoordinationCreatedObject[] {
  return result.objectChanges.filter(
    (change): change is CoordinationCreatedObject =>
      change.type === "created" &&
      (change.objectType.endsWith(typeSuffix) ||
        change.objectType.replace(/<.*/, "").endsWith(typeSuffix))
  );
}

/**
 * Tells whether a transaction failed because Move code aborted, and optionally where.
 * @param error `errorDetails` from `executeTx()`, or `raw.status.error` from any transaction result
 * @param match every value given has to match: the abort code, the name of the module that aborted, and
 * the index of the command in the transaction, counted from 0
 */
export function isMoveAbort(
  error: SuiClientTypes.ExecutionError | null | undefined,
  match: { code?: bigint | number | string; module?: string; command?: number } = {}
): boolean {
  const abort = error?.MoveAbort;
  if (!abort) return false;
  const { code, module, command } = match;
  return (
    (code === undefined || BigInt(abort.abortCode) === BigInt(code)) &&
    (module === undefined || abort.location?.module === module) &&
    (command === undefined || error.command === command)
  );
}

/** Returns `undefined` for a change that JSON-RPC didn't report. */
function toObjectChange(
  change: SuiClientTypes.ChangedObject,
  tx: CoordinationTxResult["raw"]
): CoordinationObjectChange | undefined {
  const { objectId, inputState, outputState, idOperation } = change;
  const { sender } = tx;
  const objectType = toTypeName(tx.objectTypes[objectId] ?? "");
  // an object that is gone has no output version, JSON-RPC gave it the version of the transaction
  const version = change.outputVersion ?? tx.effects.lamportVersion ?? "";
  const digest = change.outputDigest ?? "";

  if (outputState === "PackageWrite") {
    return { type: "published", packageId: objectId, version, digest };
  }
  if (outputState === "ObjectWrite") {
    const owner = toOwner(change.outputOwner);
    const written = {
      sender,
      ...(owner && { owner }),
      objectType,
      objectId,
      version,
      digest,
    };
    return idOperation === "Created"
      ? { type: "created", ...written }
      : {
          type: "mutated",
          ...written,
          ...(change.inputVersion !== null && {
            previousVersion: change.inputVersion,
          }),
        };
  }
  if (outputState === "DoesNotExist" && inputState === "Exists") {
    return {
      type: idOperation === "Deleted" ? "deleted" : "wrapped",
      sender,
      objectType,
      objectId,
      version,
    };
  }
  // Not on chain under its own id, neither before the transaction nor after it: created and wrapped into
  // another object at once, or taken out of one and deleted. Changes of an address balance end here too.
  return undefined;
}

function toOwner(
  owner: SuiClientTypes.ObjectOwner | null
): CoordinationObjectOwner | undefined {
  switch (owner?.$kind) {
    case "AddressOwner":
      return { AddressOwner: owner.AddressOwner };
    case "ObjectOwner":
      return { ObjectOwner: owner.ObjectOwner };
    case "Shared":
      return {
        Shared: { initial_shared_version: owner.Shared.initialSharedVersion },
      };
    case "ConsensusAddressOwner":
      return {
        ConsensusAddressOwner: {
          owner: owner.ConsensusAddressOwner.owner,
          start_version: owner.ConsensusAddressOwner.startVersion,
        },
      };
    case "Immutable":
      return "Immutable";
    default:
      return undefined;
  }
}
