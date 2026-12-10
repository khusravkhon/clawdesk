// Memory and CPU of every container on this server, for the panel's "Server load" card.
import { run } from "./clawdesk-plugin-repair.mjs";

const UNITS = { b: 1, kb: 1000, mb: 1000 ** 2, gb: 1000 ** 3, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3 };

/** "1.54GiB" → bytes; anything unreadable → 0. */
export function sizeBytes(text) {
  const match = /^([\d.]+)\s*([a-z]+)$/i.exec(String(text).trim());
  const unit = match && UNITS[match[2].toLowerCase()];
  return unit ? Math.round(Number(match[1]) * unit) : 0;
}

/** Lines of `docker stats --format '{{json .}}'` → rows, the agents' sandboxes folded into one. */
export function parseStats(out) {
  const rows = [];
  let sandboxes = 0, sandboxMemory = 0, sandboxCpu = 0;
  for (const line of out.split("\n")) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const memoryBytes = sizeBytes(String(row.MemUsage ?? "").split("/")[0]);
    const cpuPercent = Number.parseFloat(row.CPUPerc) || 0;
    if (String(row.Name).startsWith("openclaw-sbx-")) { sandboxes++; sandboxMemory += memoryBytes; sandboxCpu += cpuPercent; }
    else rows.push({ name: String(row.Name), memoryBytes, cpuPercent });
  }
  rows.sort((a, b) => b.memoryBytes - a.memoryBytes);
  return { containers: rows, sandboxes: { count: sandboxes, memoryBytes: sandboxMemory, cpuPercent: Math.round(sandboxCpu * 100) / 100 } };
}

export async function containerLoad() {
  const res = await run("docker", ["stats", "--no-stream", "--format", "{{json .}}"], { cwd: "/", timeoutMs: 20_000 });
  if (res.code !== 0) return { status: 502, body: { error: "docker_failed" } };
  return { status: 200, body: parseStats(res.out) };
}
