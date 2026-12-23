// Fails when a macOS release drops or renames the private calls, which the
// nightly install would otherwise only report as a warning.

import { expect, test } from "bun:test";
import { privacyList } from "./metadata.ts";

test.skipIf(process.platform !== "darwin")("reads the Search Privacy list", () => {
  const paths = privacyList().read();
  expect(Array.isArray(paths)).toBe(true);
  for (const path of paths) {
    expect(path.startsWith("/")).toBe(true);
  }
});
