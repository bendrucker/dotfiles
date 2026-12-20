import { onTestFinished } from "bun:test";

// The values each variable held before the running test first set it, restored
// together when it finishes so a later call can't put back a value an earlier
// one wrote.
const saved = new Map<string, string | undefined>();

/**
 * Set environment variables until the running test finishes, from the test
 * itself or a beforeEach. An undefined value unsets the variable: assigning
 * undefined to process.env stores the string "undefined".
 */
export function setEnv(variables: Record<string, string | undefined>): void {
  if (saved.size === 0) {
    onTestFinished(restore);
  }
  for (const [name, value] of Object.entries(variables)) {
    if (!saved.has(name)) {
      saved.set(name, process.env[name]);
    }
    assign(name, value);
  }
}

function restore(): void {
  for (const [name, value] of saved) {
    assign(name, value);
  }
  saved.clear();
}

function assign(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}
