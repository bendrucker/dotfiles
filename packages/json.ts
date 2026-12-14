/** A value `JSON.parse` can return. */
export type Json = string | number | boolean | null | Json[] | JsonObject;

/** A parsed JSON object, keyed by property name. */
export interface JsonObject {
  [key: string]: Json;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
