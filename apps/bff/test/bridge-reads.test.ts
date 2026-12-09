import { expect, it } from "vitest";
import { BridgeClient } from "../src/gateway/bridge-client.js";

it("asks the bridge for a slow status once, again after a change, and never reuses live progress", async () => {
  const asked: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method} ${new URL(url).pathname}`);
    return new Response(JSON.stringify({ configured: true, percent: asked.length }), { status: 200 });
  }) as unknown as typeof fetch;
  const bridge = new BridgeClient("http://127.0.0.1:18790", "token", fetchImpl);

  await Promise.all([bridge.telegramAudioStatus(), bridge.telegramAudioStatus()]);
  await bridge.telegramAudioStatus();
  expect(asked).toEqual(["GET /telegram/audio"]);

  // Progress of a running job is read every time, and reading it does not drop the status.
  const first = await bridge.videoProgress("job-1");
  const second = await bridge.videoProgress("job-1");
  expect(second.percent).not.toBe(first.percent);
  await bridge.telegramAudioStatus();
  expect(asked.filter((a) => a === "GET /telegram/audio")).toHaveLength(1);

  // A change through the bridge: the status is asked again.
  await bridge.cancelVideo("job-1");
  await bridge.telegramAudioStatus();
  expect(asked.filter((a) => a === "GET /telegram/audio")).toHaveLength(2);
});
