import {
  asBytes,
  asList,
  asNumber,
  asString,
  asStruct,
  unannotated,
  type IonValue,
} from "./ion.js";
import { readFragments, type Fragment } from "./nbk.js";

export interface StrokePoint {
  x: number;
  y: number;
  width: number;
  density: number;
}

export interface Stroke {
  brushType: number;
  color: string;
  opacity: number;
  points: StrokePoint[];
}

export interface NotebookPage {
  id: string;
  width: number;
  height: number;
  normalizedPpi: number;
  strokes: Stroke[];
}

export interface Notebook {
  sourcePath: string;
  pages: NotebookPage[];
}

const STROKE_COLORS: Record<number, string> = {
  0: "#000000",
  1: "#3f3f3f",
  2: "#ff0000",
  3: "#ff8800",
  4: "#ffff00",
  5: "#00ff88",
  7: "#00ffff",
  8: "#8800ff",
  9: "#ff00ff",
  10: "#0000ff",
};

function readUint16Le(data: Uint8Array, offset: number): number {
  return data[offset]! | (data[offset + 1]! << 8);
}

function readUint32Le(data: Uint8Array, offset: number): number {
  return (
    data[offset]! |
    (data[offset + 1]! << 8) |
    (data[offset + 2]! << 16) |
    (data[offset + 3]! << 24)
  ) >>> 0;
}

/** Decode the delta-of-delta integer stream used for Scribe stroke channels. */
export function decodeStrokeValues(data: Uint8Array, expectedCount: number): number[] {
  if (data.length < 6 || data[0] !== 0x01 || data[1] !== 0x01) {
    throw new Error("Invalid NMDL stroke channel signature");
  }
  const count = readUint32Le(data, 2);
  if (count !== expectedCount) {
    throw new Error(`NMDL stroke channel contains ${count} values; expected ${expectedCount}`);
  }

  const instructionLength = Math.ceil(count / 2);
  if (data.length < 6 + instructionLength) {
    throw new Error("Truncated NMDL stroke instructions");
  }

  const instructions: number[] = [];
  for (let i = 0; i < instructionLength; i += 1) {
    const byte = data[6 + i]!;
    instructions.push(byte >> 4, byte & 0x0f);
  }
  instructions.length = count;

  let offset = 6 + instructionLength;
  let value = 0;
  let change = 0;
  const values: number[] = [];

  for (let i = 0; i < count; i += 1) {
    const instruction = instructions[i]!;
    const byteCount = instruction & 0x03;
    let increment: number;

    if ((instruction & 0x04) !== 0) {
      increment = byteCount;
    } else if (byteCount === 0) {
      increment = 0;
    } else {
      if (offset + byteCount > data.length) {
        throw new Error("Truncated NMDL stroke channel data");
      }
      if (byteCount === 1) {
        increment = data[offset]!;
      } else if (byteCount === 2) {
        increment = readUint16Le(data, offset);
      } else {
        increment = data[offset]! + (readUint16Le(data, offset + 1) << 8);
      }
      offset += byteCount;
    }

    if ((instruction & 0x08) !== 0) increment = -increment;

    if (i === 0) {
      value = increment;
      change = 0;
    } else {
      change += increment;
      value += change;
    }
    values.push(value);
  }

  if (offset !== data.length) {
    throw new Error(`NMDL stroke channel has ${data.length - offset} trailing byte(s)`);
  }
  return values;
}

function numericList(value: IonValue | undefined, field: string): number[] {
  return asList(value).map((item) => {
    const number = asNumber(item);
    if (number === undefined) throw new Error(`Missing number in ${field}`);
    return number;
  });
}

function channel(
  points: Record<string, IonValue>,
  name: string,
  count: number,
  fallback: number,
): number[] {
  const bytes = asBytes(points[name]);
  return bytes ? decodeStrokeValues(bytes, count) : new Array<number>(count).fill(fallback);
}

function parseTransform(value: IonValue | undefined): [number, number, number, number, number, number] {
  if (value === undefined) return [1, 0, 0, 1, 0, 0];
  const numbers = numericList(value, "$98");
  if (numbers.length !== 6) throw new Error(`Unsupported NMDL transform with ${numbers.length} values`);
  return numbers as [number, number, number, number, number, number];
}

function parseStroke(value: IonValue): Stroke {
  const stroke = asStruct(value);
  const pointData = asStruct(stroke["nmdl.stroke_points"]!);
  const count = asNumber(pointData["nmdl.num_points"]);
  const thickness = asNumber(stroke["nmdl.thickness"]);
  if (count === undefined || thickness === undefined) throw new Error("Incomplete NMDL stroke");

  const bounds = numericList(stroke["nmdl.stroke_bounds"], "nmdl.stroke_bounds");
  if (bounds.length !== 4) throw new Error("NMDL stroke bounds must contain four values");

  const xValues = channel(pointData, "nmdl.position_x", count, 0);
  const yValues = channel(pointData, "nmdl.position_y", count, 0);
  const widthFactors = channel(pointData, "nmdl.thickness_adjust_factor", count, 100);
  const densityFactors = channel(pointData, "nmdl.density_adjust_factor", count, 100);
  const [a, b, c, d, e, f] = parseTransform(stroke["$98"]);
  const widthScale = Math.sqrt(Math.abs(a * d - b * c)) || 1;

  const points: StrokePoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const sourceX = xValues[i]! + bounds[0]!;
    const sourceY = yValues[i]! + bounds[1]!;
    const x = a * sourceX + c * sourceY + e;
    const y = b * sourceX + d * sourceY + f;
    const point: StrokePoint = {
      x,
      y,
      width: Math.max(0.01, thickness * (widthFactors[i]! / 100) * widthScale),
      density: Math.max(0, Math.min(3, densityFactors[i]! / 100)),
    };
    const previous = points.at(-1);
    if (!previous || previous.x !== point.x || previous.y !== point.y) points.push(point);
  }

  const brushType = asNumber(stroke["nmdl.brush_type"]) ?? 0;
  const colorCode = asNumber(stroke["nmdl.color"]) ?? 0;
  let color = STROKE_COLORS[colorCode] ?? "#000000";
  let opacity = 1;
  if (brushType === 1 && colorCode === 0) color = "#bcbcbc";
  if (brushType === 9) opacity = 0.375;
  return { brushType, color, opacity, points };
}

function orderedPageIds(fragments: Fragment[]): string[] {
  const documentData = fragments.find((fragment) => fragment.annotation === "$538");
  if (documentData) {
    const readingOrders = asList(asStruct(documentData.value)["$169"]);
    for (const orderValue of readingOrders) {
      const order = asStruct(orderValue);
      if (asString(order["$178"]) === "$351") {
        const ids = asList(order["$170"])
          .map((item) => asString(item))
          .filter((id): id is string => id !== undefined);
        if (ids.length > 0) return ids;
      }
    }
  }
  return fragments.filter((fragment) => fragment.annotation === "$260").map((fragment) => fragment.id);
}

function collectPageStrokes(page: Fragment, byId: Map<string, Fragment>): Stroke[] {
  const strokes: Stroke[] = [];
  const visited = new Set<string>();

  const processFragment = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const fragment = byId.get(id);
    if (!fragment) return;
    const value = unannotated(fragment.value);
    if (typeof value === "string") {
      processFragment(value);
      return;
    }
    const struct = asStruct(fragment.value);
    for (const child of asList(struct["$146"])) processContent(child);
  };

  const processContent = (contentValue: IonValue): void => {
    const plain = unannotated(contentValue);
    if (typeof plain === "string") {
      processFragment(plain);
      return;
    }
    const content = asStruct(contentValue);
    if (asString(content["nmdl.type"]) === "nmdl.stroke") {
      strokes.push(parseStroke(contentValue));
      return;
    }
    for (const child of asList(content["$146"])) processContent(child);
    const reference = asString(content["$176"]);
    if (reference) processFragment(reference);
  };

  const pageStruct = asStruct(page.value);
  for (const content of asList(pageStruct["$141"])) processContent(content);
  return strokes;
}

export async function readNotebook(inputPath: string): Promise<Notebook> {
  const { nbkPath, fragments } = await readFragments(inputPath);
  const byId = new Map(fragments.map((fragment) => [fragment.id, fragment]));
  const pages: NotebookPage[] = [];

  for (const id of orderedPageIds(fragments)) {
    const page = byId.get(id);
    if (!page || page.annotation !== "$260") continue;
    const value = asStruct(page.value);
    const width = asNumber(value["nmdl.canvas_width"]);
    const height = asNumber(value["nmdl.canvas_height"]);
    const normalizedPpi = asNumber(value["nmdl.normalized_ppi"]) ?? 2520;
    if (width === undefined || height === undefined) continue;
    pages.push({
      id,
      width,
      height,
      normalizedPpi,
      strokes: collectPageStrokes(page, byId),
    });
  }

  if (pages.length === 0) throw new Error("No notebook pages were found in the NBK file");
  return { sourcePath: nbkPath, pages };
}
