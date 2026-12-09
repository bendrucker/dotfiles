import { describe, expect, test } from "bun:test";
import { chooseUrl, isRemote, type Status, type Via } from "./rex-inbox-url";

const published: Status = { url: "http://localhost:60883/", tailnet_url: "https://host.example.ts.net:60883/" };

describe("chooseUrl", () => {
  test.each<{ name: string; status: Status; remote: boolean; via: Via; url: string }>([
    { name: "local client", status: published, remote: false, via: "tailnet", url: published.url },
    { name: "remote client, forwarded", status: published, remote: true, via: "forward", url: published.url },
    { name: "remote client, tailnet", status: published, remote: true, via: "tailnet", url: "https://host.example.ts.net:60883/" },
    { name: "remote client, not published", status: { url: published.url, tailnet_url: null }, remote: true, via: "tailnet", url: published.url },
  ])("$name", ({ status, remote, via, url }) => {
    expect(chooseUrl(status, remote, via)).toBe(url);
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
