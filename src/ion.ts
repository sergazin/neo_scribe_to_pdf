import {
  Catalog,
  IonTypes,
  SharedSymbolTable,
  makeReader,
  type Reader,
} from "ion-js";

export type IonScalar = null | boolean | number | bigint | string | Uint8Array;
export type IonValue =
  | IonScalar
  | IonValue[]
  | { [key: string]: IonValue }
  | AnnotatedIonValue;

export interface AnnotatedIonValue {
  annotations: string[];
  value: IonValue;
}

const YJ_FIRST_SYMBOL_ID = 10;
const YJ_LAST_SYMBOL_ID = 852;

/**
 * Amazon does not publish the YJ shared symbol table. KFX uses stable numeric
 * placeholder names for those entries; notebook-specific `nmdl.*` names are
 * carried in each database's local symbol table.
 */
function makeYjSymbols(): string[] {
  const symbols: string[] = [];
  for (let id = YJ_FIRST_SYMBOL_ID; id <= YJ_LAST_SYMBOL_ID; id += 1) {
    symbols.push(`$${id}`);
  }
  return symbols;
}

function makeCatalog(): Catalog {
  const catalog = new Catalog();
  catalog.add(new SharedSymbolTable("YJ_symbols", 10, makeYjSymbols()));
  return catalog;
}

function readCurrent(reader: Reader): IonValue {
  const annotations = [...reader.annotations()];
  if (reader.isNull()) {
    return wrapAnnotations(annotations, null);
  }

  const type = reader.type();
  let value: IonValue;

  if (type === IonTypes.LIST || type === IonTypes.SEXP) {
    const list: IonValue[] = [];
    reader.stepIn();
    while (reader.next() !== null) {
      list.push(readCurrent(reader));
    }
    reader.stepOut();
    value = list;
  } else if (type === IonTypes.STRUCT) {
    const struct: Record<string, IonValue> = {};
    reader.stepIn();
    while (reader.next() !== null) {
      const fieldName = reader.fieldName();
      if (fieldName === null) {
        throw new Error("Ion struct contains a field without a name");
      }
      struct[fieldName] = readCurrent(reader);
    }
    reader.stepOut();
    value = struct;
  } else if (type === IonTypes.INT) {
    const integer = reader.bigIntValue();
    if (integer === null) {
      value = null;
    } else if (
      integer <= BigInt(Number.MAX_SAFE_INTEGER) &&
      integer >= BigInt(Number.MIN_SAFE_INTEGER)
    ) {
      value = Number(integer);
    } else {
      value = integer;
    }
  } else if (type === IonTypes.DECIMAL) {
    value = reader.decimalValue()?.numberValue() ?? null;
  } else if (type === IonTypes.TIMESTAMP) {
    value = reader.timestampValue()?.toString() ?? null;
  } else {
    const scalar = reader.value();
    value = scalar instanceof Uint8Array ? new Uint8Array(scalar) : (scalar as IonScalar);
  }

  return wrapAnnotations(annotations, value);
}

function wrapAnnotations(annotations: string[], value: IonValue): IonValue {
  return annotations.length > 0 ? { annotations, value } : value;
}

export function decodeIon(data: Uint8Array): IonValue[] {
  const reader = makeReader(data, makeCatalog());
  const values: IonValue[] = [];
  while (reader.next() !== null) {
    values.push(readCurrent(reader));
  }
  return values;
}

export function isAnnotated(value: IonValue): value is AnnotatedIonValue {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Uint8Array) &&
    Array.isArray((value as Partial<AnnotatedIonValue>).annotations) &&
    "value" in value
  );
}

export function unannotated(value: IonValue): IonValue {
  return isAnnotated(value) ? value.value : value;
}

export function asStruct(value: IonValue): Record<string, IonValue> {
  const plain = unannotated(value);
  if (
    typeof plain !== "object" ||
    plain === null ||
    Array.isArray(plain) ||
    plain instanceof Uint8Array ||
    isAnnotated(plain)
  ) {
    throw new Error("Expected an Ion struct");
  }
  return plain;
}

export function asList(value: IonValue | undefined): IonValue[] {
  if (value === undefined) return [];
  const plain = unannotated(value);
  if (!Array.isArray(plain)) throw new Error("Expected an Ion list");
  return plain;
}

export function asString(value: IonValue | undefined): string | undefined {
  if (value === undefined) return undefined;
  const plain = unannotated(value);
  if (typeof plain !== "string") throw new Error("Expected an Ion string or symbol");
  return plain;
}

export function asNumber(value: IonValue | undefined): number | undefined {
  if (value === undefined) return undefined;
  const plain = unannotated(value);
  if (typeof plain !== "number") throw new Error("Expected an Ion number");
  return plain;
}

export function asBytes(value: IonValue | undefined): Uint8Array | undefined {
  if (value === undefined) return undefined;
  const plain = unannotated(value);
  if (!(plain instanceof Uint8Array)) throw new Error("Expected an Ion blob");
  return plain;
}
