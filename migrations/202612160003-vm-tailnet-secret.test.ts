import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sandbox } from "#harness";
import type { Sandbox } from "#harness";
import type { Context } from "#migrations/migration";
import { up } from "./202612160003-vm-tailnet-secret";

let box: Sandbox;

beforeEach(() => {
  box = sandbox("vm-tailnet-secret");
});

afterEach(() => {
  box.remove();
});

function context(): Context {
  return {
    root: box.mkdir("dotfiles"),
    home: box.mkdir("home"),
    config: box.path("home", ".config"),
    data: box.path("home", ".local", "share"),
    applications: box.mkdir("Applications"),
    installed: [box.path("dotfiles")],
    platform: "darwin",
  };
}

const KINDS = ["home", ".config", "vm", "kinds.toml"] as const;

describe("vm-tailnet-secret", () => {
  test("replaces the two parameters with the secret", () => {
    box.write(
      KINDS.join("/"),
      `[kinds.performance.tailnet]
role = "/managed/vm-launcher"
client_id_parameter = "/vm/tailscale-client-id"
audience_parameter = "/vm/tailscale-audience"
`,
    );

    up(context());

    expect(box.read(KINDS.join("/"))).toBe(`[kinds.performance.tailnet]
role = "/managed/vm-launcher"
secret = "vm/tailscale"
`);
  });

  test("leaves other parameter names for a person to replace", () => {
    const custom = `[kinds.ci.tailnet]\nrole = "/r"\nclient_id_parameter = "/ci/id"\naudience_parameter = "/ci/aud"\n`;
    box.write(KINDS.join("/"), custom);

    up(context());

    expect(box.read(KINDS.join("/"))).toBe(custom);
  });

  test("a machine without a local kinds file is not an error", () => {
    expect(() => up(context())).not.toThrow();
  });
});
