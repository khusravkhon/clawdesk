import assert from "node:assert/strict";
import { test } from "node:test";
import { parseStats, sizeBytes } from "./clawdesk-load.mjs";

test("docker sizes become bytes", () => {
  assert.equal(sizeBytes("1.54GiB"), Math.round(1.54 * 1024 ** 3));
  assert.equal(sizeBytes("584KiB"), 584 * 1024);
  assert.equal(sizeBytes("12MB"), 12_000_000);
  assert.equal(sizeBytes("--"), 0);
});

test("containers are sorted by memory and the sandboxes are folded into one row", () => {
  const out = [
    '{"Name":"clawdesk-panel-1","MemUsage":"115.2MiB / 7.761GiB","CPUPerc":"0.06%"}',
    '{"Name":"openclaw-sbx-workspace-aa","MemUsage":"672KiB / 7.761GiB","CPUPerc":"0.01%"}',
    "not json",
    '{"Name":"clawdesk-gateway-1","MemUsage":"1.54GiB / 7.761GiB","CPUPerc":"27.28%"}',
    '{"Name":"openclaw-sbx-workspace-bb","MemUsage":"600KiB / 7.761GiB","CPUPerc":"0.01%"}',
  ].join("\n");
  const load = parseStats(out);
  assert.deepEqual(load.containers.map((c) => c.name), ["clawdesk-gateway-1", "clawdesk-panel-1"]);
  assert.equal(load.containers[0].cpuPercent, 27.28);
  assert.deepEqual(load.sandboxes, { count: 2, memoryBytes: (672 + 600) * 1024, cpuPercent: 0.02 });
});
