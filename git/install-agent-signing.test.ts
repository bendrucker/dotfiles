import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, run, sandbox, type Sandbox } from "#harness";

const script = join(repoRoot, "git", "install-agent-signing");
const key = "ssh-ed25519 AAAAagent";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("install-agent-signing");
  box.write("gitconfig", "[user]\n  email = me@example.com\n[dotfiles]\n  agentTag = studio\n");
  box.stub("scutil", "echo Studio");
  box.stub(
    "gh",
    `case "$1" in
  api) printf '%s\\n' "\${GH_EMAILS:-me+studio@example.com}" ;;
  *) echo "$* $(cat)" >> "\${0%/bin/*}/gh.log"; exit "\${GH_STATUS:-0}" ;;
esac`,
  );
  // Writes the key pair at the path after -f and logs the comment after -C.
  box.stub(
    "ssh-keygen",
    `while [ $# -gt 0 ]; do case "$1" in -f) f="$2"; shift ;; -C) c="$2"; shift ;; esac; shift; done
echo "PRIVATE KEY" > "$f"; echo "${key} $c" > "$f.pub"; echo "$c" >> "\${0%/bin/*}/keygen.log"`,
  );
});

afterEach(() => box.remove());

function install(env: Record<string, string> = {}) {
  return run([script], {
    path: [box.bin],
    env: { HOME: box.dir, XDG_CONFIG_HOME: box.path("config"), GIT_CONFIG_GLOBAL: box.path("gitconfig"), ...env },
  });
}

function agent(name: string) {
  return run(["git", "config", "--file", box.path("config/git/config.agent"), "--get-all", name]).stdout.trim();
}

describe("install-agent-signing", () => {
  test("writes the agent identity, signer, and GitHub key", () => {
    const r = install();
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(agent("committer.email")).toBe("me+studio@example.com");
    expect(agent("user.signingkey")).toBe(`key::${key}`);
    expect(agent("commit.gpgsign")).toBe("true");
    expect(agent("gpg.ssh.program")).toBe("git-agent-sign");
    expect(agent("url.https://github.com/.insteadOf")).toBe("git@github.com:\nssh://git@github.com/");
    expect(box.read("keygen.log")).toBe("studio\n");
    expect(box.read("config/git/allowed_signers")).toBe(`me+studio@example.com ${key}\n`);
    expect(box.read("gh.log")).toBe(`ssh-key add - --type signing --title Git Signing (Studio, studio) ${key}\n`);
  });

  test("keeps the key and registers it once across runs", () => {
    install();
    install();
    expect(box.read("keygen.log")).toBe("studio\n");
    expect(box.read("gh.log").split("\n").filter(Boolean)).toHaveLength(1);
    expect(box.read("config/git/allowed_signers")).toBe(`me+studio@example.com ${key}\n`);
  });

  test("replaces a plus tag already in the address", () => {
    box.write("gitconfig", "[user]\n  email = me+mail@example.com\n[dotfiles]\n  agentTag = studio\n");
    install();
    expect(agent("committer.email")).toBe("me+studio@example.com");
  });

  test("names the address GitHub has not verified", () => {
    const r = install({ GH_EMAILS: "me@example.com" });
    expect(r.stderr).toContain("until GitHub verifies me+studio@example.com");
  });

  test("prints the commands to run when GitHub refuses the key", () => {
    const r = install({ GH_STATUS: "1" });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("gh auth refresh -h github.com -s admin:ssh_signing_key");
    expect(r.stderr).toContain(`echo '${key}' | gh ssh-key add`);
  });

  test.each<{ name: string; gitconfig: string; stderr: string }>([
    { name: "without an agent tag", gitconfig: "[user]\n  email = me@example.com\n", stderr: "" },
    {
      name: "with a tag outside the allowed characters",
      gitconfig: "[user]\n  email = me@example.com\n[dotfiles]\n  agentTag = Studio Mac\n",
      stderr: "dotfiles.agentTag must be lowercase letters, digits, and hyphens: Studio Mac",
    },
    {
      name: "without user.email",
      gitconfig: "[dotfiles]\n  agentTag = studio\n",
      stderr: "user.email is unset; skipping agent signing setup",
    },
  ])("does nothing $name", ({ gitconfig, stderr }) => {
    box.write("gitconfig", gitconfig);
    const r = install();
    expect(r.status).toBe(0);
    expect(r.stderr.trim()).toBe(stderr);
    expect(existsSync(box.path(".ssh/agent_signing_ed25519"))).toBe(false);
    expect(existsSync(box.path("config/git/config.agent"))).toBe(false);
  });
});
