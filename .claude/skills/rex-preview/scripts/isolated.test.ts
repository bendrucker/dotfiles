import { expect, test } from "bun:test";
import { clientArgs, isolatedFor, serverArgs } from "./isolated.ts";

test("isolatedFor keeps everything under the worktree's tmp/", () => {
  expect(isolatedFor("/wt")).toEqual({
    dir: "/wt/tmp/rex-isolated",
    socket: "/wt/tmp/rex-isolated/s.sock",
    endpoint: "unix:///wt/tmp/rex-isolated/s.sock",
    config: "/wt/rex/config/init.lua",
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
    "--config", "/wt/rex/config/init.lua",
    "--restore=false",
  ]);
});

test("clientArgs never autostarts a server", () => {
  expect(clientArgs(isolatedFor("/wt"))).toEqual(["rex", "--autostart=false", "-S", "unix:///wt/tmp/rex-isolated/s.sock"]);
});
