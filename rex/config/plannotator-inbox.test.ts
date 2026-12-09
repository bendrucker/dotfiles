import { beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { repoRoot, run, sandbox, type Sandbox } from "#harness";

const script = join(repoRoot, "rex", "config", "plannotator-inbox");
const url = "http://localhost:4321/";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("plannotator-inbox");
  box.stub("stty", "echo 40 120");
  box.stub("rex", "");
  box.stub("plannotator", `echo ${url}`);
  // The script polls `terminal-browser action` in the background, so only `open` is recorded.
  box.stub(
    "terminal-browser",
    `[ "$1" = open ] || exit 0
printf '%s\\n' "$*" >> '${box.path("opens")}'
printf '%s' "$TERMINAL_BROWSER_NO_AGENT_INDICATOR" > '${box.path("indicator")}'
echo "terminal-browser: open failed" >&2
exit "$(cat '${box.path("tb-exit")}' 2>/dev/null || echo 0)"`,
  );
});

const launch = () => run(["/bin/zsh", script], { path: [box.bin], env: { ZDOTDIR: box.mkdir("empty") } });
const opens = () => box.read("opens").split("\n").filter(Boolean);

describe("plannotator-inbox", () => {
  // terminal-browser v0.19.0 removed --no-merge and exits 1 on an unknown
  // option, which closed the pane before anything drew.
  test("opens the Inbox URL with no other arguments", () => {
    const result = launch();
    expect(result.status).toBe(0);
    expect(opens()).toEqual([`open ${url}`]);
  });

  test("opens the browser without its agent glow", () => {
    expect(launch().status).toBe(0);
    expect(box.read("indicator")).toBe("1");
  });

  test("signs off terminal-browser's agent session after zooming the page", () => {
    // `open` waits for the background helper, which runs only while the script does.
    box.stub(
      "terminal-browser",
      `if [ "$1" = action ]; then printf '%s\\n' "$2\${3:+ $3}" >> '${box.path("actions")}'; exit 0; fi
for _ in $(seq 20); do grep -qx done '${box.path("actions")}' 2>/dev/null && exit 0; sleep 0.1; done`,
    );
    expect(launch().status).toBe(0);
    expect(box.read("actions").split("\n").filter(Boolean)).toEqual(["-- eval", "done"]);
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
