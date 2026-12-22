import { expect, test } from "bun:test";
import { castBase, concatList, firstBlock, paneShotPath, parseScript, parseSize, Recorder } from "./cast.ts";

test("Script fills defaults and refuses an unknown step", () => {
  const script = parseScript({ steps: [{ type: "ls" }, { send: "q", submit: true }, { key: "enter" }, { until: String.raw`\$` }] });
  expect(script).toEqual({
    size: "100x30", cwd: undefined, command: undefined, flavor: undefined, interval: 100, hold: 1500,
    steps: [{ type: "ls", delay: 60 }, { send: "q", submit: true }, { key: ["enter"] }, { until: String.raw`\$`, timeout: 10_000 }],
  });
  expect(() => parseScript({ steps: [{ click: "x" }] })).toThrow("name no step");
  expect(() => parseScript({ steps: [{ wait: 1, shot: "x" }] })).toThrow("name no step");
  expect(() => parseScript({ size: "wide", steps: [] })).toThrow("COLUMNSxROWS");
});

test("Script opens a block flavor in place of a command, never both", () => {
  expect(parseScript({ flavor: "bendrucker.work.board", steps: [] }).flavor).toBe("bendrucker.work.board");
  expect(() => parseScript({ flavor: "a.b.c", command: ["ls"], steps: [] })).toThrow("both a command and a flavor");
});

test("parseSize reads columns by rows", () => {
  expect(parseSize("120x36")).toEqual({ columns: 120, rows: 36 });
});

test("firstBlock reads the first block_id rex block ls lists", () => {
  expect(firstBlock('{"blocks":[{"block_id":"block:1","label":"shell"},{"block_id":"block:2"}]}')).toBe("block:1");
  expect(() => firstBlock('{"blocks":[]}')).toThrow("no block");
});

test("Recorder drops a frame identical to the last and points a shot at the latest frame", () => {
  const recorder = new Recorder();
  recorder.add("a");
  recorder.add("a");
  recorder.add("b");
  recorder.shot("after-b");
  recorder.add("a");
  expect(recorder.frames.map((f) => f.vt)).toEqual(["a", "b", "a"]);
  expect(recorder.shots).toEqual([{ name: "after-b", frame: 1 }]);
});

test("concatList holds each frame until the next and the last for hold, repeating the last file", () => {
  const list = concatList([{ at: 0, vt: "" }, { at: 250, vt: "" }], ["/f/0.png", "/f/1.png"], 1500);
  expect(list).toBe("file '/f/0.png'\nduration 0.250\nfile '/f/1.png'\nduration 1.500\nfile '/f/1.png'\n");
});

test("castBase drops a media extension so -o x.png names x.mp4, not x.png.mp4", () => {
  expect(castBase("/t/board.mp4")).toBe("/t/board");
  expect(castBase("/t/board.png")).toBe("/t/board");
  expect(castBase("/t/board")).toBe("/t/board");
});

test("paneShotPath writes under the worktree's tmp/ without a colon", () => {
  expect(paneShotPath("/w", "block:3")).toBe("/w/tmp/block-3.png");
});
