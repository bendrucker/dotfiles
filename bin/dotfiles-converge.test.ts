import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plan, readState } from "./dotfiles-converge";
import type { State } from "./dotfiles-converge";

const A = "a".repeat(40);
const B = "b".repeat(40);

function makeState(overrides: Partial<State> = {}): State {
  return { outcome: "current", local: A, remote: A, at: "2026-12-02T00:00:00.000Z", ...overrides };
}

describe("plan", () => {
  test.each<{ name: string; local: string; remote: string; last: State | null; action: ReturnType<typeof plan> }>([
    { name: "a checkout converged at the remote head does nothing", local: A, remote: A, last: makeState({ converged: A }), action: "skip" },
    { name: "a checkout synced to the remote head by hand converges", local: B, remote: B, last: makeState({ converged: A }), action: "converge" },
    { name: "a checkout at the remote head with no converged commit converges", local: A, remote: A, last: makeState(), action: "converge" },
    { name: "a checkout at the remote head with no record converges", local: A, remote: A, last: null, action: "converge" },
    { name: "a head that failed to converge is held after a manual sync", local: B, remote: B, last: makeState({ outcome: "failed", remote: B, converged: A }), action: "hold" },
    { name: "an unreachable remote does nothing past the converged commit", local: B, remote: "", last: makeState({ converged: A }), action: "skip" },
    { name: "an unreachable remote does nothing", local: A, remote: "", last: null, action: "skip" },
    { name: "a new head converges", local: A, remote: B, last: null, action: "converge" },
    { name: "a head that failed to converge is held", local: A, remote: B, last: makeState({ outcome: "failed", remote: B }), action: "hold" },
    { name: "a head past the one that failed converges", local: A, remote: B, last: makeState({ outcome: "failed", remote: A }), action: "converge" },
    { name: "a head the lock deferred converges on the next tick", local: A, remote: B, last: makeState({ outcome: "locked", remote: B }), action: "converge" },
    { name: "a head a dirty tree deferred converges once it is clean", local: A, remote: B, last: makeState({ outcome: "dirty", remote: B }), action: "converge" },
  ])("$name", ({ local, remote, last, action }) => {
    expect(plan(local, remote, last)).toBe(action);
  });
});

describe("readState", () => {
  test.each<{ name: string; content?: string; state: State | null }>([
    { name: "a missing record is no record", state: null },
    { name: "unparseable JSON is no record", content: "{", state: null },
    { name: "an unknown outcome is no record", content: JSON.stringify(makeState({ outcome: "current" })).replace("current", "later"), state: null },
    { name: "a written record reads back", content: JSON.stringify(makeState()), state: makeState() },
    { name: "a record with a converged commit reads back", content: JSON.stringify(makeState({ converged: B })), state: makeState({ converged: B }) },
  ])("$name", ({ content, state }) => {
    const dir = mkdtempSync(join(tmpdir(), "dotfiles-converge-"));
    try {
      const path = join(dir, "state.json");
      if (content !== undefined) {
        writeFileSync(path, content);
      }
      expect(readState(path)).toEqual(state);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
