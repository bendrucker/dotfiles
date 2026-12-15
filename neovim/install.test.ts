import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, run, sandbox, stubGum } from "#harness";
import type { Run, Sandbox } from "#harness";

const lockfile = `${JSON.stringify(
  {
    plugins: {
      "rex-navigator.nvim": { rev: "f119e18", src: "https://github.com/baggiponte/rex-navigator.nvim" },
      "which-key.nvim": { rev: "3aab214", src: "https://github.com/folke/which-key.nvim" },
    },
  },
  null,
  2,
)}\n`;

let box: Sandbox;
let script: string;

beforeEach(() => {
  box = sandbox("neovim-install");
  stubGum(box);
  box.mkdir("scripts");
  symlinkSync(join(repoRoot, "scripts", "shell"), box.path("scripts", "shell"));
  script = box.write("neovim/install.sh", readFileSync(join(repoRoot, "neovim", "install.sh"), "utf8"));
  chmodSync(script, 0o755);
  box.write("config/nvim/nvim-pack-lock.json", lockfile);

  // The stub creates a directory for each plugin $INSTALLS names, and $DROPS
  // empties the lockfile, which is what vim.pack does after a failed clone.
  box.stub(
    "nvim",
    [
      'echo "nvim $*" >> "$FIXTURES/calls"',
      'for name in ${INSTALLS:-}; do mkdir -p "$XDG_DATA_HOME/nvim/site/pack/core/opt/$name"; done',
      '[ -n "${DROPS:-}" ] && echo "{}" > "$XDG_CONFIG_HOME/nvim/nvim-pack-lock.json"',
      "exit 0",
    ].join("\n"),
  );
});

afterEach(() => {
  box.remove();
});

function installed(name: string) {
  box.mkdir("data", "nvim", "site", "pack", "core", "opt", name);
}

function runScript(env: Record<string, string> = {}): Run {
  return run([script], {
    path: [box.bin],
    env: {
      FIXTURES: box.dir,
      XDG_CONFIG_HOME: box.path("config"),
      XDG_DATA_HOME: box.path("data"),
      ...env,
    },
  });
}

describe("neovim/install.sh", () => {
  test("starts nvim headless to install a missing plugin", () => {
    installed("which-key.nvim");
    const r = runScript({ INSTALLS: "rex-navigator.nvim" });
    expect(r.status).toBe(0);
    expect(box.read("calls")).toBe("nvim --headless +qa\n");
    expect(r.stderr).not.toContain("could not install");
  });

  test("leaves nvim alone when every pinned plugin is installed", () => {
    installed("which-key.nvim");
    installed("rex-navigator.nvim");
    expect(runScript().status).toBe(0);
    expect(box.read("calls")).toBe("");
  });

  test("warns and restores the lockfile when a clone fails", () => {
    installed("which-key.nvim");
    const r = runScript({ DROPS: "1" });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("nvim could not install rex-navigator.nvim");
    expect(box.read("config/nvim/nvim-pack-lock.json")).toBe(lockfile);
  });
});
