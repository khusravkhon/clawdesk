import os from "node:os";
import { SaveBackgroundWorkRequest, type BackgroundWorkDto } from "@clawdesk/shared";
import type { FastifyInstance } from "fastify";
import { getConfig, patchConfig } from "../gateway/config-patch.js";
import type { GatewayService } from "../gateway/gateway-service.js";

type Config = { agents?: { defaults?: { subagents?: { maxConcurrent?: number } } } };
/** What OpenClaw runs at once when nothing is set. */
const OPENCLAW_DEFAULT = 8;

/**
 * How many background runs the server carries: an estimate from memory alone, not a measurement. A run is cheap
 * until an agent opens a browser (300-500 MB each), and the Gateway with local memory search already holds ~3.5 GB.
 */
export const recommendedLimit = (memoryGb: number): number => (memoryGb < 6 ? 2 : memoryGb < 12 ? 3 : 4);

export function registerBackgroundWorkRoutes(app: FastifyInstance, deps: { gateway: GatewayService; totalMemory?: () => number }): void {
  const state = async (): Promise<BackgroundWorkDto> => {
    // The container has no memory limit of its own, so this is the server's memory.
    const memoryGb = Math.round(((deps.totalMemory ?? os.totalmem)() / 2 ** 30) * 10) / 10;
    const { config } = await getConfig<Config>(deps.gateway);
    return { limit: config.agents?.defaults?.subagents?.maxConcurrent ?? OPENCLAW_DEFAULT, recommended: recommendedLimit(memoryGb), memoryGb };
  };
  app.get("/api/system/background-work", state);
  app.post("/api/system/background-work", async (request): Promise<BackgroundWorkDto> => {
    const { limit } = SaveBackgroundWorkRequest.parse(request.body);
    await patchConfig(deps.gateway, { agents: { defaults: { subagents: { maxConcurrent: limit } } } }, { note: "clawdesk: background work limit set by the owner" });
    return state();
  });
}
