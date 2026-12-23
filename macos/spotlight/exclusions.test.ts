import { describe as group, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "#harness";
import { describe, parse, sync } from "./exclusions.ts";
import type { PrivacyList } from "./metadata.ts";

const HOME = "/Users/someone";

/** A Search Privacy list that keeps what it is given unless `forgets` is set. */
function makeList(initial: string[], forgets = false): PrivacyList & { adds: string[] } {
  const entries = [...initial];
  const adds: string[] = [];
  return {
    adds,
    read: () => [...entries],
    add(path) {
      adds.push(path);
      if (!forgets) {
        entries.push(path);
      }
    },
  };
}

const everything = () => true;

group("parse", () => {
  test("resolves entries against home and skips comments and blank lines", () => {
    expect(parse("# caches\n.cache\n\n  Library/Developer  \n", HOME)).toEqual([
      `${HOME}/.cache`,
      `${HOME}/Library/Developer`,
    ]);
  });

  test("reads the tracked file", () => {
    const wanted = parse(readFileSync(join(import.meta.dir, "exclusions.txt"), "utf8"), HOME);
    expect(wanted).toContain(`${HOME}/.claude`);
    expect(new Set(wanted).size).toBe(wanted.length);
  });
});

group("sync", () => {
  test("adds only tracked folders the list lacks", () => {
    const list = makeList([`${HOME}/.cache`, `${HOME}/Movies`]);
    const result = sync(list, [`${HOME}/.cache`, `${HOME}/.npm`], everything);
    expect(list.adds).toEqual([`${HOME}/.npm`]);
    expect(result).toEqual({ added: [`${HOME}/.npm`], dropped: [] });
  });

  test("leaves entries it doesn't track", () => {
    const list = makeList([`${HOME}/Movies`]);
    sync(list, [`${HOME}/.npm`], everything);
    expect(list.read()).toEqual([`${HOME}/Movies`, `${HOME}/.npm`]);
  });

  test("skips folders missing on this machine", () => {
    const list = makeList([]);
    const result = sync(list, [`${HOME}/.ollama`, `${HOME}/.npm`], (path) => path.endsWith(".npm"));
    expect(result.added).toEqual([`${HOME}/.npm`]);
  });

  test("adds nothing on a re-run", () => {
    const list = makeList([]);
    sync(list, [`${HOME}/.npm`], everything);
    const again = sync(list, [`${HOME}/.npm`], everything);
    expect(again).toEqual({ added: [], dropped: [] });
    expect(list.adds).toEqual([`${HOME}/.npm`]);
  });

  test("reports an add the list didn't keep", () => {
    const list = makeList([], true);
    expect(sync(list, [`${HOME}/.npm`], everything)).toEqual({ added: [`${HOME}/.npm`], dropped: [`${HOME}/.npm`] });
  });
});

group("describe", () => {
  test("marks entries exclusions.txt doesn't name", () => {
    expect(describe([`${HOME}/.npm`, `${HOME}/Movies`], [`${HOME}/.npm`])).toMatchInlineSnapshot(`
      [
        "/Users/someone/.npm",
        "/Users/someone/Movies (not in exclusions.txt)",
      ]
    `);
  });
});

test("does nothing in CI", () => {
  const r = run(["bun", join(import.meta.dir, "exclusions.ts")], { env: { CI: "true" } });
  expect(r.status).toBe(0);
  expect(r.stderr).toBe("");
});
