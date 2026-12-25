import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { quote, repoRoot, run, sandbox } from "#harness";
import type { Run, RunOptions, Sandbox } from "#harness";

const label = join(repoRoot, "scripts", "label");
const ESC = "\u001b";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("label");
});

afterEach(() => {
  box.remove();
});

function labelled(args: string[], options: RunOptions = {}): Run {
  return run(["zsh", "-f", label, ...args], { cwd: box.dir, ...options });
}

function sh(name: string, script: string, options: RunOptions = {}): Run {
  return labelled([name, "sh", "-c", script], options);
}

describe("label", () => {
  test("names every line of both streams in the order written and keeps the status", () => {
    const r = sh("demo", "echo out; echo err >&2; echo; printf 'no newline'; exit 3");
    expect(r.status).toBe(3);
    expect(r.stderr).toBe("");
    expect(r.stdout).toMatchInlineSnapshot(`
      "[demo] out
      [demo] err
      [demo]
      [demo] no newline
      "
    `);
  });

  test.each<{ name: string; line: string; expected: string }>([
    { name: "a task label", line: "[theme:sync] done", expected: "[theme:sync] done" },
    { name: "a label with a space", line: "[brew bundle] done", expected: "[brew bundle] done" },
    { name: "a label mise coloured", line: `${ESC}[36m[rex:reload]${ESC}[0m done`, expected: `${ESC}[36m[rex:reload]${ESC}[0m done` },
    { name: "a label alone on its line", line: "[theme:sync]", expected: "[theme:sync]" },
    { name: "a prompt's choices", line: "[Y/n] go on?", expected: "[outer] [Y/n] go on?" },
    { name: "a progress count", line: "[1/5] building", expected: "[outer] [1/5] building" },
    { name: "a bracket later in the line", line: "see [docs] here", expected: "[outer] see [docs] here" },
  ])("passes through or names $name", ({ line, expected }) => {
    const r = labelled(["outer", "printf", String.raw`%s\n`, line]);
    expect(r.stdout).toBe(`${expected}\n`);
  });

  test("the innermost label wins", () => {
    const inner = `zsh -f ${quote(label)} inner:install sh -c 'echo b; echo c >&2'`;
    const r = sh("outer", `echo a; ${inner}; echo d`);
    expect(r.stdout).toBe("[outer] a\n[inner:install] b\n[inner:install] c\n[outer] d\n");
  });

  test("passes multibyte text through untouched", () => {
    const r = sh("demo", String.raw`printf 'caf\303\251 \342\234\223\n'`);
    expect(r.stdout).toBe("[demo] café ✓\n");
  });

  describe("$DOTFILES_STEP_FAILURES", () => {
    function failing(script: string, name = "step"): string {
      const failures = box.write("failures", "");
      sh(name, script, { env: { DOTFILES_STEP_FAILURES: failures } });
      return box.read("failures");
    }

    test.each<{ name: string; output: string[]; cause: string }>([
      { name: "the last line naming an error", output: ["Error: a", "Error: b", "c failed!", "d"], cause: "Error: b" },
      { name: "git's fatal", output: ["fatal: bad object", "exit"], cause: "fatal: bad object" },
      { name: "a line that hints at one otherwise", output: ["a", "b: Permission denied", "c"], cause: "b: Permission denied" },
      { name: "the last line when nothing says", output: ["a", "b"], cause: "b" },
      {
        name: "not the lines mise ends every failure with",
        output: ["mise ERROR no such tool", "mise ERROR Version: 1", "mise ERROR Run with --verbose for more"],
        cause: "mise ERROR no such tool",
      },
    ])("records $name", ({ output, cause }) => {
      expect(failing(`printf '%s\\n' ${output.map(quote).join(" ")}; exit 4`)).toBe(`step\t4\t${cause}\n`);
    });

    test("records nothing for a command that succeeds", () => {
      expect(failing("echo 'Error: survived'")).toBe("");
    });

    test("keeps the record of the label inside it", () => {
      const inner = `zsh -f ${quote(label)} inner:install sh -c 'echo fatal: inner; exit 2'`;
      expect(failing(`${inner} || { echo 'Error: outer'; exit 1; }`, "outer")).toBe("inner:install\t2\tfatal: inner\n");
    });

    test("adds to a record an earlier step left", () => {
      const failures = box.write("failures", "earlier\t1\told\n");
      sh("later", "echo new; exit 5", { env: { DOTFILES_STEP_FAILURES: failures } });
      expect(box.read("failures")).toBe("earlier\t1\told\nlater\t5\tnew\n");
    });
  });

  test("a line the command marks renames the lines after it", () => {
    const r = sh("dotfiles-migrate", String.raw`echo before; printf "%sas migrate:remove-thing\n" "$DOTFILES_LABEL_MARK"; echo after`);
    expect(r.stdout).toBe("[dotfiles-migrate] before\n[migrate:remove-thing] after\n");
  });

  test("a mark is only read from the command it was handed to", () => {
    const r = sh("demo", String.raw`printf "\036label-1 exit 0\nafter\n"; exit 6`);
    expect(r.status).toBe(6);
    expect(r.stdout).toEndWith("[demo] after\n");
  });

  test("does not wait on a child the command left holding its output", () => {
    const started = performance.now();
    const r = sh("demo", "sleep 20 & echo started");
    expect(r.stdout).toBe("[demo] started\n");
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test("reports a command that was killed as failed", () => {
    const r = sh("demo", "echo before; kill -9 $$");
    expect(r.status).toBe(137);
    expect(r.stdout).toBe("[demo] before\n");
  });

  test("reports a command that does not exist", () => {
    const r = labelled(["demo", "no-such-command-anywhere"]);
    expect(r.status).toBe(127);
    expect(r.stdout).toStartWith("[demo] ");
    expect(r.stdout).toContain("no-such-command-anywhere");
  });

  describe("--task", () => {
    test("takes the name mise gave the task", () => {
      const r = labelled(["--task", "sh", "-o", "errexit", "-c", "echo one; false; echo two"], {
        env: { MISE_TASK_NAME: "aws:install" },
      });
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("[aws:install] one\n");
    });

    test("runs a hook, which has no task name, as it is", () => {
      const r = labelled(["--task", "sh", "-c", "echo out; echo err >&2; exit 3"], { env: { MISE_TASK_NAME: undefined } });
      expect(r).toEqual({ status: 3, stdout: "out\n", stderr: "err\n" });
    });
  });

  test.each<{ name: string; args: string[] }>([
    { name: "no command", args: ["demo"] },
    { name: "no name", args: [] },
    { name: "an empty name", args: ["", "true"] },
  ])("rejects $name", ({ args }) => {
    const r = labelled(args);
    expect(r.status).toBe(2);
    expect(r.stderr).toStartWith("usage: label ");
  });

  describe("on a terminal", () => {
    async function onTerminal(script: string, answer: string, env: Record<string, string> = {}) {
      let seen = "";
      const child = Bun.spawn(["zsh", "-f", label, "demo", "sh", "-c", script], {
        cwd: box.dir,
        env: { ...process.env, ...env },
        terminal: {
          cols: 80,
          rows: 24,
          data(_, data) {
            seen += new TextDecoder().decode(data);
          },
        },
      });
      await Bun.sleep(1000);
      const beforeAnswer = seen;
      child.terminal?.write(answer);
      const status = await child.exited;
      return { status, beforeAnswer, seen };
    }

    const prompt = "[ -t 0 ] && echo stdin is a terminal; printf 'Proceed? [Y/n] '; read answer; echo \"answered $answer\"";

    test("the command keeps the terminal on stdin, and a prompt shows before its newline", async () => {
      const r = await onTerminal(prompt, "y\n", { NO_COLOR: "1" });
      expect(r.status).toBe(0);
      expect(r.beforeAnswer).toBe("[demo] stdin is a terminal\r\n[demo] Proceed? [Y/n] ");
      expect(r.seen).toBe("[demo] stdin is a terminal\r\n[demo] Proceed? [Y/n] y\r\nanswered y\r\n");
    });

    test.each<{ name: string; script: string; seen: string }>([
      {
        name: "a line that pauses",
        script: "printf 'Working'; sleep 0.4; printf ' still'; sleep 0.4; echo ' done'; echo next",
        seen: "[demo] Working still done\r\n[demo] next\r\n",
      },
      {
        name: "a command that ends mid-line",
        script: "printf 'no newline'; sleep 0.4",
        seen: "[demo] no newline\r\n",
      },
    ])("names $name once", async ({ script, seen }) => {
      const r = await onTerminal(script, "", { NO_COLOR: "1" });
      expect(r.seen).toBe(seen);
    });

    test("colours the label and leaves the line alone", async () => {
      const r = await onTerminal("echo plain; echo '[inner:install] named'", "", { NO_COLOR: "" });
      expect(r.seen).toBe(`${ESC}[36m[demo]${ESC}[0m plain\r\n${ESC}[36m[inner:install]${ESC}[0m named\r\n`);
    });
  });
});
