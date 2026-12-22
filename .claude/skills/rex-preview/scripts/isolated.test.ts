import { expect, test } from "bun:test";
import { clientArgs, configLinks, isolatedFor, serverArgs, serverEnv, wrapperLua } from "./isolated.ts";

test("isolatedFor keeps everything under the worktree's tmp/", () => {
  expect(isolatedFor("/wt")).toEqual({
    dir: "/wt/tmp/rex-isolated",
    socket: "/wt/tmp/rex-isolated/s.sock",
    endpoint: "unix:///wt/tmp/rex-isolated/s.sock",
    config: "/wt/rex/config/init.lua",
    wrapper: "/wt/tmp/rex-isolated/init.lua",
  });
});

test("isolatedFor refuses a socket path macOS can't bind", () => {
  expect(() => isolatedFor(`/${"x".repeat(100)}`)).toThrow("longer than macOS allows");
});

test("serverArgs listens only on the tmp socket and skips saved sessions", () => {
  expect(serverArgs(isolatedFor("/wt"))).toEqual([
    "rex", "--autostart=false", "server", "run",
    "--listen", "unix:///wt/tmp/rex-isolated/s.sock",
    "--state-dir", "/wt/tmp/rex-isolated/state",
    "--config", "/wt/tmp/rex-isolated/init.lua",
    "--restore=false",
  ]);
});

test("clientArgs never autostarts a server", () => {
  expect(clientArgs(isolatedFor("/wt"))).toEqual(["rex", "--autostart=false", "-S", "unix:///wt/tmp/rex-isolated/s.sock"]);
});

test("wrapperLua hides the rex:try pointer and loads the worktree's config", () => {
  const lua = wrapperLua("/wt/rex/config/init.lua");
  expect(lua).toContain('"/.local/state/rex-try/"');
  expect(lua.trimEnd().split("\n").at(-1)).toBe('dofile("/wt/rex/config/init.lua")');
});

test("serverEnv sends the actions' rex calls to the isolated socket", () => {
  expect(serverEnv(isolatedFor("/wt"), { HOME: "/home", REX_SERVER: "unix:///real.sock" })).toEqual({
    HOME: "/home",
    REX_TRY_IGNORE: "1",
    REX_SERVER: "unix:///wt/tmp/rex-isolated/s.sock",
  });
});

test("configLinks puts the worktree's plugin folders beside the wrapper, which stays its own init.lua", () => {
  expect(configLinks(isolatedFor("/wt"), ["init.lua", "lib", "work"])).toEqual([
    ["/wt/rex/config/lib", "/wt/tmp/rex-isolated/lib"],
    ["/wt/rex/config/work", "/wt/tmp/rex-isolated/work"],
  ]);
});
