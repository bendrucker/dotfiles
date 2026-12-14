import { beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { quote, repoRoot, sandbox, shell } from "#harness";
import type { Sandbox } from "#harness";

const pathFile = join(repoRoot, "rex", "path.zsh");
const bundle = "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS";

let box: Sandbox;
let home: string;

function resolveRex(): string {
  const result = shell(`source ${quote(pathFile)} && whence -p rex`, {
    shell: "zsh",
    onlyPath: ["/usr/bin", "/bin"],
    env: { HOME: home, ZDOTDIR: box.mkdir("empty") },
  });
  return result.stdout.trim();
}

beforeEach(() => {
  box = sandbox("rex-path");
  home = box.mkdir("home");
});

describe("rex/path.zsh", () => {
  test("puts the CLI from the Rex server bundle on PATH", () => {
    box.stub(join("home", bundle, "rex"), "exit 0");

    expect(resolveRex()).toBe(join(home, bundle, "rex"));
  });

  test("leaves PATH alone when Rex is not installed", () => {
    expect(resolveRex()).toBe("");
  });
});
