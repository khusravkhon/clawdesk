import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { BridgeError, type BridgeClient } from "../src/gateway/bridge-client.js";
import type { GatewayService } from "../src/gateway/gateway-service.js";
import { registerChromeRoutes } from "../src/routes/chrome.js";

function appWith(bridge: Partial<BridgeClient>, request: GatewayService["request"] = (async () => ({})) as GatewayService["request"]) {
  const app = Fastify();
  registerChromeRoutes(app, { bridge: bridge as BridgeClient, gateway: { request } as GatewayService });
  return app;
}

describe("the person's Chrome for agents", () => {
  it("asks the Gateway itself for the connection, and reports any failure as unavailable", async () => {
    const asked: unknown[] = [];
    const on = appWith({}, (async (method: string, params: unknown) => { asked.push([method, params]); return { enabled: true, running: true }; }) as GatewayService["request"]);
    expect((await on.inject("/api/chrome")).json()).toEqual({ available: true, connected: true });
    expect(asked).toEqual([["browser.request", { method: "GET", path: "/", query: { profile: "chrome" } }]]);

    const waiting = appWith({}, (async () => ({ enabled: true, running: false })) as GatewayService["request"]);
    expect((await waiting.inject("/api/chrome")).json()).toEqual({ available: true, connected: false });
    const down = appWith({}, (async () => { throw new Error("gateway is not connected"); }) as GatewayService["request"]);
    expect((await down.inject("/api/chrome")).json()).toEqual({ available: false, connected: false });
  });

  it("pairs the extension with the address the panel is opened on", async () => {
    const asked: string[] = [];
    const app = appWith({ chromePair: async (url) => { asked.push(url); return { pairingString: "secret" }; } });
    const behindProxy = { "x-forwarded-host": "panel.example.com", "x-forwarded-proto": "https" };
    expect((await app.inject({ method: "POST", url: "/api/chrome/pairing", headers: behindProxy })).json()).toEqual({ pairingString: "secret" });
    await app.inject({ method: "POST", url: "/api/chrome/pairing", headers: { host: "127.0.0.1:18080" } });
    expect(asked).toEqual(["wss://panel.example.com", "ws://127.0.0.1:18080"]);

    const down = appWith({ chromePair: async () => { throw new BridgeError("chrome_unavailable", "x"); } });
    expect((await down.inject({ method: "POST", url: "/api/chrome/pairing" })).statusCode).toBe(503);
  });
});
