import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { AlertService, type AlertState, isFollowUpFailure, OutageWatch } from "../src/alerts/alert-service.js";
import { openDb } from "../src/db/client.js";
import { alertsEnabled, registerAlertRoutes } from "../src/routes/alerts.js";

const MIN = 60_000;

describe("alerts: the switch, the list and Gateway outages", () => {
  it("reports an outage when it is over, and only a long one", () => {
    const watch = new OutageWatch();
    expect(watch.check("connected", null, 0)).toBeNull();
    // A restart after a config change: under three minutes, not worth a message.
    expect(watch.check("disconnected", "socket closed", 1 * MIN)).toBeNull();
    expect(watch.check("connected", null, 2 * MIN)).toBeNull();
    // A real outage: nothing while it lasts (Telegram goes through the Gateway), one alert when it ends.
    expect(watch.check("disconnected", "connect ECONNREFUSED", 10 * MIN)).toBeNull();
    expect(watch.check("connecting", null, 20 * MIN)).toBeNull();
    expect(watch.check("connected", null, 25 * MIN)).toEqual(["the Gateway was unreachable for 15 min", "connect ECONNREFUSED"]);
    expect(watch.check("connected", null, 26 * MIN)).toBeNull();
  });

  it("a failed follow-up after an agent's answer is listed, not sent", () => {
    const sent: string[] = [];
    const alerts = new AlertService({ send: async (text) => { sent.push(text); }, locale: () => "en", version: "1", logger: pino({ level: "silent" }) });
    for (const detail of ["prepared model runtime plugin generation was superseded for /data/agents/mentor/agent", "Session abc already has an active turn claim", "The configured model is unavailable"]) {
      alerts.report('agent "mentor": a run failed', detail, !isFollowUpFailure(detail));
    }
    expect(alerts.recent()).toHaveLength(3);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("unavailable");
  });

  it("a restart keeps the list and does not tell the same error again", () => {
    let saved: AlertState | null = null;
    const store = { load: () => saved, save: (state: AlertState) => { saved = structuredClone(state); } };
    const sent: string[] = [];
    const make = () => new AlertService({ send: async (text) => { sent.push(text); }, locale: () => "en", version: "1", logger: pino({ level: "silent" }), now: () => 5 * MIN, store });
    make().report("POST /api/agents → 502", "first");
    const restarted = make();
    expect(restarted.recent().map((a) => a.what)).toEqual(["POST /api/agents → 502"]);
    restarted.report("POST /api/agents → 502", "first");
    expect(sent).toHaveLength(1);
  });

  it("switched off: listed in the panel, not sent; the switch is kept in the database", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawdesk-alerts-"));
    const { db, close } = openDb(path.join(dir, "panel.sqlite"));
    try {
      const sent: string[] = [];
      let now = 1_000;
      const alerts = new AlertService({ send: async (text) => { sent.push(text); }, locale: () => "en", version: "1", logger: pino({ level: "silent" }), now: () => now, enabled: () => alertsEnabled(db) });
      const app = Fastify();
      registerAlertRoutes(app, { alerts, db });

      expect((await app.inject("/api/system/alerts")).json()).toEqual({ enabled: true, recent: [] });
      alerts.report("POST /api/agents → 502", "first");
      expect(sent).toHaveLength(1);

      const off = await app.inject({ method: "POST", url: "/api/system/alerts", payload: { enabled: false } });
      expect(off.json().enabled).toBe(false);
      now += 1;
      alerts.report("POST /api/telegram/bots → 504", "second token=abc123");
      expect(sent).toHaveLength(1);
      const listed = (await app.inject("/api/system/alerts")).json();
      expect(listed.recent.map((a: { what: string }) => a.what)).toEqual(["POST /api/telegram/bots → 504", "POST /api/agents → 502"]);
      // The list is shown in a browser: secrets are cut there too.
      expect(listed.recent[0].detail).toBe("second token=[hidden]");

      expect((await app.inject({ method: "POST", url: "/api/system/alerts", payload: { enabled: "yes" } })).statusCode).toBeGreaterThanOrEqual(400);
      expect(alertsEnabled(db)).toBe(false);
    } finally {
      close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps only the last twenty", () => {
    const alerts = new AlertService({ send: async () => {}, locale: () => "en", version: "1", logger: pino({ level: "silent" }) });
    for (const letter of "abcdefghijklmnopqrstuvwxyz") alerts.report(`error ${letter}`);
    expect(alerts.recent()).toHaveLength(20);
    expect(alerts.recent()[0]!.what).toBe("error z");
  });
});
