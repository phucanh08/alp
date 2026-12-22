import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "undici";

export function ownerRequest(endpoint: string): RequestInit {
  const dispatcher = new Agent({ socketPath: endpoint });
  return { dispatcher } as RequestInit;
}

export function readOwnerEndpointFromHome(alpHome: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(alpHome, "alp.pid"), "utf8")) as {
      ownerEndpoint?: unknown;
    };
    return typeof raw.ownerEndpoint === "string" && raw.ownerEndpoint.length > 0
      ? raw.ownerEndpoint
      : null;
  } catch {
    return null;
  }
}
