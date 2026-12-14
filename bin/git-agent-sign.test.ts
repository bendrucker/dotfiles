import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { repoRoot, run, sandbox } from "#harness";
import type { Sandbox } from "#harness";

const script = join(repoRoot, "bin", "git-agent-sign");

let box: Sandbox;

beforeEach(() => {
  box = sandbox("git-agent-sign");
  box.stub("ssh-keygen", 'echo "$SSH_AUTH_SOCK $*"');
});

afterEach(() => box.remove());

function canBindSocket() {
  const probe = sandbox("git-agent-sign-probe");
  try {
    Bun.listen({ unix: probe.path("s"), socket: { data() { /* Only the bind is probed. */ } } }).stop(true);
    return true;
  } catch {
    return false;
  } finally {
    probe.remove();
  }
}

function sign() {
  return run([script, "-Y", "sign", "-n", "git"], {
    path: [box.bin],
    env: { HOME: box.dir, XDG_STATE_HOME: box.dir, SSH_AUTH_SOCK: "/inherited.sock" },
  });
}

describe("git-agent-sign", () => {
  test.skipIf(!process.env.CI && !canBindSocket())("signs through the agent signing socket when it exists", () => {
    const listener = Bun.listen({ unix: box.path("agent-signing.sock"), socket: { data() { /* Only the path is used. */ } } });
    try {
      expect(sign().stdout.trim()).toBe(`${box.path("agent-signing.sock")} -Y sign -n git`);
    } finally {
      listener.stop(true);
    }
  });

  test("keeps the inherited agent without the socket", () => {
    expect(sign().stdout.trim()).toBe("/inherited.sock -Y sign -n git");
  });
});
