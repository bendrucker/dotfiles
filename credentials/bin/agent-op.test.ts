import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { repoRoot, run, sandbox, type Sandbox } from "#harness";

const script = join(repoRoot, "credentials", "bin", "agent-op");

let box: Sandbox;

beforeEach(() => {
  box = sandbox("agent-op");
  box.stub("op", 'echo "$OP_SERVICE_ACCOUNT_TOKEN $*"');
});

afterEach(() => box.remove());

function agentOp(env: Record<string, string | undefined> = {}) {
  return run([script, "read", "op://Agents/key/credential"], {
    path: [box.bin],
    env: { USER: "ben", OP_SERVICE_ACCOUNT_TOKEN: undefined, ...env },
  });
}

describe("agent-op", () => {
  test("runs op with the keychain token", () => {
    box.stub("security", 'echo "keychain-token"');
    expect(agentOp().stdout.trim()).toBe("keychain-token read op://Agents/key/credential");
  });

  test("keeps a token already in the environment", () => {
    box.stub("security", "exit 99");
    expect(agentOp({ OP_SERVICE_ACCOUNT_TOKEN: "env-token" }).stdout.trim()).toBe(
      "env-token read op://Agents/key/credential",
    );
  });

  test("fails without running op when the keychain has no token", () => {
    box.stub("security", "exit 44");
    const result = agentOp();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("security add-generic-password");
  });
});
