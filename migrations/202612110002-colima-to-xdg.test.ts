import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { recorded, recordingStub } from "#harness/recorder";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { AGENT, up } from "./202612110002-colima-to-xdg";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("colima-to-xdg");
});

afterEach(() => {
  box.remove();
});

function context(): Context {
  return {
    root: box.mkdir("dotfiles"),
    home: box.mkdir("home"),
    config: box.path("home", ".config"),
    data: box.path("home", ".local", "share"),
    applications: box.mkdir("Applications"),
    installed: [box.path("dotfiles")],
    platform: "darwin",
  };
}

async function withStubs(body: () => Promise<void>, colima = 'echo "COLIMA_HOME=$COLIMA_HOME" >> "${0%/*}/../colima.env"'): Promise<void> {
  const path = process.env.PATH;
  recordingStub(box, "launchctl");
  recordingStub(box, "gum");
  recordingStub(box, "colima", colima);
  process.env.PATH = box.bin;
  try {
    await body();
  } finally {
    process.env.PATH = path;
  }
}

const calls = (name: string) => recorded(box).filter((call) => call[0] === name);

describe("colima-to-xdg", () => {
  test("boots out the agent, deletes the VM, and moves the rest", async () => {
    box.write("home/.colima/_lima/_disks/colima/datadisk", "data");
    box.write("home/.colima/default/colima.yaml", "");

    await withStubs(() => up(context()));

    expect(calls("launchctl").map((call) => [call[1], call[2]?.split("/").at(-1)])).toEqual([["bootout", AGENT]]);
    expect(calls("colima").map((call) => call.slice(1))).toEqual([["delete", "--force"]]);
    expect(box.read("colima.env").trim()).toBe(`COLIMA_HOME=${box.path("home", ".colima")}`);
    expect(exists(box.path("home", ".colima"))).toBe(false);
    expect(box.read("home/.config/colima/_lima/_disks/colima/datadisk")).toBe("data");
  });

  test("leaves both directories when ~/.config/colima already exists", async () => {
    box.write("home/.colima/default/colima.yaml", "");
    box.write("home/.config/colima/default/colima.yaml", "");

    await withStubs(() => up(context()));

    expect(calls("colima")).toEqual([]);
    expect(exists(box.path("home", ".colima"))).toBe(true);
  });

  test("keeps ~/.colima when the delete fails", async () => {
    box.write("home/.colima/default/colima.yaml", "");

    await withStubs(() => up(context()), "exit 1");

    expect(exists(box.path("home", ".colima"))).toBe(true);
    expect(exists(box.path("home", ".config", "colima"))).toBe(false);
  });

  test("a machine without ~/.colima is untouched", async () => {
    await withStubs(() => up(context()));
    expect(calls("launchctl")).toEqual([]);
    expect(exists(box.path("home", ".config", "colima"))).toBe(false);
  });
});
