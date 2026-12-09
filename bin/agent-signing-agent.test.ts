import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, sandbox, type Sandbox } from "#harness";

const script = join(repoRoot, "bin", "agent-signing-agent");

let box: Sandbox;

beforeEach(() => {
  box = sandbox("agent-signing-agent");
  // Binds the socket named after -a, as ssh-agent -D does, and stays up.
  box.stub(
    "ssh-agent",
    `exec "${process.execPath}" -e 'Bun.listen({ unix: process.argv[1], socket: { data() {} } }); setInterval(() => {}, 1 << 30)' "$3"`,
  );
  box.stub("ssh-add", 'echo "$SSH_AUTH_SOCK $*" >> "${0%/bin/*}/ssh-add.log"');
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
    for (let i = 0; i < 100 && !existsSync(log); i++) await Bun.sleep(50);
    expect(box.read("ssh-add.log")).toBe(
      `${box.path("agent-signing.sock")} -q --apple-use-keychain ${box.path(".ssh/agent_signing_ed25519")}\n`,
    );
    proc.kill("SIGTERM");
    expect(await proc.exited).not.toBe(0);
  });
});
