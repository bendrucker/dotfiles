import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { setEnv } from "#harness/env";
import { recorded, recordingStub } from "#harness/recorder";
import { exists } from "#migrations/migration";
import type { Context } from "#migrations/migration";
import { LABELS, up } from "./202612220001-stop-moshi-hook-daemon";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("stop-moshi-hook-daemon");
  recordingStub(box, "gum");
  setEnv({ PATH: box.bin });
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
    applications: box.mkdir("Applications"),
    installed: [box.mkdir("installed")],
    platform: "darwin",
  };
}

function launchctl(loaded: string, bootoutStatus = 0): void {
  recordingStub(
    box,
    "launchctl",
    `case "$1 $2" in "print "*"/${loaded}") exit 0 ;; "bootout "*) exit ${bootoutStatus} ;; *) exit 113 ;; esac`,
  );
}

const plist = (label: string) => box.path("home", "Library", "LaunchAgents", `${label}.plist`);
const bootouts = () =>
  recorded(box)
    .filter((call) => call[0] === "launchctl" && call[1] === "bootout")
    .map((call) => call[2]?.split("/").at(-1));

describe("stop-moshi-hook-daemon", () => {
  test.each(LABELS)("stops %s with no moshi-hook binary on PATH", async (label) => {
    launchctl(label);
    box.write(`home/Library/LaunchAgents/${label}.plist`, "");
    box.write("home/Library/LaunchAgents/sh.brew.other.plist", "");

    await up(context());

    expect(bootouts()).toEqual([label]);
    expect(exists(plist(label))).toBe(false);
    expect(exists(plist("sh.brew.other"))).toBe(true);
  });

  test("fails and keeps the plist when the daemon does not stop", async () => {
    const label = "sh.brew.moshi-hook";
    launchctl(label, 5);
    box.write(`home/Library/LaunchAgents/${label}.plist`, "");

    await expect(up(context())).rejects.toThrow("bootout");

    expect(exists(plist(label))).toBe(true);
  });

  test("boots out nothing on a machine without it", async () => {
    launchctl("none");

    await up(context());

    expect(bootouts()).toEqual([]);
  });
});
