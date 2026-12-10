import fs from "node:fs/promises";
import os from "node:os";
import type { ServerLoadDto } from "@clawdesk/shared";
import type { FastifyInstance } from "fastify";
import type { BridgeClient } from "../gateway/bridge-client.js";

type Usage = { totalBytes: number; usedBytes: number };
type CpuTimes = { idle: number; total: number };

/** /proc/meminfo → memory without the page cache (as `free` counts "available") and swap. */
export function parseMeminfo(text: string): { memory: Usage | null; swap: Usage | null } {
  const kb = (key: string): number | undefined => {
    const match = new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(text);
    return match ? Number(match[1]) * 1024 : undefined;
  };
  const total = kb("MemTotal"), available = kb("MemAvailable"), swapTotal = kb("SwapTotal"), swapFree = kb("SwapFree");
  return {
    memory: total !== undefined && available !== undefined ? { totalBytes: total, usedBytes: total - available } : null,
    swap: swapTotal !== undefined && swapFree !== undefined ? { totalBytes: swapTotal, usedBytes: swapTotal - swapFree } : null,
  };
}

const cpuTimes = (): CpuTimes => {
  let idle = 0, total = 0;
  for (const cpu of os.cpus()) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }
  return { idle, total };
};

/** Share of the time between two readings that the cores were not idle, 0-100. */
export function cpuPercentBetween(before: CpuTimes, after: CpuTimes): number {
  const total = after.total - before.total;
  return total > 0 ? Math.max(0, Math.min(100, Math.round((1 - (after.idle - before.idle) / total) * 100))) : 0;
}

async function memoryNow(): Promise<{ memory: Usage; swap: Usage | null }> {
  const read = await fs.readFile("/proc/meminfo", "utf8").then(parseMeminfo, () => ({ memory: null, swap: null }));
  return { memory: read.memory ?? { totalBytes: os.totalmem(), usedBytes: os.totalmem() - os.freemem() }, swap: read.swap };
}

async function disk(dir: string): Promise<Usage | null> {
  try {
    const stat = await fs.statfs(dir);
    return { totalBytes: stat.blocks * stat.bsize, usedBytes: (stat.blocks - stat.bavail) * stat.bsize };
  } catch { return null; }
}

const SAMPLE_MS = 5_000;
/** Ten minutes of history; kept in memory only, so it starts again with the panel. */
const KEEP = 120;

/**
 * The panel's container has no limits and shares the server's kernel, so its own readings are the server's.
 * Per-container figures need Docker, which only the bridge has; without it the rest is still shown.
 */
export function registerServerLoadRoutes(app: FastifyInstance, deps: { bridge: BridgeClient; dataDir?: string | undefined; sampleMs?: number }): void {
  const history: ServerLoadDto["history"] = [];
  let last = cpuTimes();
  const sample = async (): Promise<void> => {
    const now = cpuTimes();
    const { memory } = await memoryNow();
    history.push({ at: Date.now(), cpuPercent: cpuPercentBetween(last, now), memoryPercent: Math.round((memory.usedBytes / memory.totalBytes) * 100) });
    last = now;
    if (history.length > KEEP) history.shift();
  };
  const timer = setInterval(() => void sample().catch(() => {}), deps.sampleMs ?? SAMPLE_MS);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));

  app.get("/api/system/load", async (): Promise<ServerLoadDto> => {
    const [{ memory, swap }, space, docker] = await Promise.all([memoryNow(), disk(deps.dataDir ?? "."), deps.bridge.containerLoad().catch(() => null)]);
    const cores = os.cpus().length || 1;
    return {
      cores,
      // Before the first sample there is only the one-minute load average, which counts waiting work and can pass 100.
      cpuPercent: history.at(-1)?.cpuPercent ?? Math.min(100, Math.round((os.loadavg()[0]! / cores) * 100)),
      memory,
      swap,
      disk: space,
      containers: docker?.containers ?? null,
      sandboxes: docker?.sandboxes ?? null,
      history,
    };
  });
}
