// Checks for JSON read from rex and osascript. The skill runs from a checkout
// with no node_modules, where zod can't be imported.

export type Json = Record<string, unknown>;

export function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class ShapeError extends Error {
  override name = "ShapeError";
}

export function record(value: unknown, what: string): Json {
  if (!isRecord(value)) throw new ShapeError(`${what} isn't an object`);
  return value;
}

export function string(value: unknown, what: string): string {
  if (typeof value !== "string") throw new ShapeError(`${what} isn't a string`);
  return value;
}

export function optionalString(value: unknown, what: string): string | undefined {
  return value === undefined || value === null ? undefined : string(value, what);
}

export function number(value: unknown, what: string): number {
  if (typeof value !== "number") throw new ShapeError(`${what} isn't a number`);
  return value;
}

export function boolean(value: unknown, what: string): boolean {
  if (typeof value !== "boolean") throw new ShapeError(`${what} isn't a boolean`);
  return value;
}

export function array(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new ShapeError(`${what} isn't an array`);
  return value;
}
