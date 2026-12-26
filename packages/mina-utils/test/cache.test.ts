import { after, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert";
import fs, { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cache, Field, ZkProgram } from "o1js";
import { atomicFileSystemCache } from "../src/index.js";

const root = mkdtempSync(join(tmpdir(), "atomic-cache-"));
after(() => rmSync(root, { recursive: true, force: true }));

type CacheHeader = Parameters<Cache["read"]>[0];
const headerOf = (uniqueId: string) =>
  ({ persistentId: "key", uniqueId, dataType: "bytes" }) as CacheHeader;
const bytes = (...values: number[]) => new Uint8Array(values);

describe("atomicFileSystemCache()", () => {
  let folder: string;
  beforeEach(() => {
    folder = join(mkdtempSync(join(root, "test-")), "cache");
  });

  it("should return what was written", () => {
    const cache = atomicFileSystemCache(folder);
    assert.strictEqual(cache.read(headerOf("key-1")), undefined);
    cache.write(headerOf("key-1"), bytes(1, 2, 3));
    assert.deepStrictEqual(cache.read(headerOf("key-1")), bytes(1, 2, 3));
    assert.deepStrictEqual(readdirSync(folder), ["key-1"]);
  });

  it("should not mix versions that several processes write", () => {
    const caches = [folder, folder].map((path) => atomicFileSystemCache(path));
    caches[0].write(headerOf("key-1"), bytes(1));
    caches[1].write(headerOf("key-2"), bytes(2));
    for (const cache of caches) {
      assert.deepStrictEqual(cache.read(headerOf("key-1")), bytes(1));
      assert.deepStrictEqual(cache.read(headerOf("key-2")), bytes(2));
    }
  });

  it("should not leave a part of a file after an error", () => {
    const cache = atomicFileSystemCache(folder);
    // The disk is full after the first byte
    const write = mock.method(
      fs,
      "writeFileSync",
      (path: string, data: Uint8Array) => {
        writeFileSync(path, data.subarray(0, 1));
        throw new Error("ENOSPC");
      }
    );
    try {
      for (let i = 0; i < 2; i++)
        assert.throws(() => cache.write(headerOf("key-1"), bytes(1, 2)), {
          message: "ENOSPC",
        });
    } finally {
      write.mock.restore();
    }
    assert.strictEqual(cache.read(headerOf("key-1")), undefined);
    assert.deepStrictEqual(readdirSync(folder), []);
    // Two processes that write the same key must not share the temporary file
    const paths = write.mock.calls.map((call) => call.arguments[0]);
    assert.strictEqual(new Set(paths).size, 2);
  });

  it("should not hide an error of the file system", () => {
    writeFileSync(folder, "a file and not a folder");
    const cache = atomicFileSystemCache(folder);
    assert.throws(() => cache.read(headerOf("key-1")), { code: "ENOTDIR" });
  });

  it("should not write to a read-only folder", () => {
    atomicFileSystemCache(folder).write(headerOf("key-1"), bytes(1));
    const cache = atomicFileSystemCache(folder, { readOnly: true });
    assert.strictEqual(cache.canWrite, false);
    assert.throws(() => cache.write(headerOf("key-2"), bytes(2)), {
      message: "The cache is read-only",
    });
    assert.deepStrictEqual(cache.read(headerOf("key-1")), bytes(1));
    assert.deepStrictEqual(readdirSync(folder), ["key-1"]);
  });

  it("should keep the keys of a program", async () => {
    const program = () =>
      ZkProgram({
        name: "atomic-cache-test",
        publicInput: Field,
        methods: {
          check: {
            privateInputs: [],
            method: async (input: Field) => input.assertEquals(Field(5)),
          },
        },
      });
    const cache = atomicFileSystemCache(folder);
    const { verificationKey } = await program().compile({ cache });
    const written = readdirSync(folder).sort();
    assert(written.length > 0);

    const read: string[] = [];
    const second = program();
    const result = await second.compile({
      cache: {
        ...atomicFileSystemCache(folder, { readOnly: true }),
        read(header) {
          const data = cache.read(header);
          if (data !== undefined) read.push(header.uniqueId);
          return data;
        },
      },
    });
    assert.strictEqual(result.verificationKey.data, verificationKey.data);
    const { proof } = await second.check(Field(5));
    assert(await second.verify(proof));

    // o1js keeps the other files, srs and lagrange-basis, in memory
    const keys = written.filter((name) => /^(step|wrap)-[pv]k-/.test(name));
    assert.strictEqual(keys.length, 4);
    assert.deepStrictEqual(read.sort(), keys);
    assert.deepStrictEqual(readdirSync(folder).sort(), written);
  });
});
