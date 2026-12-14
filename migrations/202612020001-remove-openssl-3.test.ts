import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { up } from "./202612020001-remove-openssl-3";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("remove-openssl-3");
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

function stubBrew(dependents: string): string {
  const calls = box.path("calls");
  box.stub(
    "brew",
    [
      `echo "$*" >> "${calls}"`,
      `[ "$1" = uses ] && printf '%s' '${dependents}'`,
      `[ "$1" = list ] && echo 'openssl@3 3.5.10'`,
      "exit 0",
    ].join("\n"),
  );
  return calls;
}

describe("remove-openssl-3", () => {
  test("uninstalls openssl@3 when nothing installed depends on it", async () => {
    const calls = stubBrew("");

    await withPath(box.bin, () => up());

    expect(readFileSync(calls, "utf8")).toContain("uninstall openssl@3");
  });

  test("keeps openssl@3 while an installed formula depends on it", async () => {
    const calls = stubBrew("python@3.12\n");

    await withPath(box.bin, () => up());

    expect(readFileSync(calls, "utf8")).not.toContain("uninstall");
  });

  test("a machine without brew is untouched", async () => {
    await withPath("", () => up());
    expect(existsSync(box.path("calls"))).toBe(false);
  });
});
