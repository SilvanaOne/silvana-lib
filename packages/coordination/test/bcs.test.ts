import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { BcsType } from "@mysten/sui/bcs";
import { deriveDynamicFieldID, toBase64 } from "@mysten/sui/utils";
import {
  AgentBcs,
  decodeName,
  decodeObject,
  DeveloperBcs,
  DeveloperNamesBcs,
  encodeName,
  JobBcs,
  SilvanaAppBcs,
  SilvanaRegistryBcs,
  StateElementBcs,
} from "../src/bcs.js";
import { fields, objects, recordedObjects } from "./fixtures.js";

/** Writes a decoded struct as the node writes it, to compare it with the recorded JSON. */
function toNodeJson(value: any): unknown {
  if (value instanceof Uint8Array) return toBase64(value);
  if (Array.isArray(value)) return value.map(toNodeJson);
  if (value === null || typeof value !== "object") return value;
  if (value.$kind) {
    const content = value[value.$kind];
    return {
      "@variant": value.$kind,
      ...(content !== true && { pos0: toNodeJson(content) }),
    };
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, field]) => [name, toNodeJson(field)])
  );
}

describe("BCS schemas", () => {
  // AgentMethod, AppMethod and JobStatus are inside Agent, SilvanaApp and Job
  const schemas: Record<string, BcsType<any, any>> = {
    SilvanaRegistry: SilvanaRegistryBcs,
    Developer: DeveloperBcs,
    DeveloperNames: DeveloperNamesBcs,
    Agent: AgentBcs,
    SilvanaApp: SilvanaAppBcs,
    Job: JobBcs,
    StateElement: StateElementBcs,
  };

  for (const [struct, schema] of Object.entries(schemas)) {
    it(`decodes ${struct} to the fields that the node returns`, () => {
      const recorded = recordedObjects(struct);
      assert.notEqual(recorded.length, 0);
      for (const object of recorded) {
        assert.deepEqual(
          toNodeJson(decodeObject(schema, object)),
          object.json
        );
      }
    });
  }

  it("decodes every status of a job", () => {
    const statuses = recordedObjects("Job").map(
      (job) => decodeObject(JobBcs, job).status
    );
    assert.equal(new Set(statuses.map(({ $kind }) => $kind)).size, 3);
    const failed = statuses.find(({ $kind }) => $kind === "Failed");
    assert.equal(failed?.Failed, "Attempt 3: außer Betrieb ✗");
  });

  it("refuses an object of another type", () => {
    const [developer] = recordedObjects("Developer");
    assert.throws(() => decodeObject(AgentBcs, developer), {
      message: `Expected an object of type Agent, found ${developer.type}`,
    });
    // names that only begin or end like the expected one
    for (const type of ["DeveloperNames", "NewDeveloper"]) {
      assert.throws(
        () => decodeObject(DeveloperBcs, { ...developer, type: `0x1::a::${type}` }),
        /^Error: Expected an object of type Developer/
      );
    }
  });

  it("refuses an object whose struct has got another field", () => {
    const [{ type, content }] = recordedObjects("Developer");
    const longer = new Uint8Array([...content, 0]);
    assert.throws(() => decodeObject(DeveloperBcs, { type, content: longer }), {
      message: `${type} doesn't have the expected fields`,
    });
  });
});

describe("Names of dynamic fields", () => {
  const STRING = "0x1::string::String";
  // the write test, which made the recorded state, gave every element a value of its own
  const indexes: Record<string, string> = {
    1000: "0",
    0: "1",
    [String(2n ** 200n)]: "2",
    1007: "7",
    1010: "10",
    1256: "256",
    1300: "300",
    1: "65536",
  };
  /** The type of the key under which a table holds an object, and how the key follows from its fields. */
  const keys: Record<string, [type: string, key: (json: any) => string]> = {
    Developer: [STRING, ({ name }) => name],
    DeveloperNames: ["address", ({ developer }) => developer],
    Agent: [STRING, ({ name }) => name],
    SilvanaApp: [STRING, ({ name }) => name],
    Job: ["u64", ({ job_sequence }) => job_sequence],
    StateElement: ["u32", ({ state }) => indexes[state[0]]],
  };
  const names = Object.entries(fields).flatMap(([tableId, entries]) =>
    entries.map((entry) => {
      const { json } = objects.find((o) => o.objectId === entry.childId)!;
      const [type, key] = keys[entry.valueType.split("::")[2]];
      return { tableId, entry, type, key: key(json) };
    })
  );

  for (const type of [STRING, "address", "u32", "u64"]) {
    it(`encodes and decodes ${type} like the node`, () => {
      const recorded = names.filter((name) => name.type === type);
      assert.notEqual(recorded.length, 0);
      for (const { tableId, entry, key } of recorded) {
        const name = encodeName(type, key);
        assert.deepEqual(name.bcs, entry.name.bcs);
        // this is how the SDK finds the entry
        assert.equal(
          deriveDynamicFieldID(
            tableId,
            `0x2::dynamic_object_field::Wrapper<${name.type}>`,
            name.bcs
          ),
          entry.fieldId
        );
        assert.equal(
          decodeName(entry.name),
          type === "u32" ? Number(key) : key
        );
      }
    });
  }

  it("encodes the other integer types with their size, the lowest byte first", () => {
    const sizes = { u8: 1, u16: 2, u128: 16, u256: 32 };
    for (const [type, size] of Object.entries(sizes)) {
      const bcs = new Uint8Array(size);
      bcs[0] = 7;
      bcs[size - 1] = 7;
      const key = size === 1 ? 7n : 7n + (7n << BigInt(8 * (size - 1)));
      assert.deepEqual(encodeName(type, String(key)), { type, bcs });
      assert.equal(String(decodeName({ type, bcs })), String(key));
    }
  });

  it("refuses a key that isn't a number of the type", () => {
    for (const key of ["", " ", "one", "1.5", "-1", "1e3", "0x1", "NaN"]) {
      assert.throws(() => encodeName("u64", key), {
        message: `Invalid u64 key "${key}"`,
      });
    }
    assert.throws(() => encodeName("u8", "256"));
    assert.throws(() => encodeName("u32", String(2 ** 32)));
    assert.throws(() => encodeName("u64", String(2n ** 64n)));
  });

  it("knows no other types", () => {
    const type = "0x2::object::ID";
    assert.throws(() => encodeName(type, "0x1"), {
      message: `Keys of type ${type} are not supported`,
    });
    assert.equal(decodeName({ type, bcs: new Uint8Array(32) }), undefined);
  });
});
