import { z } from "zod";
import type { JsonObject } from "#json";

export const TITLE = "Plannotator Inbox";
export const BOUNDS = [0.58, 0.04, 0.4, 0.92];

const Layer = z.object({
  layer_id: z.string(),
  kind: z.string(),
  state: z.string().optional(),
  blocks: z.array(z.object({ block_id: z.string(), label: z.string() })).nullish(),
});
export const View = z.object({
  session_id: z.string(),
  active_window_id: z.string().nullish(),
  windows: z
    .array(z.object({ window_id: z.string(), focused_block_id: z.string().nullish(), layers: z.array(Layer).nullish() }))
    .nullish(),
});
export type View = z.infer<typeof View>;

export const Blocks = z.object({
  blocks: z.array(z.object({ block_id: z.string(), label: z.string(), placement: z.string() })).nullish(),
});
export type Blocks = z.infer<typeof Blocks>;

export type Pane =
  | { block_id: string; placement: "placed"; window_id: string; layer_id: string; floating: boolean; minimized: boolean }
  | { block_id: string; placement: "detached" };

export interface Call {
  method: string;
  args: JsonObject;
}

export function locate(view: View, blocks: Blocks): Pane | undefined {
  for (const window of view.windows ?? []) {
    for (const layer of window.layers ?? []) {
      const block = layer.blocks?.find((b) => b.label === TITLE);
      if (block) {
        return {
          block_id: block.block_id,
          placement: "placed",
          window_id: window.window_id,
          layer_id: layer.layer_id,
          floating: layer.kind !== "tiled",
          minimized: layer.state === "minimized",
        };
      }
    }
  }
  const detached = blocks.blocks?.find((b) => b.label === TITLE && b.placement !== "placed");
  return detached && { block_id: detached.block_id, placement: "detached" };
}

// Hides the Inbox without closing it, so showing it again skips the browser's startup.
export function plan(view: View, pane: Pane | undefined, script: string): Call[] {
  const session_id = view.session_id;
  const active = view.active_window_id;
  if (!pane) {
    const layout = { block: { flavor: "com.superlogical.terminal.shell", label: TITLE, options: { command: ["/bin/zsh", script] } } };
    return [{ method: "session.new_layer", args: { session_id, window_id: active, bounds: BOUNDS, focus: true, layout } }];
  }
  if (pane.placement === "placed" && pane.window_id === active) {
    if (!pane.floating) {
      return [{ method: "session.detach_block", args: { session_id, block_id: pane.block_id } }];
    }
    const state = pane.minimized ? { state: "normal", focus: true } : { state: "minimized" };
    return [{ method: "session.set_layer_state", args: { session_id, layer_id: pane.layer_id, ...state } }];
  }
  const anchor = view.windows?.find((w) => w.window_id === active)?.focused_block_id;
  if (!anchor) {
    throw new Error("no focused pane in the active tab to bring the Inbox to");
  }
  const block_id = pane.block_id;
  return [
    { method: "session.move_block", args: { session_id, block_id, anchor_block_id: anchor } },
    { method: "session.float_block", args: { session_id, block_id, bounds: BOUNDS } },
    { method: "session.focus_block", args: { session_id, block_id } },
  ];
}
