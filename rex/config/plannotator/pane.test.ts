import { beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { repoRoot, run, sandbox } from "#harness";
import type { Sandbox } from "#harness";

const script = join(repoRoot, "rex", "config", "plannotator", "pane");
const url = "http://localhost:4321/";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("plannotator-inbox");
  box.stub("stty", "echo 40 120");
  box.stub("rex", "");
  box.stub("plannotator", `echo "Over your tailnet: https://mac.example.ts.net/" >&2; echo ${url}`);
  // The script polls `terminal-browser action` in the background, so only `open` is recorded.
  box.stub(
    "terminal-browser",
    `[ "$1" = open ] || { echo 2; exit 0; }
printf '%s\\n' "$*" >> '${box.path("opens")}'
printf '%s %s' "$TERMINAL_BROWSER_NO_AGENT_INDICATOR" "$TERMINAL_BROWSER_NO_CHROME" > '${box.path("indicator")}'
echo "terminal-browser: open failed" >&2
exit "$(cat '${box.path("tb-exit")}' 2>/dev/null || echo 0)"`,
  );
});

const launch = (env: Record<string, string> = {}) =>
  run(["/bin/zsh", script], { path: [box.bin], env: { ZDOTDIR: box.mkdir("empty"), ...env } });
const opens = () => box.read("opens").split("\n").filter(Boolean);

describe("pane", () => {
  // terminal-browser v0.19.0 removed --no-merge and exits 1 on an unknown
  // option, which closed the pane before anything drew.
  test("opens the Inbox URL with no other arguments", () => {
    const result = launch();
    expect(result.status).toBe(0);
    expect(opens()).toEqual([`open ${url}`]);
  });

  test("keeps the Inbox's startup output off the pane when it starts", () => {
    const result = launch();
    expect(result.stderr).not.toContain("Over your tailnet");
    expect(opens()).toEqual([`open ${url}`]);
  });

  test("opens the browser without its agent glow or toolbar", () => {
    expect(launch().status).toBe(0);
    expect(box.read("indicator")).toBe("1 1");
  });

  test("zooms out with the browser's key to two device pixels per CSS pixel, then signs off", () => {
    // Each key press lowers the ratio by 2 from 10. `open` waits for the
    // background helper, which runs only while the script does.
    box.stub("rex", `[ "$1" = send-key ] && printf '%s\\n' "$*" >> '${box.path("keys")}'`);
    box.stub(
      "terminal-browser",
      `if [ "$1" = action ]; then
  printf '%s\\n' "$2\${3:+ $3}" >> '${box.path("actions")}'
  [ "$2" = done ] || echo $(( 10 - 2 * $(cat '${box.path("keys")}' 2>/dev/null | wc -l) ))
  exit 0
fi
for _ in $(seq 30); do grep -qx done '${box.path("actions")}' 2>/dev/null && exit 0; sleep 0.1; done`,
    );
    expect(launch({ REX_BLOCK: "block:inbox" }).status).toBe(0);
    expect(box.read("keys").split("\n").filter(Boolean)).toEqual(Array.from({ length: 4 }, () => "send-key -b block:inbox ctrl+-"));
    expect(box.read("actions").split("\n").filter(Boolean).slice(0, 6)).toEqual([
      ...Array.from({ length: 5 }, () => "-- eval"),
      "done",
    ]);
  });

  test("sends a link off the Inbox to the device that owns the pane", () => {
    box.stub(
      "rex",
      `case "$1 $2" in
  "block inspect") echo '{"block":{"owner":"client:ipad"}}' ;;
  "-C client:ipad") printf '%s\\n' "$*" >> '${box.path("opened")}' ;;
esac`,
    );
    box.stub(
      "terminal-browser",
      `if [ "$1" = action ]; then
  case "$4" in
    *__offsite*) [ -e '${box.path("sent")}' ] && echo '""' || { touch '${box.path("sent")}'; echo '"https://example.com/doc"'; } ;;
    *) echo 2 ;;
  esac
  exit 0
fi
for _ in $(seq 50); do [ -s '${box.path("opened")}' ] && exit 0; sleep 0.1; done`,
    );
    expect(launch({ REX_BLOCK: "block:inbox" }).status).toBe(0);
    expect(box.read("opened").split("\n").filter(Boolean)).toEqual([
      "-C client:ipad do client.url.open url=https://example.com/doc",
    ]);
  });

  test.each<{ name: string; plannotator: string; tbExit: string; status: number; error: string; opened: number }>([
    {
      name: "terminal-browser fails",
      plannotator: `echo ${url}`,
      tbExit: "1",
      status: 1,
      error: "terminal-browser: open failed",
      opened: 1,
    },
    {
      name: "the Inbox won't start",
      plannotator: "echo 'inbox: port in use' >&2; exit 2",
      tbExit: "0",
      status: 2,
      error: "inbox: port in use",
      opened: 0,
    },
  ])("keeps the error on screen when $name", ({ plannotator, tbExit, status, error, opened }) => {
    box.stub("plannotator", plannotator);
    box.write("tb-exit", tbExit);
    const result = launch();
    expect(result.status).toBe(status);
    expect(result.stderr).toContain(error);
    expect(result.stderr).toContain("Press any key to close");
    expect(opens()).toHaveLength(opened);
  });
});
