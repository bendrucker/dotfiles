import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { repoRoot, run, sandbox, stubGum } from "#harness";
import type { Run, Sandbox } from "#harness";

const Homebrew = z.object({ bootstrap: z.object({ hooks: z.object({ "pre-packages": z.string() }) }) });

let box: Sandbox;

// The installer, its labeller, and the real pre-packages hook, over a tree
// whose every step is a stub that prints what the step prints on a machine
// with nothing left to do.
beforeEach(() => {
  box = sandbox("install");
  for (const file of ["scripts/install", "scripts/label", "scripts/shell/trace.sh"]) {
    box.mkdir("root", file, "..");
    copyFileSync(join(repoRoot, file), box.path("root", file));
  }
  box.mkdir("root", "homebrew");
  const homebrew = Homebrew.parse(Bun.TOML.parse(readFileSync(join(repoRoot, "homebrew", "mise.toml"), "utf8")));
  box.write("hook", homebrew.bootstrap.hooks["pre-packages"]);

  for (const quiet of ["install-taps", "brew-taps-https", "install-cask-variants", "install-symlinks"]) {
    box.stub(`root/scripts/${quiet}`, ":");
  }
  box.stub("root/scripts/brew-leave-self-updating", "exit 1");
  box.stub("root/mise/install.sh", "echo '› mise install'");
  box.stub(
    "root/bin/dotfiles-migrate",
    [
      String.raw`printf '%sas migrate:remove-thing\n' "$DOTFILES_LABEL_MARK" >&2`,
      "echo 'INFO running migration 202601010001 remove-thing' >&2",
      "echo '==> Uninstalling Cask thing'",
    ].join("\n"),
  );
  box.stub("root/bin/dotfiles-reload", "echo '[terminal:reload] $ pkill -USR2 -x ghostty' >&2\necho 'Finished in 72.2ms' >&2");

  stubGum(box);
  // The lines of a real run that failed on one cask, with the no-op lines
  // around them that only --quiet drops.
  box.stub(
    "brew",
    [
      '[ "$1" = bundle ] || exit 0',
      'using() { [ "$2" = --quiet ] || echo "Using $1"; }',
      'using git "$2"',
      'if [ -e "$FIXTURES/cask-fails" ]; then',
      "  echo 'Upgrading charles'",
      "  echo '==> Upgrading charles'",
      "  echo '  5.2.3 -> 5.2.4'",
      "  echo 'Warning: Temporary files retained at:' >&2",
      "  echo '/private/tmp/cask-charles-20260101-1-abcdef' >&2",
      `  echo "Error: charles: It seems there is already an App at '/opt/homebrew/Caskroom/charles/5.2.3/Charles.app'." >&2`,
      "  echo '==> Purging files for version 5.2.4 of Cask charles'",
      "  echo 'Upgrading charles has failed!'",
      "else",
      '  using charles "$2"',
      "fi",
      'using zsh "$2"',
      'if [ -e "$FIXTURES/cask-fails" ]; then',
      "  echo '`brew bundle` failed! 1 Brewfile dependency failed to install' >&2",
      "  exit 1",
      "fi",
      '[ "$2" = --quiet ] || echo "\\`brew bundle\\` complete! 3 Brewfile dependencies now installed."',
    ].join("\n"),
  );
  // Raw mode, as mise runs it: a header per task, then the task's command
  // through the shell the installer chose, on the streams mise was given.
  box.stub(
    "mise",
    [
      "task() {",
      String.raw`  echo "[$1] \$ $2" >&2`,
      '  MISE_TASK_NAME=$1 $MISE_UNIX_DEFAULT_INLINE_SHELL_ARGS "$2" && return',
      "  failed=$?",
      '  echo "[$1] ERROR task failed" >&2',
      "  exit $failed",
      "}",
      'case "$1 $2" in',
      '  "bootstrap --only")',
      "    echo 'mise bootstrap: pre-packages hooks' >&2",
      '    sh -c "$(cat "$FIXTURES/hook")" && exit',
      "    echo 'mise ERROR sh exited with non-zero status: exit code 1' >&2",
      "    echo 'mise ERROR Version: 2026.1.0 macos-arm64 (2026-01-01)' >&2",
      "    echo 'mise ERROR Run with --verbose or MISE_VERBOSE=1 for more information' >&2",
      "    exit 1",
      "    ;;",
      '  "bootstrap --yes")',
      "    echo 'mise bootstrap: launchd agents' >&2",
      "    echo 'mise launchd: 2 agent(s) already loaded' >&2",
      `    task aws:install "echo 'linked ~/.aws/config'"`,
      '    task github:install "$(cat "$FIXTURES/github-install")"',
      "    echo 'Finished in 1.20s' >&2",
      "    ;;",
      `  "run theme:sync") echo '[theme:sync] $ ./theme/bin/theme-sync' >&2 ;;`,
      "esac",
    ].join("\n"),
  );
  box.write("github-install", "echo '→ dlvhdr/gh-dash @ v4.28.0'");
});

afterEach(() => {
  box.remove();
});

function install(env: Record<string, string> = {}): Run {
  return run(["zsh", box.path("root", "scripts", "install")], {
    path: [box.bin],
    env: { FIXTURES: box.dir, ZDOTDIR: box.mkdir("empty"), DOTFILES_TRACE_DIR: undefined, ...env },
  });
}

describe("scripts/install", () => {
  test("names the step or task behind every line", () => {
    const r = install();
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toMatchInlineSnapshot(`
      "[packages] mise bootstrap: pre-packages hooks
      [mise] › mise install
      [migrate:remove-thing] INFO running migration 202601010001 remove-thing
      [migrate:remove-thing] ==> Uninstalling Cask thing
      [mise-bootstrap] mise bootstrap: launchd agents
      [mise-bootstrap] mise launchd: 2 agent(s) already loaded
      [aws:install] $ echo 'linked ~/.aws/config'
      [aws:install] linked ~/.aws/config
      [github:install] $ echo '→ dlvhdr/gh-dash @ v4.28.0'
      [github:install] → dlvhdr/gh-dash @ v4.28.0
      [mise-bootstrap] Finished in 1.20s
      [theme:sync] $ ./theme/bin/theme-sync
      [terminal:reload] $ pkill -USR2 -x ghostty
      [dotfiles-reload] Finished in 72.2ms
      "
    `);
  });

  test("a failed package ends on the step and the error brew gave for it", () => {
    box.write("cask-fails", "");
    const r = install();
    expect(r.status).toBe(1);
    expect(r.stdout).toMatchInlineSnapshot(`
      "[packages] mise bootstrap: pre-packages hooks
      [brew bundle] Upgrading charles
      [brew bundle] ==> Upgrading charles
      [brew bundle]   5.2.3 -> 5.2.4
      [brew bundle] Warning: Temporary files retained at:
      [brew bundle] /private/tmp/cask-charles-20260101-1-abcdef
      [brew bundle] Error: charles: It seems there is already an App at '/opt/homebrew/Caskroom/charles/5.2.3/Charles.app'.
      [brew bundle] ==> Purging files for version 5.2.4 of Cask charles
      [brew bundle] Upgrading charles has failed!
      [brew bundle] \`brew bundle\` failed! 1 Brewfile dependency failed to install
      [packages] mise ERROR sh exited with non-zero status: exit code 1
      [packages] mise ERROR Version: 2026.1.0 macos-arm64 (2026-01-01)
      [packages] mise ERROR Run with --verbose or MISE_VERBOSE=1 for more information
      "
    `);
    expect(r.stderr).toBe(
      "[install] brew bundle failed with exit 1: Error: charles: It seems there is already an App at '/opt/homebrew/Caskroom/charles/5.2.3/Charles.app'.\n",
    );
  });

  test("a failed topic installer ends on the task and its error", () => {
    box.write("github-install", "echo 'fatal: unable to access https://github.com/x' >&2; exit 128");
    const r = install();
    expect(r.status).toBe(128);
    expect(r.stdout).toEndWith(
      [
        "[github:install] $ echo 'fatal: unable to access https://github.com/x' >&2; exit 128",
        "[github:install] fatal: unable to access https://github.com/x",
        "[github:install] ERROR task failed",
        "",
      ].join("\n"),
    );
    expect(r.stderr).toBe("[install] github:install failed with exit 128: fatal: unable to access https://github.com/x\n");
  });

  test("a step that is only warned about leaves nothing for a later failure to be blamed on", () => {
    box.stub("root/bin/dotfiles-migrate", "echo 'ERROR migration failed: nope' >&2; exit 1");
    const r = install();
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("some migrations did not finish\n");
  });

  test("traces the spans it always has", () => {
    const trace = box.path("trace");
    expect(install({ DOTFILES_TRACE_DIR: trace }).status).toBe(0);
    const spans = box
      .read("trace/events.tsv")
      .split("\n")
      .filter((line) => line.startsWith("B\t"))
      .map((line) => line.split("\t")[4]);
    expect(spans).toEqual([
      "install-taps",
      "brew-taps-https",
      "install-cask-variants",
      "brew bundle",
      "mise",
      "dotfiles-migrate",
      "install-symlinks",
      "mise-bootstrap",
      "theme-sync",
      "dotfiles-reload",
    ]);
  });
});
