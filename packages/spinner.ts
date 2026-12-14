import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SPIN = join(dirname(realpathSync(import.meta.path)), "..", "bin", "spin");

// Progress for work that runs in this process. spin needs a command to
// wrap and the scan runs in this process, so it wraps a poll on a sentinel this
// process removes when the scan is done. The spinner is gated on a terminal and
// on gum being installed, because gum 2 writes its frames to stderr regardless
// and an unattended run would capture them as control characters.
//
// The poll watches this process as well as the sentinel. A `finally` unwinds a
// throw but not a SIGKILL, and on the sentinel alone that leaves an sh and the
// spinner wrapped around it repainting a terminal whose owner is gone. The shell
// polled `kill -0` on the scan's pid and stopped the moment it died, however it
// died.
function startSpinner(title: string, sentinel: string): Promise<number> | undefined {
  try {
    writeFileSync(sentinel, "");
    return Bun.spawn({
      cmd: [
        SPIN,
        "--title",
        title,
        "--",
        "/bin/sh",
        "-c",
        'while [ -e "$1" ] && kill -0 "$2" 2>/dev/null; do sleep 0.2; done',
        "sh",
        sentinel,
        String(process.pid),
      ],
      env: process.env,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    }).exited;
  } catch {
    return undefined;
  }
}

export async function withSpinner<T>(title: string, scan: () => Promise<T>): Promise<T> {
  const sentinel = join(tmpdir(), `spinner.${process.pid}.spin`);
  const spinner = startSpinner(title, sentinel);
  try {
    return await scan();
  } finally {
    // Progress is the only thing at stake, so a spinner that never started
    // leaves the scan to run without one.
    rmSync(sentinel, { force: true });
    await spinner;
  }
}
