import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { AlertService, alertKey, runFailure, scrub } from "../src/alerts/alert-service.js";
import { createLogger } from "../src/lib/logger.js";

const quiet = pino({ level: "silent" });

describe("alerts to the owner", () => {
  it("sends an error once, then says how often it came back", async () => {
    const sent: string[] = [];
    let now = Date.UTC(2026, 11, 6, 13, 37);
    const alerts = new AlertService({ send: async (text) => { sent.push(text); }, locale: () => "ru", version: "0.1.45", logger: quiet, now: () => now });
    alerts.report("POST /api/agents → 502", 'step "config.patch" failed: agent "mentor-1" not found');
    alerts.report("POST /api/agents → 502", 'step "config.patch" failed: agent "mentor-2" not found');
    alerts.report("POST /api/telegram/bots → 504", "gateway did not answer config.patch in time");
    // The first goes at once; the rest of the hour comes as one list.
    expect(sent).toHaveLength(1);
    expect(sent[0]!.split("\n")).toEqual(["🚨 ClawDesk: ошибка", "POST /api/agents → 502", 'step "config.patch" failed: agent "mentor-1" not found', "v0.1.45 · 2026-12-06 13:37 UTC"]);
    now += 31 * 60_000;
    alerts.report("POST /api/agents → 502", 'step "config.patch" failed: agent "mentor-3" not found');
    alerts.report('agent "main": a run failed', "You've reached your Codex subscription usage limit.");
    expect(sent).toHaveLength(1);
    now += 30 * 60_000;
    alerts.flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("ещё ошибок за час — 3");
    expect(sent[1]).toContain("• POST /api/telegram/bots → 504: gateway did not answer");
    expect(sent[1]).toContain("Повторилась ещё 1 раз");
    expect(sent[1]).toContain("добавьте запасную модель");
    alerts.flush();
    expect(sent).toHaveLength(2);
  });

  it("never throws: not when Telegram is down, not when the locale cannot be read", async () => {
    const down = new AlertService({ send: async () => { throw new Error("no_owner"); }, locale: () => "en", version: "1", logger: quiet });
    expect(() => down.report("x")).not.toThrow();
    const broken = new AlertService({ send: async () => {}, locale: () => { throw new Error("db closed"); }, version: "1", logger: quiet });
    expect(() => broken.report("x")).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
  });

  it("keeps secrets out of the chat", () => {
    expect(scrub("getMe failed for bot 7712345678:AAHk3-fakefakefakefakefakefakefake_tok")).not.toContain("AAHk3");
    expect(scrub('headers: {"authorization":"Bearer abc.def.ghi"}')).not.toContain("abc.def");
    expect(scrub("apiKey=sk-live-123 next")).toBe("apiKey=[hidden] next");
    expect(scrub("device ff6f9d2510e7574ed4e49a91a95309e2f9654b8f5edb65558fe7909b76017d6f")).toBe("device [hidden]");
    expect(scrub('agent "mentor-put-v-google" not found')).toBe('agent "mentor-put-v-google" not found');
  });

  it("counts two occurrences with other ids as one error", () => {
    expect(alertKey("POST /api/agents → 502", 'agent "a-1" not found')).toBe(alertKey("POST /api/agents → 502", 'agent "b-22" not found'));
    expect(alertKey("POST /api/agents → 502", "x")).not.toBe(alertKey("POST /api/sources → 502", "x"));
  });

  it("reports a run that ended in an error, and nothing else the Gateway says", () => {
    const failed = { event: "chat", payload: { sessionKey: "agent:moy-stilist:telegram:group:-100:topic:867", runId: "r", state: "error", errorMessage: "The configured model is unavailable from the provider" } };
    expect(runFailure(failed)).toEqual(['agent "moy-stilist": a run failed', "The configured model is unavailable from the provider"]);
    expect(runFailure({ event: "chat", payload: { sessionKey: "agent:main:clawdesk-ask-1f2e", state: "error" } })).toEqual([`agent "main": a run failed (a junior agent's question to it)`, ""]);
    for (const quiet of [{ event: "chat", payload: { ...failed.payload, state: "final" } }, { event: "agent", payload: failed.payload }, { event: "chat", payload: { state: "error" } }, { event: "tick" }]) {
      expect(runFailure(quiet)).toBeNull();
    }
  });

  it("the logger reports errors, and only errors", () => {
    const seen: [string, string][] = [];
    const lines: string[] = [];
    const logger = createLogger("info", (message, detail) => seen.push([message, detail]));
    // Same instance, another stream: the hook must not stop the record from being written.
    const out = pino({ level: "info", hooks: (logger as unknown as { [k: symbol]: unknown })[pino.symbols.hooksSym] as pino.LoggerOptions["hooks"] }, new Writable({ write(chunk, _enc, done) { lines.push(String(chunk)); done(); } }));
    out.warn("startup repair failed");
    out.error({ err: new Error("disk is full") }, "backup failed");
    out.child({ component: "x" }).error("plain message");
    expect(seen).toEqual([["backup failed", "disk is full"], ["plain message", ""]]);
    expect(lines).toHaveLength(3);
  });
});
