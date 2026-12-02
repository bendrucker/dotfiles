type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type { Json };

// Objects merge by key, lists union, and anything else takes the later value,
// the way Claude Code combines a key set at two levels.
export function mergeSettings(base: Json, over: Json): Json {
  if (Array.isArray(base) && Array.isArray(over)) {
    const seen = new Set(base.map((item) => JSON.stringify(item)));
    return [...base, ...over.filter((item) => !seen.has(JSON.stringify(item)))];
  }
  if (isObject(base) && isObject(over)) {
    const merged = { ...base };
    for (const [key, value] of Object.entries(over)) merged[key] = key in base ? mergeSettings(base[key], value) : value;
    return merged;
  }
  return over;
}

export function isObject(value: unknown): value is Record<string, Json> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
