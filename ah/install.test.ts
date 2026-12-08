import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { must, quote, repoRoot, run, sandbox, type Sandbox } from "#harness";

const installer = join(repoRoot, "ah", "install.sh");
const realGit = must(["sh", "-c", "command -v git"]).trim();

let box: Sandbox;
let home: string;
let gitConfig: string;
let pins: { AH_REV: string; JJACK_REV: string };

// Commit to the local repo standing in for name's GitHub repo, and answer the new commit.
function land(name: string, message: string): string {
  const dir = box.path("upstream", name);
  const git = (...args: string[]) =>
    must([realGit, "-C", dir, "-c", "user.name=Spec", "-c", "user.email=spec@example.test", ...args]);
  if (!existsSync(dir)) {
    box.mkdir("upstream", name);
    git("init", "--quiet", "--initial-branch=main");
    writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  }
  writeFileSync(join(dir, "README.md"), `${name} ${message}\n`);
  git("add", ".");
  git("commit", "--quiet", "--no-gpg-sign", "--message", message);
  return git("rev-parse", "HEAD").trim();
}

function install(env: Record<string, string> = {}) {
  return run([installer], {
    path: [box.bin],
    env: {
      HOME: home,
      ZDOTDIR: box.mkdir("zdotdir"),
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_SYSTEM: "/dev/null",
      ...pins,
      ...env,
    },
  });
}

const checkout = (name: string) => join(home, ".local", "share", "ah", name);
const link = () => join(home, ".local", "bin", "ah");
const head = (name: string) => must([realGit, "-C", checkout(name), "rev-parse", "HEAD"]).trim();
const calls = (name: string) => box.read(join("calls", name)).split("\n").filter(Boolean);

beforeEach(() => {
  box = sandbox("ah-install");
  home = box.mkdir("home");
  box.mkdir("calls");
  pins = { AH_REV: land("ah", "one"), JJACK_REV: land("jjack", "one") };
  // Local repos in place of GitHub, behind the rule an org that standardizes on SSH installs.
  gitConfig = box.write(
    "gitconfig",
    [
      '[url "git@github.com:"]',
      "\tinsteadOf = https://github.com/",
      ...["ah", "jjack"].flatMap((name) => [
        `[url ${JSON.stringify(box.path("upstream", name))}]`,
        `\tinsteadOf = https://github.com/david-crespo/${name}`,
      ]),
    ].join("\n"),
  );

  box.stub("uname", "echo Darwin");
  // Records whether each clone or fetch ran under git_https_env's rewrite.
  const gitCalls = quote(box.path("calls", "git"));
  box.stub(
    "git",
    [
      "for arg; do",
      '  case "$arg" in clone|fetch)',
      `    if env | grep -q '^GIT_CONFIG_VALUE_.*=git@github.com:$'; then echo "$arg https"; else echo "$arg plain"; fi >> ${gitCalls} ;;`,
      "  esac",
      "done",
      `exec ${quote(realGit)} "$@"`,
    ].join("\n"),
  );
  box.stub(
    "npm",
    [
      `echo "$PWD $*" >> ${quote(box.path("calls", "npm"))}`,
      `[ -e ${quote(box.path("npm-fails"))} ] && exit 1`,
      "rm -rf node_modules && mkdir node_modules",
    ].join("\n"),
  );
});

afterEach(() => {
  box.remove();
});

describe("ah/install.sh", () => {
  test("clones both repos at their pins, installs, and links ah", () => {
    const result = install();

    expect(result.status).toBe(0);
    expect(head("ah")).toBe(pins.AH_REV);
    expect(head("jjack")).toBe(pins.JJACK_REV);
    expect(calls("npm")).toEqual([`${checkout("ah")} ci --include=dev --no-audit --no-fund --loglevel=error`]);
    expect(box.read(join("home", ".local", "share", "ah", "ah", "node_modules", ".dotfiles-install")).trim()).toBe(
      `${pins.AH_REV} ${pins.JJACK_REV}`,
    );
    expect(readlinkSync(link())).toBe(join(checkout("ah"), "ah.ts"));
  });

  test("does nothing more on a second run", () => {
    install();
    const result = install();

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(calls("npm")).toHaveLength(1);
  });

  test("fetches a new pin over HTTPS past a rule forcing SSH, and installs again", () => {
    install();
    const next = land("ah", "two");
    const result = install({ AH_REV: next });

    expect(result.status).toBe(0);
    expect(head("ah")).toBe(next);
    expect(calls("npm")).toHaveLength(2);
    expect(calls("git")).toEqual(["clone https", "clone https", "fetch https"]);
  });

  test("moves neither checkout when one has local changes", () => {
    install();
    writeFileSync(join(checkout("ah"), "README.md"), "edited\n");
    const result = install({ AH_REV: land("ah", "two"), JJACK_REV: land("jjack", "two") });

    expect(result.status).toBe(0);
    expect(result.stderr).toContain("has local changes");
    expect(head("ah")).toBe(pins.AH_REV);
    expect(head("jjack")).toBe(pins.JJACK_REV);
    expect(calls("npm")).toHaveLength(1);
  });

  test("retries a failed npm ci on the next run and links nothing until then", () => {
    writeFileSync(box.path("npm-fails"), "");
    const failed = install();

    expect(failed.status).toBe(0);
    expect(failed.stderr).toContain("npm ci failed");
    expect(existsSync(link())).toBe(false);

    rmSync(box.path("npm-fails"));
    install();
    expect(calls("npm")).toHaveLength(2);
    expect(lstatSync(link()).isSymbolicLink()).toBe(true);
  });

  test("leaves a file it did not link in place", () => {
    box.write(join("home", ".local", "bin", "ah"), "#!/bin/sh\n");
    const result = install();

    expect(result.stderr).toContain("is not a link");
    expect(lstatSync(link()).isSymbolicLink()).toBe(false);
  });

  test("does nothing off macOS", () => {
    box.stub("uname", "echo Linux");
    const result = install();

    expect(result.status).toBe(0);
    expect(existsSync(checkout("ah"))).toBe(false);
  });
});
