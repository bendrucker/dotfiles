import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { up } from "./202612140001-remove-herdr-nvim";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("remove-herdr-nvim");
});

afterEach(() => {
  box.remove();
});

function context(): Context {
  return {
    root: box.dir,
    home: box.mkdir("home"),
    config: box.path("home", ".config"),
    data: box.path("home", ".local", "share"),
    applications: box.path("Applications"),
    installed: [box.mkdir("installed")],
    platform: "darwin",
  };
}

const LOCK = join("home", ".config", "nvim", "nvim-pack-lock.json");

function pluginDir(name: string): string {
  return box.path("home", ".local", "share", "nvim", "site", "pack", "core", "opt", name);
}

const GITSIGNS = { rev: "6d808f99bd63303646794406e270bd553ad7792e", src: "https://github.com/lewis6991/gitsigns.nvim" };
const LUALINE = { rev: "131a558e13f9f28b15cd235557150ccb23f89286", src: "https://github.com/nvim-lualine/lualine.nvim" };

const TRACKED = `${JSON.stringify({ plugins: { "gitsigns.nvim": GITSIGNS, "lualine.nvim": LUALINE } }, null, 2)}\n`;

// What vim.pack repaired the lockfile to, with the entry sorted in between.
const REPAIRED = `${JSON.stringify(
  {
    plugins: {
      "gitsigns.nvim": GITSIGNS,
      "herdr-nvim": { rev: "40aadeab3cef3702ef5e05069181c7168084794f", src: "https://github.com/ChmaraX/herdr-nvim" },
      "lualine.nvim": LUALINE,
    },
  },
  null,
  2,
)}\n`;

describe("remove-herdr-nvim", () => {
  test("removes the plugin and keeps the declared ones", async () => {
    box.mkdir("home", ".local", "share", "nvim", "site", "pack", "core", "opt", "herdr-nvim", ".git");
    box.mkdir("home", ".local", "share", "nvim", "site", "pack", "core", "opt", "gitsigns.nvim");

    await up(context());

    expect(exists(pluginDir("herdr-nvim"))).toBe(false);
    expect(exists(pluginDir("gitsigns.nvim"))).toBe(true);
  });

  test("restores a repaired lockfile to what the repo tracks", async () => {
    box.write(LOCK, REPAIRED);

    await up(context());

    expect(box.read(LOCK)).toBe(TRACKED);
  });

  test("leaves a lockfile without the entry untouched", async () => {
    box.write(LOCK, TRACKED);

    await up(context());

    expect(box.read(LOCK)).toBe(TRACKED);
  });

  test("leaves a lockfile it cannot parse for nvim to repair", async () => {
    box.write(LOCK, "{ not json");

    await up(context());

    expect(box.read(LOCK)).toBe("{ not json");
  });

  test("a machine with neither the plugin nor a lockfile is not an error", async () => {
    await expect(up(context())).resolves.toBeUndefined();
  });
});
