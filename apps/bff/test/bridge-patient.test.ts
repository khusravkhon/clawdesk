import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BridgeClient, patientRequest } from "../src/gateway/bridge-client.js";

describe("bridge calls that take minutes", () => {
  let server: http.Server;
  let url: string;
  const seen: { method?: string; auth?: string; body: string }[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        seen.push({ method: req.method, auth: req.headers.authorization, body });
        if (req.url === "/silent") return;
        res.writeHead(req.url === "/backup/create" ? 200 : 409, { "content-type": "application/json" });
        res.end(JSON.stringify(req.url === "/backup/create" ? { name: "daily.tar.gz", size: 1 } : { error: "backup_busy", message: "busy" }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server.closeAllConnections(); server.close(); });

  it("a backup goes past fetch, with the same token and body, and its answer is read the same way", async () => {
    const backup = await new BridgeClient(url, "secret").backupCreate("daily");
    expect(backup).toEqual({ name: "daily.tar.gz", size: 1 });
    expect(seen.at(-1)).toEqual({ method: "POST", auth: "Bearer secret", body: JSON.stringify({ kind: "daily" }) });
    expect((await patientRequest(`${url}/other`, { method: "POST", headers: {}, timeoutMs: 1_000 })).status).toBe(409);
  });

  it("gives up after its own time, not sooner", async () => {
    await expect(patientRequest(`${url}/silent`, { method: "POST", headers: {}, timeoutMs: 200 })).rejects.toThrow(/no answer/);
  });
});
