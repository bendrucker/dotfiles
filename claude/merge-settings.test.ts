import { describe, expect, test } from "bun:test";
import { mergeSettings } from "./merge-settings";

describe("mergeSettings", () => {
  test("merges objects by key, unions lists, and takes the later scalar", () => {
    const user = { model: "opus", permissions: { allow: ["Bash(ls:*)", "Bash(jq:*)"] }, theme: "dark" };
    const managed = { model: "sonnet", permissions: { allow: ["Bash(jq:*)", "Bash(bun:*)"], deny: ["Read(.env)"] } };

    expect(mergeSettings(user, managed)).toEqual({
      model: "sonnet",
      permissions: { allow: ["Bash(ls:*)", "Bash(jq:*)", "Bash(bun:*)"], deny: ["Read(.env)"] },
      theme: "dark",
    });
  });
});
