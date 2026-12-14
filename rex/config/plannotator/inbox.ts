import { z } from "zod";
import { output } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";

export const Via = z.enum(["forward", "tailnet"]);
export type Via = z.infer<typeof Via>;

export const Status = z.object({
  state: z.string().optional(),
  url: z.string().nullish(),
  tailnet_url: z.string().nullish(),
});
export type Status = z.infer<typeof Status>;

const Clients = z.object({
  clients: z.array(z.object({ client_id: z.string(), principal: z.object({ transport: z.string() }).optional() })),
});

export function chooseUrl(status: Status, remote: boolean, via: Via): string {
  if (remote && via === "tailnet" && status.tailnet_url) {
    return status.tailnet_url;
  }
  if (!status.url) {
    throw new Error("the Plannotator Inbox reports no URL");
  }
  return status.url;
}

// A client on this machine connects over the server's Unix socket.
export function isRemote(clients: unknown, id: string): boolean {
  const client = Clients.parse(clients).clients.find((c) => c.client_id === id);
  if (!client) {
    throw new Error(`no Rex client ${id}`);
  }
  return client.principal?.transport !== "unix";
}

// status exits non-zero when the Inbox is stopped, and still prints its state.
export async function readStatus(exec: Exec): Promise<Status> {
  const result = await exec(["plannotator", "inbox", "status", "--json"]);
  try {
    return Status.parse(JSON.parse(result.stdout));
  } catch {
    throw new Error(result.stderr.trim() || `plannotator inbox status exited ${result.code}`);
  }
}

export async function runningStatus(exec: Exec): Promise<Status> {
  const status = await readStatus(exec);
  if (status.url) {
    return status;
  }
  await output(exec, ["plannotator", "inbox", "--background"]);
  return readStatus(exec);
}
