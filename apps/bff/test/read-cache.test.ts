import { describe, expect, it } from "vitest";
import { ReadCache } from "../src/gateway/read-cache.js";

describe("reads from the Gateway", () => {
  it("asks once for the same read, at the same time and shortly after", async () => {
    let now = 0, asked = 0;
    const cache = new ReadCache(() => now);
    const ask = async () => ({ n: ++asked });
    const [a, b] = await Promise.all([cache.request("config.get", {}, ask), cache.request("config.get", {}, ask)]);
    expect([a, b, asked]).toEqual([{ n: 1 }, { n: 1 }, 1]);
    now = 2_999;
    expect(await cache.request("config.get", {}, ask)).toEqual({ n: 1 });
    now = 3_001;
    expect(await cache.request("config.get", {}, ask)).toEqual({ n: 2 });
    // Other params are another question.
    expect(await cache.request("config.get", { agentId: "x" }, ask)).toEqual({ n: 3 });
  });

  it("forgets everything when anything is changed", async () => {
    let asked = 0;
    const cache = new ReadCache(() => 0);
    const ask = async () => ++asked;
    await cache.request("agents.list", {}, ask);
    await cache.request("config.patch", { raw: "{}" }, async () => "saved");
    expect(await cache.request("agents.list", {}, ask)).toBe(2);
    // A read made while a slow change is on its way is forgotten when the change ends.
    let saved = () => {};
    const change = cache.request("config.patch", {}, () => new Promise<void>((resolve) => { saved = resolve; }));
    expect(await cache.request("agents.list", {}, ask)).toBe(3);
    saved();
    await change;
    expect(await cache.request("agents.list", {}, ask)).toBe(4);
    // A change is never reused itself.
    let patches = 0;
    await cache.request("config.patch", {}, async () => ++patches);
    await cache.request("config.patch", {}, async () => ++patches);
    expect(patches).toBe(2);
  });

  it("a chat message or another read does not empty the cache", async () => {
    let asked = 0;
    const cache = new ReadCache(() => 0);
    const ask = async () => ++asked;
    await cache.request("models.list", {}, ask);
    let sends = 0;
    await cache.request("chat.send", { message: "hi" }, async () => ++sends);
    await cache.request("chat.send", { message: "hi" }, async () => ++sends);
    await cache.request("cron.list", {}, async () => []);
    expect(sends).toBe(2);
    expect(await cache.request("models.list", {}, ask)).toBe(1);
  });

  it("keeps the model list through unrelated saves and shows the old one while a new one loads", async () => {
    let now = 0, asked = 0;
    const cache = new ReadCache(() => now);
    const ask = async () => ++asked;
    const list = () => cache.request("models.list", { view: "all" }, ask);
    expect(await list()).toBe(1);
    // Saving an agent or a topic is not a reason to wait 20 seconds for the models again.
    await cache.request("config.patch", { raw: '{"agents":{"entries":{"x":{"model":{"primary":"a/b"}}}}}' }, async () => ({}));
    await cache.request("agents.update", { agentId: "x" }, async () => ({}));
    expect(await list()).toBe(1);
    // Connecting an AI is.
    await cache.request("openclaw.setup.activate", {}, async () => ({}));
    expect(await list()).toBe(2);
    await cache.request("config.patch", { raw: '{"models":{"providers":{"x":{}}}}' }, async () => ({}));
    expect(await list()).toBe(3);
    // Expired: the old list comes back at once, the new one is there for the next visit.
    now = 300_001;
    expect(await list()).toBe(3);
    expect(asked).toBe(4);
    await Promise.resolve();
    expect(await list()).toBe(4);
    expect(asked).toBe(4);
  });

  it("gives every caller its own copy and does not keep a failure", async () => {
    const cache = new ReadCache(() => 0);
    const first = await cache.request("config.get", {}, async () => ({ agents: ["main"] }));
    first.agents.push("changed by a caller");
    expect(await cache.request("config.get", {}, async () => ({ agents: [] }))).toEqual({ agents: ["main"] });

    let asked = 0;
    const failing = () => cache.request("agents.list", {}, async () => { asked++; throw new Error("gateway is busy"); });
    await expect(failing()).rejects.toThrow("busy");
    await expect(failing()).rejects.toThrow("busy");
    expect(asked).toBe(2);
  });
});
