import type { Agent, Pane } from "./sessions";

export function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: "cf37276a",
    sessionId: "cf37276a-0794-4a4e-b841-b970e2645a07",
    name: "fix-thing",
    cwd: "/home/u/src/repo",
    kind: "background",
    state: "working",
    status: "busy",
    ...overrides,
  };
}

export function makePane(overrides: Partial<Pane> = {}): Pane {
  return { session: "session:a", label: "Work", window: "window:a", block: "block:a", ...overrides };
}
