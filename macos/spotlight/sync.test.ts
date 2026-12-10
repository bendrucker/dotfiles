// Drives the sync against a fake plutil that keeps the Exclusions array as one
// path per line, so no test touches Spotlight's real plist.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { run, sandbox, type Sandbox } from "#harness";
import { recorded, recordingStub } from "#harness/recorder";

const script = join(import.meta.dir, "sync");

const plutil = String.raw`
f="$FAKE_EXCLUSIONS"
case "$1" in
  -extract)
    [ -f "$f" ] || exit 1
    echo '<array>'; sed 's|.*|	<string>&</string>|' "$f"; echo '</array>' ;;
  -insert)
    if [ "$3" = -array ]; then : > "$f"; else echo "$4" >> "$f"; fi ;;
  -remove)
    sed "$(( $(echo "$2" | cut -d. -f2) + 1 ))d" "$f" > "$f.new" && mv "$f.new" "$f" ;;
esac
`;

let box: Sandbox;
let home: string;

beforeEach(() => {
  box = sandbox("spotlight");
  // The script resolves symlinks in the home path, and macOS puts temp dirs under the /tmp link.
  home = realpathSync(box.mkdir("home"));
  box.mkdir("home", ".cache");
  box.mkdir("home", "Library", "Caches");
  box.mkdir("home", "src");
  recordingStub(box, "plutil", plutil);
  recordingStub(box, "killall");
});

afterEach(() => {
  box.remove();
});

function sync(list: string[] | null, initial: string[] | null = []): ReturnType<typeof run> {
  if (initial) box.write("exclusions", initial.map((line) => `${line}\n`).join(""));
  const listFile = box.path("list.txt");
  if (list) box.write("list.txt", list.map((line) => `${line}\n`).join(""));
  return run(["zsh", script, listFile, home], {
    path: [box.bin],
    env: {
      FAKE_EXCLUSIONS: box.path("exclusions"),
      SPOTLIGHT_VOLUME_CONFIGURATION: "/volume/VolumeConfiguration.plist",
      SPOTLIGHT_SYNC_STATE: box.path("state"),
    },
  });
}

function exclusions(): string[] {
  return box.read("exclusions").split("\n").filter(Boolean);
}

function restarts(): number {
  return recorded(box).filter((call) => call[0] === "killall").length;
}

describe("macos/spotlight/sync", () => {
  test("adds the listed folders beside entries from System Settings and restarts mds once", () => {
    const r = sync(["# comment", ".cache", "  Library/Caches  # trailing", ""], [join(home, "src")]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(exclusions()).toEqual([join(home, "src"), join(home, ".cache"), join(home, "Library", "Caches")]);
    expect(restarts()).toBe(1);
  });

  test("changes nothing on a re-run", () => {
    sync([".cache"]);
    const r = sync([".cache"], null);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(exclusions()).toEqual([join(home, ".cache")]);
    expect(restarts()).toBe(1);
  });

  test("removes an entry it added once the list drops it", () => {
    sync([".cache", "Library/Caches"], [join(home, "src")]);
    const r = sync(["Library/Caches"], null);
    expect(r.status).toBe(0);
    expect(exclusions()).toEqual([join(home, "src"), join(home, "Library", "Caches")]);
    expect(r.stdout).toBe(`spotlight: removed ${join(home, ".cache")}\n`);
  });

  test("never removes an entry it did not add", () => {
    sync(["src"], [join(home, "src")]);
    const r = sync([], null);
    expect(r.status).toBe(0);
    expect(exclusions()).toEqual([join(home, "src")]);
  });

  test("creates the Exclusions array when the plist has none", () => {
    const r = sync([".cache"], null);
    expect(r.status).toBe(0);
    expect(exclusions()).toEqual([join(home, ".cache")]);
  });

  test.each([
    { name: "a missing folder", entry: "absent" },
    { name: "a path out of the home directory", entry: "../.." },
    { name: "a symlink out of the home directory", entry: "escape" },
  ])("skips $name", ({ entry }) => {
    symlinkSync("/", join(home, "escape"));
    const r = sync([entry, ".cache"]);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(`skipping ${entry}`);
    expect(exclusions()).toEqual([join(home, ".cache")]);
  });

  test("leaves the Privacy list alone without a list file", () => {
    sync([".cache"]);
    rmSync(box.path("list.txt"));
    const r = sync(null, null);
    expect(r.status).toBe(0);
    expect(exclusions()).toEqual([join(home, ".cache")]);
    expect(existsSync(box.path("state"))).toBe(true);
  });
});
