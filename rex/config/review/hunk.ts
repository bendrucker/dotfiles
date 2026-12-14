import { realpathSync } from "node:fs";
import { z } from "zod";
import { AGENT_AUTHOR } from "./reviewer";
import type { Comment, Comments, Reviewer, Target } from "./reviewer";

const Sessions = z.object({
  sessions: z.array(z.object({ sessionId: z.string(), pid: z.number().nullish(), cwd: z.string(), launchedAt: z.string() })),
});

const EXTENSION = new URL("./hunk-extension.ts", import.meta.url).pathname;

const Range = z.tuple([z.number(), z.number()]);

const Note = z.object({
  noteId: z.string(),
  parentId: z.string().nullish(),
  source: z.string(),
  filePath: z.string().nullish(),
  oldRange: Range.nullish(),
  newRange: Range.nullish(),
  body: z.string(),
  author: z.string().nullish(),
  createdAt: z.string().nullish(),
  updatedAt: z.string().nullish(),
});

const Notes = z.object({ comments: z.array(Note) });

const Review = z.object({
  review: z.object({ files: z.array(z.object({ path: z.string(), patch: z.string().nullish() })) }),
});

async function hunk(args: string[], cwd: string): Promise<string> {
  const child = Bun.spawn(["hunk", ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(`hunk ${args.slice(0, 3).join(" ")} exited ${code}: ${stderr.trim()}`);
  }
  return stdout;
}

// Notes live in the Hunk window, so the session must still be open. `run`
// launches Hunk in the review's directory, which the daemon reports resolved.
// Another window can be open there, so `run` matches its own by pid.
async function session({ cwd, pid }: Target, known?: string, strict = false): Promise<string> {
  const { sessions } = Sessions.parse(JSON.parse(await hunk(["session", "list", "--json"], cwd)));
  if (pid !== undefined) {
    const own = sessions.find((s) => s.pid === pid);
    if (own === undefined) {
      throw new Error(`Hunk process ${pid} has no open session`);
    }
    return own.sessionId;
  }
  if (known !== undefined && sessions.some((s) => s.sessionId === known)) {
    return known;
  }
  if (known !== undefined && strict) {
    throw new Error(`Hunk session ${known} is closed`);
  }
  const dir = realpathSync(cwd);
  const open = sessions.filter((s) => s.cwd === dir).toSorted((a, b) => b.launchedAt.localeCompare(a.launchedAt))[0];
  if (open === undefined) {
    throw new Error(`no open Hunk window in ${cwd}`);
  }
  return open.sessionId;
}

function sideOf(note: z.infer<typeof Note>): Comment["side"] {
  if (note.newRange) {
    return "new";
  }
  return note.oldRange ? "old" : undefined;
}

function normalize(note: z.infer<typeof Note>): Comment {
  const range = note.newRange ?? note.oldRange;
  return {
    id: note.noteId,
    author: note.author ?? note.source,
    parentId: note.parentId ?? undefined,
    path: note.filePath ?? undefined,
    startLine: range?.[0],
    endLine: range?.[1],
    side: sideOf(note),
    body: note.body,
    version: note.updatedAt ?? note.createdAt ?? undefined,
  };
}

export const reviewer: Reviewer = {
  ephemeral: true,

  command({ base }) {
    const target = base === undefined ? [] : [base];
    return ["hunk", "diff", ...target, "--watch", "--agent-notes", "--extension", EXTENSION];
  },

  async flush() {
    // Hunk keeps a note in the window from the moment it is saved.
  },

  // The user's notes and the agent's replies. Other agents' notes are skipped.
  async comments(target, known, strict): Promise<Comments> {
    const id = await session(target, known, strict);
    const raw: unknown = JSON.parse(await hunk(["session", "comment", "list", id, "--type", "all", "--json"], target.cwd));
    const notes = Notes.parse(raw).comments.filter((n) => n.source === "user" || n.author === AGENT_AUTHOR);
    return { session: id, comments: notes.map(normalize) };
  },

  async patches({ cwd }, id) {
    const { review } = Review.parse(JSON.parse(await hunk(["session", "review", id, "--include-patch", "--json"], cwd)));
    return Object.fromEntries(review.files.flatMap((f) => (f.patch ? [[f.path, f.patch]] : [])));
  },

  async reload() {
    // `--watch` reloads the diff, and a reply shows up as soon as it is added.
  },

  async reply({ cwd }, id, comment, text) {
    await hunk(
      ["session", "comment", "add", id, "--reply-to", comment.id, "--summary", text, "--author", AGENT_AUTHOR],
      cwd,
    );
  },
};
