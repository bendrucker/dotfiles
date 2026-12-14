import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { run, sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { agentGitConfigFile, gitConfigEnv } from "./git-config-env";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("git-config-env");
});

afterEach(() => {
  box.remove();
});

describe("agentGitConfigFile", () => {
  test.each([
    { env: { HOME: "/h" }, file: "/h/.config/git/config.agent" },
    { env: { HOME: "/h", XDG_CONFIG_HOME: "/x" }, file: "/x/git/config.agent" },
  ])("$file", ({ env, file }) => {
    expect(agentGitConfigFile(env)).toBe(file);
  });
});

describe("gitConfigEnv", () => {
  test("gives git every entry, repeated keys included, at command scope", () => {
    box.write(
      "config.agent",
      '# comment\n[committer]\n  email = me+studio@example.com\n[gpg "ssh"]\n  program = git-agent-sign\n[url "https://github.com/"]\n  insteadOf = git@github.com:\n  insteadOf = ssh://git@github.com/\n',
    );
    const env = gitConfigEnv(box.path("config.agent"));
    run(["git", "init", "-q", box.mkdir("repo")]);
    const r = run(["git", "config", "--show-scope", "--get-regexp", String.raw`^(committer|gpg|url)\.`], {
      cwd: box.path("repo"),
      env: { HOME: box.dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", ...env },
    });
    expect(r.stdout).toMatchInlineSnapshot(`
      "command	committer.email me+studio@example.com
      command	gpg.ssh.program git-agent-sign
      command	url.https://github.com/.insteadof git@github.com:
      command	url.https://github.com/.insteadof ssh://git@github.com/
      "
    `);
  });

  test("gives nothing for a missing file", () => {
    expect(gitConfigEnv(box.path("absent"))).toEqual({});
  });
});
