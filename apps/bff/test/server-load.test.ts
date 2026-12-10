import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { BridgeClient } from "../src/gateway/bridge-client.js";
import { cpuPercentBetween, parseMeminfo, registerServerLoadRoutes } from "../src/routes/server-load.js";

describe("server load", () => {
  it("counts memory without the page cache, and swap", () => {
    const text = "MemTotal:        8138020 kB\nMemFree:         1468000 kB\nMemAvailable:    3565000 kB\nSwapTotal:       4194300 kB\nSwapFree:        3206000 kB\n";
    expect(parseMeminfo(text)).toEqual({
      memory: { totalBytes: 8138020 * 1024, usedBytes: (8138020 - 3565000) * 1024 },
      swap: { totalBytes: 4194300 * 1024, usedBytes: (4194300 - 3206000) * 1024 },
    });
    expect(parseMeminfo("")).toEqual({ memory: null, swap: null });
  });

  it("answers without the containers when the bridge cannot read Docker", async () => {
    const app = Fastify();
    registerServerLoadRoutes(app, { bridge: { containerLoad: async () => { throw new Error("no docker"); } } as unknown as BridgeClient });
    const load = (await app.inject("/api/system/load")).json();
    expect(load.containers).toBeNull();
    expect(load.cores).toBeGreaterThan(0);
    expect(load.memory.totalBytes).toBeGreaterThan(load.memory.usedBytes);
    expect(load.cpuPercent).toBeLessThanOrEqual(100);
  });

  it("measures the processor between two readings and keeps a history", async () => {
    expect(cpuPercentBetween({ idle: 100, total: 400 }, { idle: 175, total: 500 })).toBe(25);
    expect(cpuPercentBetween({ idle: 100, total: 400 }, { idle: 100, total: 400 })).toBe(0);
    const app = Fastify();
    registerServerLoadRoutes(app, { bridge: { containerLoad: async () => null } as unknown as BridgeClient, sampleMs: 20 });
    await new Promise((resolve) => setTimeout(resolve, 120));
    const { history } = (await app.inject("/api/system/load")).json();
    expect(history.length).toBeGreaterThanOrEqual(2);
    expect(history[0].at).toBeLessThanOrEqual(history.at(-1).at);
    expect(history[0].memoryPercent).toBeGreaterThan(0);
    await app.close();
  });

  it("passes the bridge's containers through", async () => {
    const app = Fastify();
    const docker = { containers: [{ name: "clawdesk-gateway-1", memoryBytes: 1024, cpuPercent: 2.5 }], sandboxes: { count: 2, memoryBytes: 10, cpuPercent: 0 } };
    registerServerLoadRoutes(app, { bridge: { containerLoad: async () => docker } as unknown as BridgeClient });
    expect((await app.inject("/api/system/load")).json()).toMatchObject(docker);
  });
});
