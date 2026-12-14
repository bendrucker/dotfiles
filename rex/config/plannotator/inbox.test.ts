import { describe, expect, test } from "bun:test";
import type { Exec } from "#rex-project/exec";
import { chooseUrl, isRemote, readStatus, runningStatus } from "./inbox";
import type { Status, Via } from "./inbox";

const published: Status = { url: "http://localhost:60883/", tailnet_url: "https://host.example.ts.net:60883/" };

describe("chooseUrl", () => {
  test.each<{ name: string; status: Status; remote: boolean; via: Via; url: string }>([
    { name: "local client", status: published, remote: false, via: "tailnet", url: published.url ?? "" },
    { name: "remote client, forwarded", status: published, remote: true, via: "forward", url: published.url ?? "" },
    { name: "remote client, tailnet", status: published, remote: true, via: "tailnet", url: "https://host.example.ts.net:60883/" },
    { name: "remote client, not published", status: { url: published.url, tailnet_url: null }, remote: true, via: "tailnet", url: published.url ?? "" },
  ])("$name", ({ status, remote, via, url }) => {
    expect(chooseUrl(status, remote, via)).toBe(url);
  });

  test("a stopped Inbox fails", () => {
    expect(() => chooseUrl({ state: "stopped", url: null }, false, "forward")).toThrow("reports no URL");
  });
});

describe("isRemote", () => {
  const clients = {
    clients: [
      { client_id: "client:mac", principal: { transport: "unix" } },
      { client_id: "client:ipad", principal: { transport: "tcp" } },
    ],
  };

  test.each<{ name: string; id: string; remote: boolean }>([
    { name: "a client on the server's socket is local", id: "client:mac", remote: false },
    { name: "any other transport is remote", id: "client:ipad", remote: true },
  ])("$name", ({ id, remote }) => {
    expect(isRemote(clients, id)).toBe(remote);
  });

  test("an unknown client fails", () => {
    expect(() => isRemote(clients, "client:gone")).toThrow("no Rex client client:gone");
  });
});

// Answers status with each state in turn, and records every command.
function fakeExec(states: { code: number; stdout: string; stderr?: string }[]) {
  const calls: string[] = [];
  const exec: Exec = async (argv) => {
    calls.push(argv.join(" "));
    if (argv.includes("--background")) {
      return { code: 0, stdout: "", stderr: "" };
    }
    const next = states.shift() ?? { code: 1, stdout: "" };
    return { stderr: "", ...next };
  };
  return { exec, calls };
}

const running = JSON.stringify({ state: "running", url: "http://localhost:1/", tailnet_url: null });
const stopped = JSON.stringify({ state: "stopped", url: null });

describe("readStatus", () => {
  test("reads a stopped Inbox's state from a failing status", async () => {
    const { exec } = fakeExec([{ code: 1, stdout: stopped }]);
    expect(await readStatus(exec)).toEqual({ state: "stopped", url: null });
  });

  test("fails with stderr when status prints no JSON", async () => {
    const { exec } = fakeExec([{ code: 2, stdout: "", stderr: "boom" }]);
    expect(readStatus(exec)).rejects.toThrow("boom");
  });
});

describe("runningStatus", () => {
  test.each<{ name: string; states: { code: number; stdout: string }[]; started: boolean }>([
    { name: "uses a running Inbox", states: [{ code: 0, stdout: running }], started: false },
    { name: "starts a stopped Inbox", states: [{ code: 1, stdout: stopped }, { code: 0, stdout: running }], started: true },
  ])("$name", async ({ states, started }) => {
    const { exec, calls } = fakeExec(states);
    expect((await runningStatus(exec)).url).toBe("http://localhost:1/");
    expect(calls.includes("plannotator inbox --background")).toBe(started);
  });
});
