import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Json, JsonObject } from "#json";

// Rex puts itself on PATH only inside its panes. The server runs this with a bare PATH.
const BUNDLED = join(
  homedir(),
  "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex",
);

const TERMINAL = "com.superlogical.terminal.shell";

function bin(): string {
  return Bun.which("rex", { PATH: process.env.PATH ?? "" }) ?? BUNDLED;
}

async function rex(args: string[]): Promise<string> {
  const child = Bun.spawn([bin(), ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(`rex ${args[0]} exited ${code}: ${stderr.trim()}`);
  }
  return stdout;
}

async function call(session: string, method: string, args: JsonObject): Promise<Json> {
  let stdout: string;
  try {
    stdout = await rex(["api", "call", "-s", session, method, JSON.stringify(args)]);
  } catch (error) {
    throw new Error(`${method}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  return stdout.trim() === "" ? {} : JSON.parse(stdout);
}

// Returns when the block reports or clears a program status, or at `timeout` seconds.
const WAIT_STATUS = `rex.wait("block_event", function(ev)
  return ev.block_id == rex.args.block
    and (ev.name == "program_status_changed" or ev.name == "program_status_removed")
end, rex.args.timeout)`;

export class Client {
  // A status change can land between reading the state and waiting for the
  // next one. A wait gives up after `recheckMs`, and the caller reads again.
  constructor(
    readonly session: string,
    private readonly recheckMs = 5000,
  ) {}

  // A blocked agent shows a permission prompt, which the Enter would answer.
  async unblocked(block: string, timeoutMs: number): Promise<void> {
    const started = Date.now();
    for (;;) {
      let state: string;
      try {
        state = await this.programState(block);
      } catch {
        return;
      }
      if (state !== "blocked") {
        return;
      }
      const left = timeoutMs - (Date.now() - started);
      if (left <= 0) {
        throw new Error("the agent is waiting on a permission prompt. Answer it, then try again.");
      }
      await this.statusChange(block, left);
    }
  }

  // Waits up to `limitMs` for the block's program to report a status.
  async statusChange(block: string, limitMs = Infinity): Promise<void> {
    const ms = Math.min(limitMs, this.recheckMs);
    try {
      await rex(["do", "-s", this.session, "-e", WAIT_STATUS, `block=${block}`, `timeout=${ms / 1000}`]);
    } catch {
      await Bun.sleep(ms);
    }
  }

  // A paste goes through the agent's bracketed paste mode. Its newlines don't
  // submit the prompt. The pause lets the paste settle before Enter.
  async submit(block: string, text: string, timeoutMs = Infinity): Promise<void> {
    await this.unblocked(block, timeoutMs);
    await call(this.session, "block.event", { block_id: block, event: { type: "paste", payload: { text } } });
    await Bun.sleep(400);
    await this.unblocked(block, timeoutMs);
    await rex(["send-key", "-s", this.session, "-b", block, "enter"]);
  }

  // Every block the server has, in any session.
  async blocks(): Promise<Set<string>> {
    const out = await rex(["block", "ls", "--all", "--quiet", "--short=false"]);
    return new Set(out.split("\n").map((line) => line.trim()).filter((line) => line !== ""));
  }

  async focus(block: string): Promise<void> {
    await rex(["focus", "-s", this.session, block]);
  }

  // Rex gives ratio to the anchor, so the agent keeps a quarter and the review takes the right three-quarters.
  async newSplit(anchor: string, cwd: string, command: string[]): Promise<string> {
    const created = z.object({ block_ids: z.array(z.string()).min(1) }).parse(
      await call(this.session, "session.new_split", {
        anchor_id: anchor,
        direction: "horizontal",
        side: "after",
        ratio: 0.25,
        focus: false,
        layout: { block: { flavor: TERMINAL, label: "Review", options: { cwd, command } } },
      }),
    );
    return created.block_ids[0];
  }

  // A pane closed by hand is already gone, which is the outcome asked for.
  async closeBlock(block: string): Promise<void> {
    try {
      await call(this.session, "block.close", { block_id: block });
    } catch (error) {
      if (!(error instanceof Error && error.message.includes("not_found"))) {
        throw error;
      }
    }
  }

  // The state of the record the program itself reports. Claude Code's
  // subagents report their own records, each with an id.
  async programState(block: string): Promise<string> {
    const status = z
      .object({ records: z.array(z.object({ id: z.string().optional(), state: z.string() })).nullish() })
      .parse(JSON.parse(await rex(["block", "call", "-s", this.session, "-b", block, "program_status"])));
    return status.records?.find((r) => r.id === undefined)?.state ?? "none";
  }
}
