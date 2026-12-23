import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, run, sandbox } from "#harness";
import type { Sandbox } from "#harness";
import { recorded, recordingStub } from "#harness/recorder";

const source = join(repoRoot, "macos", "tailgate-verify");
const team = "0A1B2C3D4E";

let box: Sandbox;
let binary: string;

beforeEach(() => {
  box = sandbox("tailgate-verify");
  binary = box.write("tailgate", "");
});

afterEach(() => {
  box.remove();
});

// A copy of the script with the team a case needs in place of the committed one.
function script(signer: string): string {
  const copy = box.write("tailgate-verify", readFileSync(source, "utf8").replace(/^team=.*$/m, `team=${signer}`));
  chmodSync(copy, 0o755);
  return copy;
}

function signedBy(signer: string): void {
  recordingStub(
    box,
    "codesign",
    `echo 'designated => anchor apple generic and identifier "dev.bendrucker.tailgate" and certificate leaf[subject.OU] = "${signer}"' >&2`,
  );
}

function verify(expected: string, options: { runsTailgate?: boolean; attested?: boolean } = {}) {
  if (options.runsTailgate) {
    box.write("config/tailgate/tailgate.hujson", "{}");
  }
  recordingStub(box, "gh", options.attested === false ? "exit 1" : "exit 0");
  return run([script(expected), binary], { path: [box.bin], env: { XDG_CONFIG_HOME: box.path("config") } });
}

function commands(): string[] {
  return recorded(box).map((call) => call[0]);
}

test("checks the release workflow's attestation on a machine that runs tailgate", () => {
  signedBy(team);

  const r = verify(team, { runsTailgate: true });

  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  expect(recorded(box).at(-1)).toEqual([
    "gh",
    "attestation",
    "verify",
    binary,
    "--repo",
    "bendrucker/tailgate",
    "--signer-workflow",
    "bendrucker/tailgate/.github/workflows/release.yml",
  ]);
});

test("fails when the attestation doesn't verify", () => {
  signedBy(team);

  expect(verify(team, { runsTailgate: true, attested: false }).status).not.toBe(0);
});

test("checks only the signature where tailgate doesn't run", () => {
  signedBy(team);

  expect(verify(team).status).toBe(0);
  expect(commands()).toEqual(["codesign"]);
});

test.each<{ name: string; signer: string; scriptTeam: string; message: string }>([
  { name: "a binary signed by another team", signer: "FFFFFFFFFF", scriptTeam: team, message: "expected" },
  { name: "an unset team", signer: team, scriptTeam: "", message: "not set" },
])("fails on $name", ({ signer, scriptTeam, message }) => {
  signedBy(signer);

  const r = verify(scriptTeam, { runsTailgate: true });

  expect(r.status).toBe(1);
  expect(r.stderr).toContain(message);
  expect(commands()).not.toContain("gh");
});
