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
  box.stub("ssh", `printf '%s\\n' \${SSH_KEX:-curve25519-sha256 sntrup761x25519-sha512@openssh.com mlkem768x25519-sha256}`);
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
    expect(agent("url.git@github.com:.pushInsteadOf")).toBe("https://github.com/");
    expect(agent("url.git@gitlab.com:.pushInsteadOf")).toBe("https://gitlab.com/");
    expect(agent("core.sshCommand")).toBe(`ssh -F ${box.path("config/git/ssh_config.agent")}`);
    const ssh = box.read("config/git/ssh_config.agent");
    expect(ssh).toContain("Host github.com gitlab.com\n  KexAlgorithms mlkem768x25519-sha256,sntrup761x25519-sha512@openssh.com\n");
    expect(ssh).toContain(`IdentityAgent ${box.path(".local/state/agent-signing.sock")}`);
    expect(ssh).toContain("Match all\nInclude ~/.ssh/config\n");
    expect(box.read("keygen.log")).toBe("studio\n");
    expect(box.read("config/git/allowed_signers")).toBe(`me+studio@example.com ${key}\n`);
    expect(box.read("gh.log")).toBe(
      ["signing", "authentication"].map((t) => `ssh-key add - --type ${t} --title Git Agent (Studio, studio) ${key}\n`).join(""),
    );
    expect(box.read("glab.log")).toBe(
      `gitlab.com ssh-key add --title Git Agent (Studio, studio) --usage-type auth_and_signing ${key}\n`,
    );
  });

  test("keeps each org identity's own address as committer in its repos", () => {
    box.write(
      "gitconfig",
      `[user]\n  name = Me\n  email = me@example.com\n[dotfiles]\n  agentTag = studio\n[include]\n  path = ${box.path("config/git/config.local")}\n`,
    );
    box.write("config/git/config.local", `[includeIf "gitdir:${box.path("work")}/"]\n  path = work.gitconfig\n`);
    box.write("config/git/work.gitconfig", "[user]\n  email = me@work.example\n");
    install();
    const committer = (cwd: string) =>
      run(["git", "var", "GIT_COMMITTER_IDENT"], {
        cwd,
        env: {
          HOME: box.dir,
          GIT_CONFIG_GLOBAL: box.path("gitconfig"),
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "include.path",
          GIT_CONFIG_VALUE_0: box.path("config/git/config.agent"),
        },
      }).stdout.split(">")[0];
    for (const dir of ["work/app", "personal/app"]) run(["git", "init", "-q", box.mkdir(dir)]);
    expect(committer(box.path("work/app"))).toEndWith("<me@work.example");
    expect(committer(box.path("personal/app"))).toEndWith("<me+studio@example.com");
    expect(box.read("config/git/allowed_signers")).toBe(`me+studio@example.com ${key}\nme@work.example ${key}\n`);
  });

  test("keeps the key and registers it once across runs", () => {
    install();
    install();
    expect(box.read("keygen.log")).toBe("studio\n");
    expect(box.read("gh.log").split("\n").filter(Boolean)).toHaveLength(2);
    expect(box.read("glab.log").split("\n").filter(Boolean)).toHaveLength(1);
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
    expect(r.stderr).toContain("gh auth refresh -h github.com -s admin:ssh_signing_key,admin:public_key");
    expect(r.stderr).toContain(`echo '${key}' | gh ssh-key add - --type authentication`);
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

  test("offers only the post-quantum exchanges ssh knows", () => {
    install({ SSH_KEX: "curve25519-sha256 sntrup761x25519-sha512@openssh.com" });
    expect(box.read("config/git/ssh_config.agent")).toContain("KexAlgorithms sntrup761x25519-sha512@openssh.com\n");
  });

  test.each<{ name: string; gitconfig: string; stderr: string; env?: Record<string, string> }>([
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
    {
      name: "when ssh has no post-quantum key exchange",
      gitconfig: "[user]\n  email = me@example.com\n[dotfiles]\n  agentTag = studio\n",
      stderr: "ssh offers no post-quantum key exchange; skipping agent signing setup",
      env: { SSH_KEX: "curve25519-sha256" },
    },
  ])("does nothing $name", ({ gitconfig, stderr, env }) => {
    box.write("gitconfig", gitconfig);
    const r = install(env);
    expect(r.status).toBe(0);
    expect(r.stderr.trim()).toBe(stderr);
    expect(existsSync(box.path(".ssh/agent_signing_ed25519"))).toBe(false);
    expect(existsSync(box.path("config/git/config.agent"))).toBe(false);
  });
});
