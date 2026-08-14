import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";

import { decodeIon, isAnnotated, type IonValue } from "./ion.js";

const SQLITE_SIGNATURE = Buffer.from("SQLite format 3\0", "ascii");
const FINGERPRINT_SIGNATURE = Buffer.from([0xfa, 0x50, 0x0a, 0x5f]);
const FINGERPRINT_OFFSET = 1024;
const FINGERPRINT_RECORD_LENGTH = 1024;
const DATA_RECORD_LENGTH = 1024;
const DATA_RECORD_COUNT = 1024;

export interface Fragment {
  id: string;
  annotation?: string;
  value: IonValue;
}

interface DbFragment {
  id: string;
  payloadType: string;
  payload: Uint8Array;
  deleted: boolean;
}

let sqlPromise: Promise<SqlJsStatic> | undefined;

async function loadSqlJs(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    const require = createRequire(import.meta.url);
    const jsPath = require.resolve("sql.js");
    const wasmPath = path.join(path.dirname(jsPath), "sql-wasm.wasm");
    sqlPromise = initSqlJs({ locateFile: () => wasmPath });
  }
  return sqlPromise;
}

export async function resolveNbkPath(inputPath: string): Promise<string> {
  const absolute = path.resolve(inputPath);
  const info = await stat(absolute);
  if (info.isDirectory()) return path.join(absolute, "nbk");
  if (!info.isFile()) throw new Error(`Input is not a file or directory: ${absolute}`);
  return absolute;
}

export function unwrapSqliteFingerprint(input: Uint8Array): Uint8Array {
  let data = Buffer.from(input);
  if (!data.subarray(0, SQLITE_SIGNATURE.length).equals(SQLITE_SIGNATURE)) {
    throw new Error("Input is not a Kindle Scribe NBK/KDF SQLite database");
  }

  let offset = FINGERPRINT_OFFSET;
  while (
    data.length >= offset + FINGERPRINT_RECORD_LENGTH &&
    data.subarray(offset, offset + FINGERPRINT_SIGNATURE.length).equals(FINGERPRINT_SIGNATURE)
  ) {
    data = Buffer.concat([
      data.subarray(0, offset),
      data.subarray(offset + FINGERPRINT_RECORD_LENGTH),
    ]);
    offset += DATA_RECORD_LENGTH * DATA_RECORD_COUNT;
  }
  return data;
}

function queryFragments(database: Database, table: string, hasDeleted: boolean): DbFragment[] {
  const columns = hasDeleted
    ? "id, payload_type, payload_value, deleted"
    : "id, payload_type, payload_value, 0 AS deleted";
  const statement = database.prepare(`SELECT ${columns} FROM ${table}`);
  const fragments: DbFragment[] = [];
  try {
    while (statement.step()) {
      const row = statement.getAsObject() as Record<string, unknown>;
      fragments.push({
        id: String(row.id),
        payloadType: String(row.payload_type),
        payload: row.payload_value as Uint8Array,
        deleted: Number(row.deleted) !== 0,
      });
    }
  } finally {
    statement.free();
  }
  return fragments;
}

function tableExists(database: Database, table: string): boolean {
  const statement = database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
  );
  try {
    statement.bind([table]);
    return statement.step();
  } finally {
    statement.free();
  }
}

function mergeDbFragments(database: Database): DbFragment[] {
  const base = queryFragments(database, "fragments", false);
  if (!tableExists(database, "local_delta_fragments")) return base;

  const delta = queryFragments(database, "local_delta_fragments", true);
  const deltaById = new Map(delta.map((fragment) => [fragment.id, fragment]));
  const merged = base.filter((fragment) => !deltaById.has(fragment.id));
  for (const fragment of delta) {
    if (!fragment.deleted) merged.push(fragment);
  }
  return merged;
}

function fragmentPriority(id: string): number {
  if (id === "$ion_symbol_table") return 0;
  if (id === "max_id") return 1;
  return 2;
}

function hasIonSignature(payload: Uint8Array): boolean {
  return (
    payload.length >= 4 &&
    payload[0] === 0xe0 &&
    payload[1] === 0x01 &&
    payload[2] === 0x00 &&
    payload[3] === 0xea
  );
}

function decodeFragment(fragment: DbFragment, symbolTablePayload: Uint8Array): Fragment | undefined {
  if (fragment.payloadType !== "blob") return undefined;
  if (fragment.payload.length === 4) return undefined;
  if (!hasIonSignature(fragment.payload)) return undefined;
  if (fragment.id === "$ion_symbol_table") return undefined;

  // Each KDF row is its own Ion stream and starts with an IVM, but only the
  // dedicated symbol-table row declares the notebook's local `nmdl.*` names.
  // Prefixing that declaration and removing the target row's second IVM lets
  // ion-js decode the row with the correct shared/local symbol state.
  const stream = new Uint8Array(symbolTablePayload.length + fragment.payload.length - 4);
  stream.set(symbolTablePayload, 0);
  stream.set(fragment.payload.subarray(4), symbolTablePayload.length);
  const values = decodeIon(stream);
  if (values.length === 0) return undefined;
  const decoded = values.at(-1)!;
  if (isAnnotated(decoded)) {
    return {
      id: fragment.id,
      annotation: decoded.annotations[0],
      value: decoded.value,
    };
  }
  return { id: fragment.id, value: decoded };
}

export async function readFragments(inputPath: string): Promise<{ nbkPath: string; fragments: Fragment[] }> {
  const nbkPath = await resolveNbkPath(inputPath);
  const source = await readFile(nbkPath);
  const sqlite = unwrapSqliteFingerprint(source);
  const SQL = await loadSqlJs();
  const database = new SQL.Database(sqlite);
  try {
    const dbFragments = mergeDbFragments(database).sort(
      (a, b) => fragmentPriority(a.id) - fragmentPriority(b.id),
    );
    const symbolTablePayload = dbFragments.find(
      (fragment) => fragment.id === "$ion_symbol_table" && hasIonSignature(fragment.payload),
    )?.payload;
    if (!symbolTablePayload) {
      throw new Error("NBK is missing its Ion symbol table; this notebook variant is not supported");
    }
    const fragments = dbFragments
      .map((fragment) => decodeFragment(fragment, symbolTablePayload))
      .filter((fragment): fragment is Fragment => fragment !== undefined);
    return { nbkPath, fragments };
  } finally {
    database.close();
  }
}
