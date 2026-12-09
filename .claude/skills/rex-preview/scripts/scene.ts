import { join, resolve } from "node:path";
import { z } from "zod";

export const Scene = z.object({
  action: z.string(),
  args: z.record(z.string(), z.unknown()).optional(),
  answers: z.array(z.string()).optional(),
  type: z.string().optional(),
});
export type Scene = z.infer<typeof Scene>;

const Item = z.union([
  z.string().transform((id) => ({ id, title: id })),
  z.object({
    id: z.string(),
    title: z.string().optional(),
    subtitle: z.string().optional(),
    icon: z.string().optional(),
    detail: z.string().optional(),
  }),
]);

export const Prompt = z.object({
  kind: z.enum(["pick", "input"]),
  spec: z.object({
    title: z.string(),
    placeholder: z.string().optional(),
    value: z.string().optional(),
    items: z.array(Item).optional(),
  }),
});
export type Prompt = z.infer<typeof Prompt>;

const Recorded = z.object({ prompts: z.array(Prompt).default([]) });

export const SCENE_LUA = join(import.meta.dir, "scene.lua");

export function sceneEnv(scene: Scene, worktree: string): Record<string, string> {
  return { REX_PREVIEW_SCENE: JSON.stringify({ ...scene, config: resolve(worktree, "rex/config/init.lua") }) };
}

// Lua serializes an empty prompts table as an object.
export function parseRecorded(stdout: string): Prompt[] {
  const value: unknown = JSON.parse(stdout);
  const shaped = typeof value === "object" && value !== null && "prompts" in value && !Array.isArray(value.prompts)
    ? { prompts: [] }
    : value;
  return Recorded.parse(shaped).prompts;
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
  if (code !== 0) throw new Error(`rex do ${scene.action} exited ${code}: ${stderr.trim()}`);
  return parseRecorded(stdout);
}
