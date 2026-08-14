import { describe, expect, it } from "vitest";

import { decodeStrokeValues } from "./notebook.js";
import { unwrapSqliteFingerprint } from "./nbk.js";

describe("decodeStrokeValues", () => {
  it("decodes NMDL delta-of-delta values", () => {
    const encoded = Uint8Array.from([
      0x01,
      0x01,
      0x03,
      0x00,
      0x00,
      0x00,
      0x15,
      0x50,
      0x0a,
    ]);
    expect(decodeStrokeValues(encoded, 3)).toEqual([10, 11, 13]);
  });
});

describe("unwrapSqliteFingerprint", () => {
  it("removes a KDF fingerprint block", () => {
    const input = Buffer.alloc(3072, 0x22);
    Buffer.from("SQLite format 3\0", "ascii").copy(input, 0);
    Buffer.from([0xfa, 0x50, 0x0a, 0x5f]).copy(input, 1024);
    const output = unwrapSqliteFingerprint(input);
    expect(output).toHaveLength(2048);
    expect(Buffer.from(output.subarray(1024, 1032))).toEqual(Buffer.alloc(8, 0x22));
  });
});
