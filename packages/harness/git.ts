import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function git(args: string[], stdin?: string): string {
  const result = Bun.spawnSync({
    cmd: ["git", ...args],
    stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} exited ${result.exitCode}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

/** An SSH key that signs fixture commits, and the allowed signers file naming it. */
export interface Signer {
  key: string;
  allowedSigners: string;
}

/** Make a signing key under `dir`. A sync accepts its commits once the clone has `trustSigner`. */
export function createSigner(dir: string): Signer {
  mkdirSync(dir, { recursive: true });
  const key = join(dir, "key");
  const made = Bun.spawnSync({ cmd: ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", key], stdout: "pipe", stderr: "pipe" });
  if (made.exitCode !== 0) {
    throw new Error(`ssh-keygen exited ${made.exitCode}: ${made.stderr.toString()}`);
  }
  const allowedSigners = join(dir, "allowed_signers");
  writeFileSync(allowedSigners, `spec@example.test ${readFileSync(`${key}.pub`, "utf8")}`);
  return { key, allowedSigners };
}

/** The `git -c` flags that make a commit carry `signer`'s signature. */
export function signingFlags(signer: Signer): string[] {
  return ["-c", "gpg.format=ssh", "-c", `user.signingkey=${signer.key}`, "-c", "commit.gpgsign=true"];
}

/** Have the repository at `repoDir` accept `signer`'s commits. */
export function trustSigner(repoDir: string, signer: Signer): void {
  git(["-C", repoDir, "config", "gpg.ssh.allowedSignersFile", signer.allowedSigners]);
}

// One fast-import data block.
function data(text: string): string {
  return `data ${Buffer.byteLength(text)}\n${text}\n`;
}

/**
 * Commit `files` onto `branch` of the repository at `gitDir`, as though a
 * clone had committed them and pushed, signed by `signer` when one is given.
 */
export function landCommit(gitDir: string, files: Record<string, string>, message: string, branch = "main", signer?: Signer): void {
  const stream = [
    `commit refs/heads/${branch}\n`,
    `committer Spec <spec@example.test> ${Math.floor(Date.now() / 1000)} +0000\n`,
    data(message),
    `from refs/heads/${branch}^0\n`,
    ...Object.entries(files).map(([path, contents]) => `M 100644 inline ${path}\n${data(contents)}`),
  ].join("");

  const result = Bun.spawnSync({
    cmd: ["git", "--git-dir", gitDir, "fast-import", "--quiet"],
    stdin: Buffer.from(stream),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git fast-import exited ${result.exitCode}: ${result.stderr.toString()}`);
  }

  // fast-import cannot sign, so the commit it made is written again with a
  // signature and the branch moved onto that.
  if (signer) {
    const ref = `refs/heads/${branch}`;
    const identity = ["-c", "user.name=Spec", "-c", "user.email=spec@example.test"];
    const signed = git(
      ["--git-dir", gitDir, ...identity, ...signingFlags(signer), "commit-tree", "-S", "-p", `${ref}~1`, "-F", "-", `${ref}^{tree}`],
      message,
    );
    git(["--git-dir", gitDir, "update-ref", ref, signed]);
  }
}
