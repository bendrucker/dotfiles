import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, sandbox } from "#harness";
import type { Sandbox } from "#harness";

const script = join(repoRoot, "bin", "agent-signing-agent");

let box: Sandbox;

beforeEach(() => {
  box = sandbox("agent-signing-agent");
  // Binds the socket named after -a, as ssh-agent -D does, and stays up.
  box.stub(
    "ssh-agent",
    `exec "${process.execPath}" -e 'Bun.listen({ unix: process.argv[1], socket: { data() {} } }); setInterval(() => {}, 1 << 30)' "$3"`,
  );
  box.stub("security", 'echo "$*" >> "${0%/bin/*}/security.log"; echo secret');
  // Logs its arguments and what SSH_ASKPASS answers to a first prompt and to
  // the retry after a wrong passphrase.
  box.stub(
    "ssh-add",
    `first=$("$SSH_ASKPASS" "Enter passphrase for key: ")
retry=$("$SSH_ASKPASS" "Bad passphrase, try again for key: ") || retry=refused
echo "$SSH_AUTH_SOCK $SSH_ASKPASS_REQUIRE $* $first $retry" >> "\${0%/bin/*}/ssh-add.log"`,
  );
});

afterEach(() => box.remove());

function canBindSocket() {
  const probe = sandbox("agent-signing-agent-probe");
  try {
    Bun.listen({ unix: probe.path("s"), socket: { data() { /* Only the bind is probed. */ } } }).stop(true);
    return true;
  } catch {
    return false;
  } finally {
    probe.remove();
  }
}

describe("agent-signing-agent", () => {
  test.skipIf(!process.env.CI && !canBindSocket())("loads the key into its own agent and stops with it", async () => {
    const proc = Bun.spawn([script], {
      env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.dir, XDG_STATE_HOME: box.dir },
      stdout: "ignore",
      stderr: "pipe",
    });
    const log = box.path("ssh-add.log");
    for (let i = 0; i < 100 && !existsSync(log); i++) {
      await Bun.sleep(50);
    }
    expect(box.read("ssh-add.log")).toBe(
      `${box.path("agent-signing.sock")} force -q ${box.path(".ssh/agent_signing_ed25519")} secret refused\n`,
    );
    expect(box.read("security.log")).toBe(
      `find-generic-password -s agent-signing -a ${box.path(".ssh/agent_signing_ed25519")} -w\n`,
    );
    proc.kill("SIGTERM");
    expect(await proc.exited).not.toBe(0);
  });
});
