import { expect, test } from "bun:test";
import { concatList, findSize, firstBlock, parseSize, Recorder, Script } from "./cast.ts";

test("Script fills defaults and refuses an unknown step", () => {
  const script = Script.parse({ steps: [{ type: "ls" }, { send: "q", submit: true }, { key: ["ctrl+c"] }] });
  expect(script.size).toBe("100x30");
  expect(script.steps[0]).toEqual({ type: "ls", delay: 60 });
  expect(() => Script.parse({ steps: [{ click: "x" }] })).toThrow();
  expect(() => Script.parse({ size: "wide", steps: [] })).toThrow();
});

test("parseSize reads columns by rows", () => {
  expect(parseSize("120x36")).toEqual({ columns: 120, rows: 36 });
});

test("firstBlock reads a bare list or one under blocks", () => {
  expect(firstBlock('[{"id":"b1","kind":"terminal"},{"id":"b2"}]')).toBe("b1");
  expect(firstBlock('{"blocks":[{"id":"b3"}]}')).toBe("b3");
  expect(() => firstBlock("[]")).toThrow("no block");
});

test("findSize finds columns and rows nested in a response", () => {
  expect(findSize({ terminal: { size: { columns: 80, rows: 24, owner: null } } })).toEqual({ columns: 80, rows: 24 });
  expect(findSize({ columns: "80" })).toBeUndefined();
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
