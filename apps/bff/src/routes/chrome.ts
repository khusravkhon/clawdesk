import type { ApiErrorDto, ChromePairingDto, ChromeStatusDto } from "@clawdesk/shared";
import type { FastifyInstance } from "fastify";
import { BridgeError, type BridgeClient } from "../gateway/bridge-client.js";
import type { GatewayService } from "../gateway/gateway-service.js";
import { panelOrigin } from "./sources.js";

/** Agents work in the person's own Chrome through the OpenClaw extension; it connects to the panel's address (extension-relay.ts). */
export function registerChromeRoutes(app: FastifyInstance, deps: { bridge: BridgeClient; gateway: GatewayService }): void {
  app.get("/api/chrome", async (): Promise<ChromeStatusDto> => {
    try {
      // The Gateway answers this itself (checked on 2026.8.35). The page polls, and asking through the CLI
      // started a new OpenClaw process on every poll: 6-25 s each on a busy server.
      const status = await deps.gateway.request<{ enabled?: boolean; running?: boolean }>("browser.request", { method: "GET", path: "/", query: { profile: "chrome" } });
      return { available: status.enabled === true, connected: status.running === true };
    } catch {
      // No Gateway, the browser plugin off, or a version without this request: the page says "unavailable".
      return { available: false, connected: false };
    }
  });

  app.post("/api/chrome/pairing", async (request, reply): Promise<ChromePairingDto | ApiErrorDto> => {
    try {
      // http(s)://host → ws(s)://host: the extension opens a WebSocket to the address the panel is opened on.
      return await deps.bridge.chromePair(panelOrigin(request).replace(/^http/, "ws"));
    } catch (error) {
      if (!(error instanceof BridgeError)) throw error;
      reply.status(503);
      return { error: "chrome_unavailable", message: "chrome_unavailable" };
    }
  });
}
