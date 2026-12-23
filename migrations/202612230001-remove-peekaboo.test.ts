import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { setEnv } from "#harness/env";
import { recorded, recordingStub } from "#harness/recorder";
import { up } from "./202612230001-remove-peekaboo";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("remove-peekaboo");
  recordingStub(box, "brew");
  recordingStub(box, "gum");
  setEnv({ PATH: `${box.bin}:${process.env.PATH ?? ""}` });
});

afterEach(() => {
  box.remove();
});

describe("remove-peekaboo", () => {
  test("uninstalls it by its bare name", async () => {
    await up();
    expect(recorded(box).filter((call) => call[0] === "brew").map((call) => call.slice(1))).toEqual([
      ["list", "--versions", "peekaboo"],
      ["uninstall", "peekaboo"],
    ]);
  });
});
