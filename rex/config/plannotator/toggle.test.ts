import { describe, expect, test } from "bun:test";
import { BOUNDS, locate, plan, TITLE } from "./toggle";
import type { Blocks, Pane, View } from "./toggle";

const SCRIPT = "/config/plannotator/pane";

type Layer = NonNullable<NonNullable<View["windows"]>[number]["layers"]>[number];

function makeLayer(overrides: Partial<Layer> = {}): Layer {
  return { layer_id: "layer:tiled", kind: "tiled", blocks: [{ block_id: "block:shell", label: "shell" }], ...overrides };
}

function makeView(layers: Layer[] = [makeLayer()], others: Layer[] = []): View {
  return {
    session_id: "session:s",
    active_window_id: "window:here",
    windows: [
      { window_id: "window:here", focused_block_id: "block:shell", layers },
      { window_id: "window:there", focused_block_id: "block:other", layers: others },
    ],
  };
}

const inbox = [{ block_id: "block:inbox", label: TITLE }];
const floating = (state?: string) => makeLayer({ layer_id: "layer:float", kind: "floating", state, blocks: inbox });

describe("locate", () => {
  test.each<{ name: string; view: View; blocks: Blocks; pane: Pane | undefined }>([
    { name: "no Inbox", view: makeView(), blocks: { blocks: [] }, pane: undefined },
    {
      name: "a minimized floating Inbox",
      view: makeView([makeLayer(), floating("minimized")]),
      blocks: { blocks: [] },
      pane: { block_id: "block:inbox", placement: "placed", window_id: "window:here", layer_id: "layer:float", floating: true, minimized: true },
    },
    {
      name: "a tiled Inbox in another tab",
      view: makeView([makeLayer()], [makeLayer({ layer_id: "layer:there", blocks: inbox })]),
      blocks: { blocks: [] },
      pane: { block_id: "block:inbox", placement: "placed", window_id: "window:there", layer_id: "layer:there", floating: false, minimized: false },
    },
    {
      name: "a detached Inbox",
      view: makeView(),
      blocks: { blocks: [{ block_id: "block:inbox", label: TITLE, placement: "detached" }] },
      pane: { block_id: "block:inbox", placement: "detached" },
    },
  ])("$name", ({ view, blocks, pane }) => {
    expect(locate(view, blocks)).toEqual(pane);
  });
});

describe("plan", () => {
  const bringHere = [
    { method: "session.move_block", args: { session_id: "session:s", block_id: "block:inbox", anchor_block_id: "block:shell" } },
    { method: "session.float_block", args: { session_id: "session:s", block_id: "block:inbox", bounds: BOUNDS } },
    { method: "session.focus_block", args: { session_id: "session:s", block_id: "block:inbox" } },
  ];

  test.each<{ name: string; view: View; blocks?: Blocks; calls: unknown[] }>([
    {
      name: "opens a floating Inbox when none exists",
      view: makeView(),
      calls: [
        {
          method: "session.new_layer",
          args: {
            session_id: "session:s",
            window_id: "window:here",
            bounds: BOUNDS,
            focus: true,
            layout: { block: { flavor: "com.superlogical.terminal.shell", label: TITLE, options: { command: ["/bin/zsh", SCRIPT] } } },
          },
        },
      ],
    },
    {
      name: "minimizes a shown floating Inbox",
      view: makeView([makeLayer(), floating()]),
      calls: [{ method: "session.set_layer_state", args: { session_id: "session:s", layer_id: "layer:float", state: "minimized" } }],
    },
    {
      name: "shows and focuses a minimized Inbox",
      view: makeView([makeLayer(), floating("minimized")]),
      calls: [{ method: "session.set_layer_state", args: { session_id: "session:s", layer_id: "layer:float", state: "normal", focus: true } }],
    },
    {
      name: "detaches a tiled Inbox in this tab",
      view: makeView([makeLayer({ blocks: [{ block_id: "block:shell", label: "shell" }, ...inbox] })]),
      calls: [{ method: "session.detach_block", args: { session_id: "session:s", block_id: "block:inbox" } }],
    },
    { name: "brings an Inbox from another tab", view: makeView([makeLayer()], [floating("minimized")]), calls: bringHere },
    {
      name: "brings a detached Inbox back",
      view: makeView(),
      blocks: { blocks: [{ block_id: "block:inbox", label: TITLE, placement: "detached" }] },
      calls: bringHere,
    },
  ])("$name", ({ view, blocks, calls }) => {
    expect(plan(view, locate(view, blocks ?? { blocks: [] }), SCRIPT)).toEqual(calls);
  });

  test("fails without a focused pane to bring the Inbox beside", () => {
    const view: View = { session_id: "session:s", active_window_id: "window:empty", windows: [] };
    expect(() => plan(view, { block_id: "block:inbox", placement: "detached" }, SCRIPT)).toThrow("no focused pane");
  });
});
