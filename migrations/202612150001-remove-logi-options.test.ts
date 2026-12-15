import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { recordingStub } from "#harness/recorder";
import { removeOptionsPlus } from "./202612150001-remove-logi-options";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("remove-logi-options");
});

afterEach(() => {
  box.remove();
});

async function withPath(path: string, body: () => Promise<void>): Promise<void> {
  const original = process.env.PATH;
  process.env.PATH = path;
  try {
    await body();
  } finally {
    process.env.PATH = original;
  }
}

describe("remove-logi-options", () => {
  test("uninstalls the cask when interactive", async () => {
    const calls = box.path("calls");
    box.stub("brew", `echo "$*" >> "${calls}"; exit 0`);

    await withPath(box.bin, () => removeOptionsPlus(true));

    expect(readFileSync(calls, "utf8")).toContain("uninstall --cask logi-options+");
  });

  test("defers unattended without calling brew", async () => {
    const calls = box.path("calls");
    box.stub("brew", `echo "$*" >> "${calls}"; exit 0`);
    recordingStub(box, "gum");

    await withPath(box.bin, async () => {
      await expect(removeOptionsPlus(false)).rejects.toThrow("deferred");
    });

    expect(() => readFileSync(calls, "utf8")).toThrow();
  });
});
