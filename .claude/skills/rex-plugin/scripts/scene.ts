import { join, resolve } from "node:path";
import { array, isRecord, optionalString, record, ShapeError, string } from "./shapes.ts";
import type { JsonObject } from "#json";

export interface Scene {
  action: string;
  args?: JsonObject;
  answers?: string[];
  type?: string;
}

export function parseScene(value: unknown): Scene {
  const scene = record(value, "scene");
  return {
    action: string(scene.action, "scene.action"),
    args: scene.args === undefined ? undefined : record(scene.args, "scene.args"),
    answers: scene.answers === undefined ? undefined : array(scene.answers, "scene.answers").map((a, i) => string(a, `scene.answers[${i}]`)),
    type: optionalString(scene.type, "scene.type"),
  };
}

export interface Item {
  id: string;
  title?: string;
  subtitle?: string;
  icon?: string;
  detail?: string;
}

export interface Prompt {
  kind: "pick" | "input";
  spec: { title: string; placeholder?: string; value?: string; items?: Item[] };
}

function parseItem(value: unknown, what: string): Item {
  if (typeof value === "string") {
    return { id: value, title: value };
  }
  const item = record(value, what);
  const parsed: Item = { id: string(item.id, `${what}.id`) };
  for (const key of ["title", "subtitle", "icon", "detail"] as const) {
    const field = optionalString(item[key], `${what}.${key}`);
    if (field !== undefined) {
      parsed[key] = field;
    }
  }
  return parsed;
}

export function parsePrompt(value: unknown, what = "prompt"): Prompt {
  const prompt = record(value, what);
  if (prompt.kind !== "pick" && prompt.kind !== "input") {
    throw new ShapeError(`${what}.kind isn't pick or input`);
  }
  const spec = record(prompt.spec, `${what}.spec`);
  const parsed: Prompt = { kind: prompt.kind, spec: { title: string(spec.title, `${what}.spec.title`) } };
  const placeholder = optionalString(spec.placeholder, `${what}.spec.placeholder`);
  const fieldValue = optionalString(spec.value, `${what}.spec.value`);
  if (placeholder !== undefined) {
    parsed.spec.placeholder = placeholder;
  }
  if (fieldValue !== undefined) {
    parsed.spec.value = fieldValue;
  }
  if (spec.items !== undefined) {
    parsed.spec.items = array(spec.items, `${what}.spec.items`).map((item, i) => parseItem(item, `${what}.spec.items[${i}]`));
  }
  return parsed;
}

export const SCENE_LUA = join(import.meta.dir, "scene.lua");

export function sceneEnv(scene: Scene, worktree: string): Record<string, string> {
  return { REX_PREVIEW_SCENE: JSON.stringify({ ...scene, config: resolve(worktree, "rex/config/init.lua") }) };
}

export function parseRecorded(stdout: string): Prompt[] {
  const recorded = record(JSON.parse(stdout), "recorded scene");
  // Lua serializes an empty prompts table as an object.
  if (recorded.prompts === undefined || isRecord(recorded.prompts)) {
    return [];
  }
  return array(recorded.prompts, "prompts").map((p, i) => parsePrompt(p, `prompts[${i}]`));
}

export function shownPrompt(scene: Scene, prompts: Prompt[]): Prompt {
  const index = scene.answers?.length ?? 0;
  const prompt = prompts[index];
  if (!prompt) {
    throw new Error(`${scene.action} asked ${prompts.length} question(s), and the scene shows question ${index + 1}`);
  }
  return scene.type === undefined ? prompt : { ...prompt, spec: { ...prompt.spec, value: scene.type } };
}

/** Runs the scene headlessly and returns every prompt it asks, up to the one it shows. */
export async function recordScene(scene: Scene, worktree: string): Promise<Prompt[]> {
  const proc = Bun.spawn(["rex", "do", SCENE_LUA, "--json", "--timeout", "30s"], {
    env: { ...process.env, ...sceneEnv(scene, worktree) },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(`rex do ${scene.action} exited ${code}: ${stderr.trim()}`);
  }
  return parseRecorded(stdout);
}
