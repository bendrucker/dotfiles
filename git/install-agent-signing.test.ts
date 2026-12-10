import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, run, sandbox, type Sandbox } from "#harness";

const script = join(repoRoot, "git", "install-agent-signing");
const key = "ssh-ed25519 AAAAagent";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("install-agent-signing");
  box.write("gitconfig", "[user]\n  email = me@example.com\n[dotfiles]\n  agentTag = studio\n");
  box.stub("scutil", "echo Studio");
  box.write("glab-emails.json", '[{"email":"me+studio@example.com","confirmed_at":"2026-01-01"}]');
  box.stub(
    "glab",
    `case "$1" in
  auth) exit "\${GLAB_AUTH:-0}" ;;
  api) cat "\${0%/bin/*}/glab-emails.json" ;;
  *) echo "$GITLAB_HOST $* $(cat)" >> "\${0%/bin/*}/glab.log"; exit "\${GLAB_STATUS:-0}" ;;
esac`,
  );
  box.stub(
    "gh",
    `case "$1" in
  api) printf '%s\\n' "\${GH_EMAILS:-me+studio@example.com}" ;;
  *) echo "$* $(cat)" >> "\${0%/bin/*}/gh.log"; exit "\${GH_STATUS:-0}" ;;
esac`,
  );
  // Writes the key pair at the path after -f, logs the comment after -C, and
  // keeps the passphrase after -N for ssh-add to check.
  box.stub(
    "ssh-keygen",
    `while [ $# -gt 0 ]; do case "$1" in -f) f="$2"; shift ;; -C) c="$2"; shift ;; -N) n="$2"; shift ;; esac; shift; done
echo "PRIVATE KEY" > "$f"; echo "${key} $c" > "$f.pub"; echo "$c" >> "\${0%/bin/*}/keygen.log"; echo "$n" > "\${0%/bin/*}/passphrase"`,
  );
  // Keeps the one stored password in a file. SECURITY_REFUSE drops the store
  // as a refusing keychain would, and SECURITY_FIND_STATUS makes every lookup
  // exit as a locked keychain does.
  box.stub(
    "security",
    `dir="\${0%/bin/*}"
case "$1" in
  -i) read -r line; echo "$line" >> "$dir/security.log"; [ -n "$SECURITY_REFUSE" ] || echo "\${line##* -w }" > "$dir/keychain" ;;
  find-generic-password)
    [ -z "$SECURITY_FIND_STATUS" ] || exit "$SECURITY_FIND_STATUS"
    [ -f "$dir/keychain" ] || exit 44
    case "$*" in *" -w") cat "$dir/keychain" ;; esac ;;
esac`,
  );
});

afterEach(() => box.remove());

function install(env: Record<string, string> = {}) {
  return run([script], {
    path: [box.bin],
    env: {
      HOME: box.dir,
      XDG_CONFIG_HOME: box.path("config"),
      XDG_STATE_HOME: box.path("state"),
      CLAUDE_REPO_HOME: box.path("no-claude-repo"),
      GIT_CONFIG_GLOBAL: box.path("gitconfig"),
      ...env,
    },
  });
}

const fragment = "config/claude/settings.d/git-agent.json";

// Reads the values a GIT_CONFIG_* env gives a key, the way git itself does.
function agent(name: string) {
  const { env } = JSON.parse(box.read(fragment));
  return run(["git", "config", "--get-all", name], { env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", ...env } }).stdout.trim();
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
    expect(agent("url.https://gitlab.com/.insteadOf")).toBe("git@gitlab.com:\nssh://git@gitlab.com/");
    expect(box.read("keygen.log")).toBe("studio\n");
    expect(box.read("passphrase").trim()).toHaveLength(43);
    const passphrase = box.read("passphrase").trim();
    expect(box.read("keychain").trim()).toBe(passphrase);
    expect(box.read("security.log")).toBe(
      `add-generic-password -U -s agent-signing -a "${box.path(".ssh/agent_signing_ed25519")}" -l "Agent signing key" -w ${passphrase}\n`,
    );
    expect(box.read("config/git/allowed_signers")).toBe(`me+studio@example.com ${key}\n`);
    expect(box.read("gh.log")).toBe(`ssh-key add - --type signing --title Git Signing (Studio, studio) ${key}\n`);
    expect(box.read("glab.log")).toBe(
      `gitlab.com ssh-key add --title Git Signing (Studio, studio) --usage-type signing ${key}\n`,
    );
  });

  test("hands the entries to a Claude Code session as GIT_CONFIG_* without an include", () => {
    install();
    const { env } = JSON.parse(box.read("config/claude/settings.d/git-agent.json"));
    expect(Object.values(env)).not.toContain("include.path");
    run(["git", "init", "-q", box.mkdir("repo")]);
    const r = run(["git", "config", "--show-scope", "--get-regexp", String.raw`^(committer|user|commit|tag|gpg|url)\.`], {
      cwd: box.path("repo"),
      env: { HOME: box.dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", ...env },
    });
    expect(r.stdout).toMatchInlineSnapshot(`
      "command	committer.email me+studio@example.com
      command	user.signingkey key::ssh-ed25519 AAAAagent
      command	commit.gpgsign true
      command	tag.gpgsign true
      command	gpg.ssh.program git-agent-sign
      command	url.https://github.com/.insteadof git@github.com:
      command	url.https://github.com/.insteadof ssh://git@github.com/
      command	url.https://gitlab.com/.insteadof git@gitlab.com:
      command	url.https://gitlab.com/.insteadof ssh://git@gitlab.com/
      "
    `);
  });

  test("regenerates the Claude Code local settings with the agent env", () => {
    box.mkdir("claude-repo/user");
    install({ CLAUDE_REPO_HOME: box.path("claude-repo") });
    const local = JSON.parse(box.read("state/claude/local-settings.json"));
    expect(local.env.GIT_CONFIG_KEY_0).toBe("committer.email");
    expect(local.env.GIT_CONFIG_VALUE_0).toBe("me+studio@example.com");
  });

  test("keeps the key and registers it once across runs", () => {
    install();
    install();
    expect(box.read("keygen.log")).toBe("studio\n");
    expect(box.read("gh.log").split("\n").filter(Boolean)).toHaveLength(1);
    expect(box.read("glab.log").split("\n").filter(Boolean)).toHaveLength(1);
    expect(box.read("config/git/allowed_signers")).toBe(`me+studio@example.com ${key}\n`);
  });

  test("replaces a key whose passphrase is not in the keychain", () => {
    install();
    rmSync(box.path("keychain"));
    const r = install();
    expect(r.status).toBe(0);
    expect(r.stderr.trim()).toBe("The agent signing key has no passphrase in the keychain; replacing it");
    expect(box.read("keygen.log")).toBe("studio\nstudio\n");
    expect(box.read("keychain").trim()).toBe(box.read("passphrase").trim());
  });

  test("keeps the key when the keychain cannot be read", () => {
    install();
    const r = install({ SECURITY_FIND_STATUS: "36" });
    expect(r.status).toBe(0);
    expect(box.read("keygen.log")).toBe("studio\n");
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

  test("removes the key it made when the keychain refuses the passphrase", () => {
    const r = install({ SECURITY_REFUSE: "1" });
    expect(r.status).toBe(0);
    expect(r.stderr.trim()).toBe("Could not store the agent signing passphrase in the keychain; skipping agent signing setup");
    expect(existsSync(box.path(".ssh/agent_signing_ed25519"))).toBe(false);
    expect(existsSync(box.path(".ssh/agent_signing_ed25519.pub"))).toBe(false);
    expect(existsSync(box.path(fragment))).toBe(false);
  });

  test("prints the commands to run when GitHub refuses the key", () => {
    const r = install({ GH_STATUS: "1" });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("gh auth refresh -h github.com -s admin:ssh_signing_key");
    expect(r.stderr).toContain(`echo '${key}' | gh ssh-key add - --type signing`);
  });

  test("names the address GitLab has not confirmed", () => {
    box.write("glab-emails.json", '[{"email":"me+studio@example.com","confirmed_at":null}]');
    const r = install();
    expect(r.stderr).toContain("until GitLab confirms me+studio@example.com");
  });

  test("prints the command to run when GitLab refuses the key", () => {
    const r = install({ GLAB_STATUS: "1" });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(`echo '${key}' | GITLAB_HOST=gitlab.com glab ssh-key add`);
  });

  test("skips GitLab when glab is not signed in to gitlab.com", () => {
    const r = install({ GLAB_AUTH: "1" });
    expect(r.stderr).toBe("");
    expect(existsSync(box.path("glab.log"))).toBe(false);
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
    expect(existsSync(box.path(fragment))).toBe(false);
  });
});
