import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, run, sandbox, stubGum } from "#harness";
import type { Sandbox } from "#harness";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("mise-install");
  for (const file of ["mise/install.sh", "scripts/shell/git-sync.sh"]) {
    box.mkdir("root", file, "..");
    copyFileSync(join(repoRoot, file), box.path("root", file));
  }
  box.write("root/go/mise.toml", '[tools]\n"go:github.com/acme/public/cmd/public" = "1.0.0"\n');
  box.write("root/rex/mise.private.toml", '[tools."go:github.com/acme/private/cmd/private"]\nversion = "1.0.0"\n');

  // An org-wide rule sending every github.com fetch to SSH, as a machine-local
  // git config can carry.
  box.write("gitconfig", '[url "git@github.com:"]\n\tinsteadOf = https://github.com/\n');

  stubGum(box);
  box.stub("sleep", 'echo "$1" >> "$FIXTURES/slept"');
  // Records where go's git would fetch the private module from under the
  // environment mise hands it, and fails while failures remain.
  box.stub(
    "mise",
    [
      'case "$1" in',
      "  install)",
      '    git ls-remote --get-url https://github.com/acme/private >> "$FIXTURES/resolved"',
      '    n=$(cat "$FIXTURES/failures" 2>/dev/null || echo 0)',
      '    if [ "$n" -gt 0 ]; then echo $((n - 1)) > "$FIXTURES/failures"; exit 1; fi',
      "    ;;",
      "esac",
    ].join("\n"),
  );
});

afterEach(() => {
  box.remove();
});

function install() {
  return run(["zsh", box.path("root", "mise", "install.sh")], {
    path: [box.bin],
    env: {
      FIXTURES: box.dir,
      ZDOTDIR: box.mkdir("empty"),
      GIT_CONFIG_GLOBAL: box.path("gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_COUNT: undefined,
    },
  });
}

function resolved(): string[] {
  return box.read("resolved").trim().split("\n").filter(Boolean);
}

describe("mise/install.sh", () => {
  test("fetches a go: module from github over HTTPS past an insteadOf rule", () => {
    const result = install();

    expect(result.status).toBe(0);
    expect(resolved()).toEqual(["https://github.com/acme/private"]);
  });

  test("retries a failed install once after a pause", () => {
    box.write("failures", "1");

    const result = install();

    expect(result.status).toBe(0);
    expect(resolved()).toHaveLength(2);
    expect(box.read("slept").trim()).toBe("30");
  });

  test("fails when the retry fails too", () => {
    box.write("failures", "2");

    const result = install();

    expect(result.status).not.toBe(0);
    expect(resolved()).toHaveLength(2);
  });
});
