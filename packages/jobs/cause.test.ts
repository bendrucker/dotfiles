import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { causeFingerprint, causeOf, distinctiveLine, normalizeVolatile } from "#jobs/cause";

const ESC = "\u001b";

let home: string | undefined;

beforeEach(() => {
  home = process.env.HOME;
  process.env.HOME = "/Users/someone";
});

afterEach(() => {
  if (home === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = home;
  }
});

// A herdr plugin sync narrating a clean tally partway through an install that
// went on to die in a topic installer, trimmed from the run this was filed
// against.
const INSTALL_RUN = [
  "-- prune --",
  "pruned 0 plugin(s)",
  "",
  "summary: 10 present, 0 installed, 0 failed, 10 desired total",
  "lock unchanged -> /Users/ben/.dotfiles/herdr/plugins.lock",
  "\u2192 chmouel/gh-news @ v0.18.0",
  "[news]: already up to date",
  "./activitywatch/install.sh: line 68: /Users/ben/.dotfiles/macos/lib/launch-agent.sh: No such file or directory",
].join("\n");

describe("distinctiveLine", () => {
  test("takes the line that reports a failure", () => {
    const output = ["Fetching origin", "fatal: could not read Username", "exit 128"].join("\n");
    expect(distinctiveLine(output)).toBe("fatal: could not read Username");
  });

  test("takes the last line that reports a failure", () => {
    expect(distinctiveLine(INSTALL_RUN)).toBe(
      "./activitywatch/install.sh: line 68: /Users/ben/.dotfiles/macos/lib/launch-agent.sh: No such file or directory",
    );
  });

  // "0 failed" is the vocabulary without the event.
  test("does not read a tally of nothing gone wrong as a failure", () => {
    const output = ["compiling", "summary: 1 updated, 0 pinned, 0 failed"].join("\n");
    expect(distinctiveLine(output)).toBe("summary: 1 updated, 0 pinned, 0 failed");
    expect(distinctiveLine(`error: bad object\n${output}`)).toBe("error: bad object");
  });

  test("skips a gum line that scripts/label named, as it does a bare one", () => {
    const output = ["[brew bundle] Error: no bottle", "[migrate:remove-thing] WARN cannot remove ~/Applications/Thing.app"];
    expect(distinctiveLine(output.join("\n"))).toBe("[brew bundle] Error: no bottle");
  });

  test.each<{ name: string; output: string[]; line: string }>([
    { name: "a diagnosis", output: ["fatal: bad object", "[install] mise failed with exit 1: fatal: bad object"], line: "fatal: bad object" },
    { name: "a last line that says nothing", output: ["linking", "[install] link failed with exit 1: linking"], line: "linking" },
  ])("reads $name past the line scripts/install closes a failed run with", ({ output, line }) => {
    expect(distinctiveLine(output.join("\n"))).toBe(line);
  });

  test("still reads a line reporting a zero and a real failure", () => {
    expect(distinctiveLine("0 errors, 1 failure")).toBe("0 errors, 1 failure");
  });

  // The tally and the diagnosis share one word list, so a count of nothing gone
  // wrong reads the same whichever word it is spelled with.
  test.each([
    "summary: 12 checked, 0 missing",
    "scan complete, 0 not found",
    "10 passed, 0 test failures",
    "build clean: 0 build errors",
  ])("does not read %j as a failure", (tally) => {
    expect(distinctiveLine(`error: bad object\n${tally}`)).toBe("error: bad object");
  });

  // The job's own narration says which step broke, which the job name already
  // says. Keying on it collapsed every break in a step into one to-do.
  test("skips the lines this repo's own scripts logged", () => {
    const output = ["ERRO Syncing dotfiles failed", "error: cannot lock ref"].join("\n");
    expect(distinctiveLine(output)).toBe("error: cannot lock ref");
  });

  // A child that died without a recognizable diagnosis still stopped where it
  // broke, so the end of its output is the best evidence available.
  test("falls back to the last line when nothing announces a failure", () => {
    expect(distinctiveLine("compiling\nlinking\n")).toBe("linking");
  });

  test("reads through the colour escapes a child wrote", () => {
    expect(distinctiveLine(`${ESC}[31mfatal${ESC}[0m: bad object\n`)).toBe("fatal: bad object");
  });

  test("has nothing to say about an empty log", () => {
    expect(distinctiveLine("\n \n")).toBe("");
  });
});

// Every one of these is a span that differs between two runs of one unchanged
// failure, and each is why a to-do was filed a second time for a cause already
// standing.
describe("normalizeVolatile", () => {
  test.each<{ name: string; line: string; normalized: string }>([
    {
      name: "a duration",
      line: "failed after 30012 ms",
      normalized: "failed after <duration>",
    },
    { name: "a timestamp", line: "at 2026-09-11T03:00:04Z", normalized: "at <time>" },
    {
      name: "a bare date",
      line: "since 2026-09-11 fell behind",
      normalized: "since <date> fell behind",
    },
    { name: "a git object name", line: "bad object 4f2a9c1b8e", normalized: "bad object <hex>" },
    { name: "a byte count", line: "only 4.2 MB free", normalized: "only <size> free" },
    {
      // The two machines share the tilde and nothing after the user name.
      name: "the home directory",
      line: "cannot read /Users/someone/.dotfiles/x",
      normalized: "cannot read ~/.dotfiles/x",
    },
  ])("replaces $name", ({ line, normalized }) => {
    expect(normalizeVolatile(line)).toBe(normalized);
  });
});

describe("causeFingerprint", () => {
  const resolve = "fatal: unable to access 'https://github.com/x': Could not resolve host";

  test("holds still across two runs of one unchanged failure", () => {
    const monday = `ERRO sync failed\n${resolve}, after 3012 ms\n`;
    const tuesday = `ERRO sync failed\n${resolve}, after 41 ms\n`;
    expect(causeFingerprint("dotfiles-sync", monday)).toBe(causeFingerprint("dotfiles-sync", tuesday));
  });

  test("moves when the step breaks a different way", () => {
    const resolveHost = causeFingerprint("dotfiles-sync", `${resolve}\n`);
    const lockRef = causeFingerprint("dotfiles-sync", "error: cannot lock ref 'HEAD'\n");
    expect(resolveHost).not.toBe(lockRef);
  });

  // One failed run of scripts/install, as it printed before scripts/label
  // named its lines and as it prints now.
  test.each<{ name: string; before: string[]; after: string[] }>([
    {
      name: "brew bundle",
      before: [
        "Using git",
        "Error: charles: It seems there is already an App at '/opt/homebrew/Caskroom/charles/5.2.3/Charles.app'.",
        "Upgrading charles has failed!",
        "Using zsh",
        "`brew bundle` failed! 1 Brewfile dependency failed to install",
        "mise ERROR sh exited with non-zero status: exit code 1",
        "mise ERROR Run with --verbose or MISE_VERBOSE=1 for more information",
      ],
      after: [
        "[brew bundle] Error: charles: It seems there is already an App at '/opt/homebrew/Caskroom/charles/5.2.3/Charles.app'.",
        "[brew bundle] Upgrading charles has failed!",
        "[brew bundle] `brew bundle` failed! 1 Brewfile dependency failed to install",
        "[packages] mise ERROR sh exited with non-zero status: exit code 1",
        "[packages] mise ERROR Run with --verbose or MISE_VERBOSE=1 for more information",
        "[install] brew bundle failed with exit 1: Error: charles: It seems there is already an App at '/opt/homebrew/Caskroom/charles/5.2.3/Charles.app'.",
      ],
    },
    {
      name: "a topic installer",
      before: ["[github:install] $ ./github/install.sh", "fatal: unable to access 'https://github.com/x'", "Finished in 1.20s", "[github:install] ERROR task failed"],
      after: [
        "[github:install] $ ./github/install.sh",
        "[github:install] fatal: unable to access 'https://github.com/x'",
        "[mise-bootstrap] Finished in 1.20s",
        "[github:install] ERROR task failed",
        "[install] github:install failed with exit 1: fatal: unable to access 'https://github.com/x'",
      ],
    },
    {
      name: "a step that names no failure",
      before: ["install-symlinks: submodule bat/catppuccin is not checked out"],
      after: [
        "[install-symlinks] install-symlinks: submodule bat/catppuccin is not checked out",
        "[install] install-symlinks failed with exit 1: install-symlinks: submodule bat/catppuccin is not checked out",
      ],
    },
  ])("is the same for a failed $name once its lines are labelled", ({ before, after }) => {
    expect(causeFingerprint("scripts/install", after.join("\n"))).toBe(causeFingerprint("scripts/install", before.join("\n")));
  });

  test("still separates the failed tasks of two topics", () => {
    expect(causeFingerprint("scripts/install", "[github:install] ERROR task failed\n")).not.toBe(
      causeFingerprint("scripts/install", "[terminal:install] ERROR task failed\n"),
    );
  });

  test("separates two commands that fail with the same line", () => {
    expect(causeFingerprint("scripts/install", "error: boom\n")).not.toBe(
      causeFingerprint("dotfiles-sync", "error: boom\n"),
    );
  });
});

describe("causeOf", () => {
  test("is stable for the same parts and differs for different ones", () => {
    expect(causeOf(["alpha stale"])).toBe(causeOf(["alpha stale"]));
    expect(causeOf(["alpha stale"])).not.toBe(causeOf(["beta stale"]));
  });

  test("keeps two hex fingerprints apart", () => {
    // normalizeVolatile reads any 7+ hex run as one <hex>, which collapsed every
    // caller that hands over a digest into a single cause: bin/claude-sync files
    // on the sha1 of which plugins failed, so one to-do covered all of them.
    expect(causeOf(["9f8e7d6c5b4a"])).not.toBe(causeOf(["1a2b3c4d5e6f"]));
  });
});
