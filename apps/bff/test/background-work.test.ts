import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { GatewayService } from "../src/gateway/gateway-service.js";
import { recommendedLimit, registerBackgroundWorkRoutes } from "../src/routes/background-work.js";

const GB = 2 ** 30;

describe("background work limit", () => {
  it("suggests fewer runs on a smaller server", () => {
    expect([3.8, 7.8, 15.6, 31].map(recommendedLimit)).toEqual([2, 3, 4, 4]);
  });

  it("shows OpenClaw's default until set, saves the owner's number and rejects a wrong one", async () => {
    const config: { agents?: { defaults?: { subagents?: { maxConcurrent?: number } } } } = {};
    const patches: unknown[] = [];
    const gateway = {
      generation: 1,
      request: async (method: string, params: { raw?: string }) => {
        if (method === "config.get") return { hash: "h", config };
        const patch = JSON.parse(params.raw!);
        patches.push(patch);
        config.agents = patch.agents;
        return {};
      },
    } as unknown as GatewayService;
    const app = Fastify();
    registerBackgroundWorkRoutes(app, { gateway, totalMemory: () => 7.761 * GB });

    expect((await app.inject("/api/system/background-work")).json()).toEqual({ limit: 8, recommended: 3, memoryGb: 7.8 });
    const saved = await app.inject({ method: "POST", url: "/api/system/background-work", payload: { limit: 3 } });
    expect(saved.json().limit).toBe(3);
    expect(patches).toEqual([{ agents: { defaults: { subagents: { maxConcurrent: 3 } } } }]);
    expect((await app.inject({ method: "POST", url: "/api/system/background-work", payload: { limit: 20 } })).statusCode).toBeGreaterThanOrEqual(400);
    expect(patches).toHaveLength(1);
  });
});
