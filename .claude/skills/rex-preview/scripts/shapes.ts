// Checks for JSON read from rex. The skill runs from a checkout
// with no node_modules, where zod can't be imported.
import type { JsonObject } from "#json";


export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class ShapeError extends Error {
  override name = "ShapeError";
}

export function record(value: unknown, what: string): JsonObject {
  if (!isRecord(value)) {
    throw new ShapeError(`${what} isn't an object`);
  }
  return value;
}

export function string(value: unknown, what: string): string {
  if (typeof value !== "string") {
    throw new ShapeError(`${what} isn't a string`);
  }
  return value;
}

export function optionalString(value: unknown, what: string): string | undefined {
  return value === undefined || value === null ? undefined : string(value, what);
}

export function array(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new ShapeError(`${what} isn't an array`);
  }
  return value;
}

export function number(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ShapeError(`${what} isn't a number`);
  }
  return value;
}

export function strings(value: unknown, what: string): string[] {
  return array(value, what).map((item, i) => string(item, `${what}[${i}]`));
}
