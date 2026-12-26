// Contract smoke test against a LIVE OpenClaw Gateway: the RPCs ClawDesk relies on, called the way the
// panel calls them, with the panel's own gateway client. Unit tests use shapes captured from one
// OpenClaw version; this catches a release that changes them.
//
// Runs inside the panel container (it shares the Gateway's loopback, so pairing is silent, as for the
// panel itself) — see deploy/scripts/contract.sh:
//   node dist/contract/smoke.js
// Env: GATEWAY_URL, OPENCLAW_GATEWAY_TOKEN, OPENCLAW_EXPECTED_VERSION (deploy/openclaw.version).
//
// A chat turn goes to a stub OpenAI-compatible model served by this script on loopback, so no real
// provider or key is needed. Everything it creates is removed again.

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { EventFrame } from "@openclaw/gateway-protocol/frame-guards";
import { strToU8, zipSync } from "fflate";
import { ChatService } from "../chat/chat-service.js";
import { openDb } from "../db/client.js";
import { patchConfig } from "../gateway/config-patch.js";
import { deleteAgentInGateway } from "../provision/create-agent.js";
import { loadOrCreateDeviceIdentity } from "../gateway/device-identity.js";
import { GatewayService, PANEL_OPERATOR_SCOPES } from "../gateway/gateway-service.js";
import { DeviceTokenStore } from "../gateway/token-store.js";
import { createLogger } from "../lib/logger.js";
import { LibraryService } from "../library/library-service.js";
import { MemoryNoteService } from "../library/memory-note-service.js";
import { ReminderService } from "../schedules/reminder-service.js";
import { SpaceService } from "../space/space-service.js";
import { PANEL_VERSION } from "../version.js";
import { ASK_MAIN_PLUGIN, communicationReplacePaths, JUNIOR_SANDBOX_TOOLS, mainPluginPatch, SCHEDULE_GUARD_PLUGIN } from "../provision/agent-communication.js";
import { clearSessionPins } from "../ai-setup/model-chain.js";
import { REQUESTS_PLUGIN, requestsPluginPatch } from "../company/work-requests-config.js";
import { ownSkillMd, zipSkillMd } from "../skills/skill-archive.js";
import { telegramSendRequest } from "../telegram/telegram-service.js";
import { PANEL_METHODS } from "./panel-methods.js";

/** The Gateway refusing the call itself, not its delivery: a wrong field, a missing one, no agent named, no such method. */
const SHAPE_REFUSED = /invalid .*params|unexpected property|must have required property|no explicit owner|pass agentid|unknown method/i;

const PROVIDER = "clawdesk-contract";
const MODEL = "echo";
/** A prompt with this mark makes the stub model call the message tool, as an agent did in a scheduled run (12.11.2026). */
const GUARD_MARK = "CONTRACT-GUARD";
const REPLY = `contract-ok-${randomUUID().slice(0, 8)}`;

type Step = { name: string; ok: boolean; ms: number; error?: string };
const steps: Step[] = [];

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  try {
    const result = await run();
    steps.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`✓ ${name} (${Date.now() - t0} ms)`);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    steps.push({ name, ok: false, ms: Date.now() - t0, error: message });
    console.error(`✗ ${name}: ${message}`);
    throw error;
  }
}

type StubMessage = { role?: string; content?: unknown };
type StubBody = { stream?: boolean; messages?: StubMessage[]; tools?: { function?: { name?: string } }[] };
/** What the stub saw of the message tool: whether it was offered, and the tool results that came back. */
type GuardSeen = { offered: boolean; results: string[] };

/**
 * OpenAI-compatible chat completions that answer REPLY (streamed or not). For a prompt with GUARD_MARK it first
 * calls the message tool, the way an agent sent a reminder itself in a scheduled run.
 */
function startStubModel(): Promise<{ server: http.Server; port: number; requests: unknown[]; guard: GuardSeen }> {
  const requests: unknown[] = [];
  const guard: GuardSeen = { offered: false, results: [] };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      if (req.method === "GET" && req.url?.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: MODEL, object: "model", owned_by: "clawdesk" }] }));
        return;
      }
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
        res.writeHead(404).end();
        return;
      }
      const body = JSON.parse(raw || "{}") as StubBody;
      requests.push(body);
      const id = `chatcmpl-${randomUUID()}`;
      const created = Math.floor(Date.now() / 1000);
      const usage = { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 };
      const messages = body.messages ?? [];
      const marked = messages.some((m) => m.role === "user" && text(m.content).includes(GUARD_MARK));
      const toolResults = messages.filter((m) => m.role === "tool").map((m) => text(m.content));
      const offered = (body.tools ?? []).some((tool) => tool.function?.name === "message");
      if (marked) { guard.offered ||= offered; guard.results.push(...toolResults); }
      if (marked && offered && !toolResults.length) {
        const call = { id: `call_${randomUUID().slice(0, 8)}`, type: "function", function: { name: "message", arguments: JSON.stringify({ action: "send", message: REPLY }) } };
        if (!body.stream) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id, object: "chat.completion", created, model: MODEL, choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [call] }, finish_reason: "tool_calls" }], usage }));
          return;
        }
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        const send = (choices: unknown[], extra: object = {}) => res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: MODEL, choices, ...extra })}\n\n`);
        send([{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, ...call }] }, finish_reason: null }]);
        send([{ index: 0, delta: {}, finish_reason: "tool_calls" }], { usage });
        res.end("data: [DONE]\n\n");
        return;
      }
      if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id, object: "chat.completion", created, model: MODEL, choices: [{ index: 0, message: { role: "assistant", content: REPLY }, finish_reason: "stop" }], usage }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const chunk = (choices: unknown[], extra: object = {}) => res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: MODEL, choices, ...extra })}\n\n`);
      chunk([{ index: 0, delta: { role: "assistant", content: REPLY }, finish_reason: null }]);
      chunk([{ index: 0, delta: {}, finish_reason: "stop" }], { usage });
      res.end("data: [DONE]\n\n");
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port, requests, guard })));
}

const text = (value: unknown) => JSON.stringify(value);

async function main(): Promise<void> {
  const url = process.env.GATEWAY_URL ?? "ws://127.0.0.1:18789";
  const expected = process.env.OPENCLAW_EXPECTED_VERSION?.trim() || null;
  // A device of its own, so the test never touches the panel's pairing.
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "clawdesk-contract-"));
  const gateway = new GatewayService({
    url,
    sharedToken: process.env.OPENCLAW_GATEWAY_TOKEN,
    identity: loadOrCreateDeviceIdentity(dataDir),
    tokens: new DeviceTokenStore(dataDir),
    clientVersion: PANEL_VERSION,
    logger: createLogger(process.env.LOG_LEVEL ?? "warn"),
  });
  const stub = await startStubModel();
  let agentId: string | null = null;
  let cronId: string | null = null;
  let pluginsPatched = false;
  /**
   * The panel's own params where a real result is not possible here (no Telegram, no provider login, no GitHub
   * sign-in): a delivery or "not found" error is fine, a refusal of the call itself is not.
   */
  const shapeAccepted = async (method: string, params: Record<string, unknown>, timeoutMs = 30_000) => {
    const error = await gateway.request(method, params, { timeoutMs }).then(() => null, (failure: Error) => failure.message);
    console.log(`    ${method}: ${error ?? "accepted"}`);
    assert.ok(error === null || !SHAPE_REFUSED.test(error), `${method} refused the panel's call: ${error}`);
  };

  try {
    await step("connect (silent loopback pairing, operator scopes)", async () => {
      gateway.start();
      await gateway.waitUntilConnected(60_000);
      const hello = gateway.hello!;
      assert.equal(typeof hello.server.version, "string");
      assert.equal(typeof hello.protocol, "number");
      for (const scope of PANEL_OPERATOR_SCOPES) assert.ok(hello.auth.scopes.includes(scope), `scope ${scope} not granted: ${text(hello.auth.scopes)}`);
      console.log(`  OpenClaw ${hello.server.version}, protocol ${hello.protocol}`);
      if (expected) assert.equal(hello.server.version, expected, "the Gateway runs another OpenClaw than deploy/openclaw.version");
    });

    await step(`hello.features.methods offers all ${PANEL_METHODS.length} RPCs the panel calls`, async () => {
      const offered = new Set(gateway.hello!.features.methods);
      // Some methods work without being advertised (sessions.usage on 2026.8.35): those only fail when the call is unknown.
      const unlisted = PANEL_METHODS.filter((method) => !offered.has(method));
      const missing: string[] = [];
      for (const method of unlisted) {
        const error = await gateway.request(method, {}, { timeoutMs: 30_000 }).then(() => null, (failure: Error) => failure.message);
        if (error && /unknown method/i.test(error)) missing.push(method);
      }
      if (unlisted.length) console.log(`    not advertised but answering: ${unlisted.filter((m) => !missing.includes(m)).join(", ") || "none"}`);
      assert.deepEqual(missing, [], `the Gateway no longer offers: ${missing.join(", ")}`);
    });

    // OpenClaw 2026.11 loads the model catalog after start: the first models.list can be empty for a few seconds.
    const modelsWhenLoaded = async () => {
      for (let attempt = 0; ; attempt++) {
        const res = await gateway.request<{ models?: unknown }>("models.list", { view: "all" });
        if ((Array.isArray(res.models) && res.models.length) || attempt >= 15) return res;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    };
    await step("read-only RPCs, the panel's params and the fields it reads", async () => {
      const today = new Date().toISOString().slice(0, 10);
      const [execQueue, pluginQueue, history, audit, channels, models, auth, sessions, usage, skills, detect] = await Promise.all([
        gateway.request<unknown>("exec.approval.list", {}),
        gateway.request<unknown>("plugin.approval.list", {}),
        gateway.request<{ items?: unknown }>("approval.history", { limit: 20 }),
        gateway.request<{ events?: unknown }>("audit.list", { limit: 50 }),
        gateway.request<unknown>("channels.status", {}),
        modelsWhenLoaded(),
        gateway.request<{ providers?: unknown }>("models.authStatus", { agentId: "main" }),
        gateway.request<{ sessions?: unknown }>("sessions.list", { limit: 500 }),
        gateway.request<{ aggregates?: { daily?: unknown } }>("sessions.usage", { agentScope: "all", startDate: today, endDate: today, mode: "specific", timeZone: "UTC", limit: 500 }),
        gateway.request<{ skills?: unknown }>("skills.status", { agentId: "main" }, { timeoutMs: 30_000 }),
        gateway.request<unknown>("openclaw.setup.detect", { agentId: "main" }, { timeoutMs: 60_000 }),
      ]);
      assert.ok(Array.isArray(execQueue), `exec.approval.list is not an array: ${text(execQueue).slice(0, 200)}`);
      assert.ok(Array.isArray(pluginQueue), `plugin.approval.list is not an array: ${text(pluginQueue).slice(0, 200)}`);
      assert.ok(Array.isArray(history.items ?? []), "approval.history items is not an array");
      assert.ok(Array.isArray(audit.events), `audit.list has no events array: ${text(audit).slice(0, 200)}`);
      assert.equal(typeof channels, "object");
      assert.ok(Array.isArray(models.models) && models.models.length > 0, "models.list has no models");
      assert.ok(Array.isArray(auth.providers ?? []), "models.authStatus providers is not an array");
      assert.ok(Array.isArray(sessions.sessions), "sessions.list has no sessions array");
      assert.ok(Array.isArray(usage.aggregates?.daily), `sessions.usage has no daily totals: ${text(usage).slice(0, 200)}`);
      assert.ok(Array.isArray(skills.skills), "skills.status has no skills array");
      assert.equal(typeof detect, "object");
      await shapeAccepted("channels.pairing.list", { channel: "telegram" });
      await shapeAccepted("tools.github.status", { agentId: "main", selectedScope: "agent" });
    });

    await step("exec.approvals.get + set (the same file back, as the approvals page writes)", async () => {
      const snap = await gateway.request<{ hash?: string; file?: unknown }>("exec.approvals.get", {});
      assert.equal(typeof snap.hash, "string", "exec.approvals.get has no hash (set needs baseHash)");
      assert.equal(typeof snap.file, "object");
      await gateway.request("exec.approvals.set", { file: snap.file, baseHash: snap.hash });
    });

    await step("secrets.store.set + secrets.store.delete", async () => {
      const name = "CLAWDESK_CONTRACT_SECRET";
      await gateway.request("secrets.store.set", { name, value: randomUUID(), kind: "secret", allowedHosts: ["127.0.0.1"] });
      await gateway.request("secrets.store.delete", { name });
    });

    await step("wizard.start + wizard.cancel (model setup)", async () => {
      const started = await gateway.request<{ sessionId?: string }>("wizard.start", { mode: "local", flow: "setup" });
      assert.equal(typeof started.sessionId, "string", `wizard.start has no sessionId: ${text(started).slice(0, 200)}`);
      await gateway.request("wizard.cancel", { sessionId: started.sessionId });
    });

    // No provider login, GitHub sign-in or ClawHub package here: only that each call's shape is still accepted.
    await step("setup, install and sign-in RPCs accept the panel's params", async () => {
      const version = gateway.hello!.server.version;
      await shapeAccepted("openclaw.setup.verify", { agentId: "main" }, 90_000);
      await shapeAccepted("models.authLogout", { provider: "google", agentId: "main" });
      await shapeAccepted("tools.github.configure", { scope: "agent", agentId: "main", mode: "inherit" });
      await shapeAccepted("tools.github.authorize.poll", { requestId: `github-device-${randomUUID().replaceAll("-", "")}` });
      await shapeAccepted("skills.search", { query: "clawdesk-contract", limit: 20 });
      await shapeAccepted("skills.install", { agentId: "main", source: "clawhub", slug: "clawdesk-contract-missing", timeoutMs: 30_000 }, 45_000);
      await shapeAccepted("plugins.install", { source: "clawhub", packageName: "@clawdesk/contract-missing", version }, 60_000);
      await shapeAccepted("channels.pairing.approve", { channel: "telegram", accountId: "default", requestId: randomUUID(), notify: true, bootstrapCommandOwner: true });
    });

    await step("agents.list", async () => {
      const list = await gateway.request<{ defaultId?: string; agents?: { id: string }[] }>("agents.list", {});
      assert.ok(Array.isArray(list.agents), `no agents array: ${text(list)}`);
      assert.equal(typeof list.defaultId, "string");
      assert.ok(list.agents.some((a) => a.id === "main"), "no main agent");
    });

    await step("config.get", async () => {
      const result = await gateway.request<{ hash?: string; config?: unknown }>("config.get", {});
      assert.equal(typeof result.hash, "string", "config.get has no hash (patches need baseHash)");
      assert.equal(typeof result.config, "object");
    });

    await step("config.patch (models.providers, as free models do)", async () => {
      await patchConfig(gateway, {
        models: {
          providers: {
            [PROVIDER]: {
              baseUrl: `http://127.0.0.1:${stub.port}/v1`,
              api: "openai-completions",
              apiKey: "contract-stub",
              models: [{ id: MODEL, name: "Contract echo", contextWindow: 32768, maxTokens: 1024 }],
            },
          },
        },
      }, { note: "ClawDesk contract test" });
      const { config } = await gateway.request<{ config?: { models?: { providers?: Record<string, unknown> } } }>("config.get", {});
      assert.ok(config?.models?.providers?.[PROVIDER], "patched provider not in config");
    });

    await step("plugins.list", async () => {
      const result = await gateway.request<{ plugins?: { id: string; installed?: boolean }[] }>("plugins.list", {});
      assert.ok(Array.isArray(result.plugins) && result.plugins.length > 0, `no plugins: ${text(result).slice(0, 300)}`);
      assert.ok(result.plugins.every((p) => typeof p.id === "string"));
    });

    agentId = await step("agents.create + agents.update (name, model)", async () => {
      const created = await gateway.request<{ agentId: string }>("agents.create", { name: `contract-${randomUUID().slice(0, 6)}` });
      assert.equal(typeof created.agentId, "string");
      await gateway.request("agents.update", { agentId: created.agentId, name: "Contract test", model: `${PROVIDER}/${MODEL}` });
      const list = await gateway.request<{ agents: { id: string; model?: { primary?: string } }[] }>("agents.list", {});
      const agent = list.agents.find((a) => a.id === created.agentId);
      assert.ok(agent, "created agent not listed");
      assert.equal(agent.model?.primary, `${PROVIDER}/${MODEL}`);
      return created.agentId;
    });

    await step("agents.files.set + agents.files.get", async () => {
      const content = `# Contract\n\nAnswer briefly. ${REPLY}\n`;
      await gateway.request("agents.files.set", { agentId, name: "SOUL.md", content });
      const read = await gateway.request<{ file?: { content?: string } }>("agents.files.get", { agentId, name: "SOUL.md" });
      assert.equal(read.file?.content, content);
    });

    cronId = await step("cron.add + cron.list", async () => {
      const job = await gateway.request<{ id: string }>("cron.add", {
        name: `${agentId}:contract-${randomUUID().slice(0, 8)}`,
        displayName: "Contract test",
        agentId,
        enabled: false,
        schedule: { kind: "cron", expr: "0 9 * * *", tz: "UTC" },
        sessionTarget: "isolated",
        wakeMode: "now",
        payload: { kind: "agentTurn", message: "contract" },
        delivery: { mode: "none" },
      });
      assert.equal(typeof job.id, "string");
      const page = await gateway.request<{ jobs?: { id: string }[]; total?: number; hasMore?: boolean }>("cron.list", { includeDisabled: true, limit: 100, offset: 0, includeDeliveryPreviews: false });
      assert.ok(Array.isArray(page.jobs), `no jobs array: ${text(page).slice(0, 300)}`);
      assert.equal(typeof page.total, "number");
      assert.equal(typeof page.hasMore, "boolean");
      assert.ok(page.jobs.some((j) => j.id === job.id), "added job not listed");
      return job.id;
    });

    await step("cron.update (resume, pause, as the budget does)", async () => {
      const enabled = async () => (await gateway.request<{ jobs: { id: string; enabled?: boolean }[] }>("cron.list", { includeDisabled: true, limit: 100, offset: 0, includeDeliveryPreviews: false }))
        .jobs.find((job) => job.id === cronId)?.enabled;
      await gateway.request("cron.update", { id: cronId, patch: { enabled: true } });
      assert.equal(await enabled(), true, "cron.update did not resume the job");
      await gateway.request("cron.update", { id: cronId, patch: { enabled: false } });
      assert.equal(await enabled(), false, "cron.update did not pause the job");
    });

    await step("cron.remove", async () => {
      await gateway.request("cron.remove", { id: cronId });
      cronId = null;
    });

    // Live bug of 12.11.2026: an agent sent a reminder itself in a scheduled run and OpenClaw delivered its
    // answer too, so every reminder arrived twice. The panel's schedule guard blocks the message tool there.
    // Also the shapes the panel relies on: cron.run (Run now), cron.runs (history) and the "cron" event
    // (the change stream, apps/bff/src/changes/change-bus.ts).
    await step("scheduled run: cron.run, cron.runs, cron event; the agent does not send messages itself", async () => {
      const plugins = await gateway.request<{ plugins?: { id: string }[] }>("plugins.list", {});
      assert.ok(plugins.plugins?.some((p) => p.id === SCHEDULE_GUARD_PLUGIN), `${SCHEDULE_GUARD_PLUGIN} not loaded: the panel adds it at startup`);
      const job = await gateway.request<{ id: string }>("cron.add", {
        name: `${agentId}:contract-guard-${randomUUID().slice(0, 8)}`,
        displayName: "Contract guard",
        agentId,
        enabled: true,
        // Once a year, far from now: only cron.run starts it.
        schedule: { kind: "cron", expr: "0 9 1 1 *", tz: "UTC" },
        sessionTarget: "isolated",
        wakeMode: "now",
        payload: { kind: "agentTurn", message: `${GUARD_MARK} Remind me to drink water.` },
        delivery: { mode: "none" },
      });
      cronId = job.id;
      let cronEvents = 0;
      const off = gateway.onEvent((event: EventFrame) => { if (event.event === "cron") cronEvents++; });
      const calls = stub.requests.length;
      try {
        await gateway.request("cron.run", { id: job.id }, { timeoutMs: 60_000 });
        type Entry = { jobId: string; action: string; status?: string; error?: string };
        let finished: Entry | undefined;
        for (const deadline = Date.now() + 120_000; !finished && Date.now() < deadline;) {
          const runs = await gateway.request<{ entries?: Entry[] }>("cron.runs", { scope: "job", id: job.id, limit: 5, sortDir: "desc" });
          assert.ok(Array.isArray(runs.entries), `no entries array: ${text(runs).slice(0, 300)}`);
          finished = runs.entries.find((entry) => entry.jobId === job.id && entry.action === "finished");
          if (!finished) await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        assert.ok(finished, "the scheduled run did not finish within 120 s");
        assert.equal(finished.status, "ok", `scheduled run ended ${finished.status}: ${finished.error ?? ""}`);
        assert.ok(stub.requests.length > calls, "the scheduled run never called the model");
        assert.ok(cronEvents > 0, "no \"cron\" event during a scheduled run: the panel's change stream listens for it");
        if (stub.guard.offered) {
          assert.ok(stub.guard.results.some((result) => result.includes("scheduled run")), `the message tool was not blocked in a scheduled run (reminders would arrive twice): ${text(stub.guard.results).slice(0, 300)}`);
        } else {
          console.log("    the message tool was not offered in this run, so there was nothing to block");
        }
      } finally {
        off();
        await gateway.request("cron.remove", { id: job.id }).catch(() => undefined);
        cronId = null;
      }
    });

    await step("chat.send → final reply from the stub model + chat.history", async () => {
      const sessionKey = `agent:${agentId}:main`;
      const final = new Promise<{ state?: string; errorMessage?: string }>((resolve, reject) => {
        const timer = setTimeout(() => { off(); reject(new Error("no final chat event within 120 s")); }, 120_000);
        const off = gateway.onEvent((event: EventFrame) => {
          const payload = event.payload as { sessionKey?: string; state?: string; errorMessage?: string } | undefined;
          if (event.event !== "chat" || payload?.sessionKey !== sessionKey) return;
          if (["final", "error", "aborted"].includes(payload.state ?? "")) {
            clearTimeout(timer);
            off();
            resolve(payload);
          }
        });
      });
      await gateway.request("chat.send", { sessionKey, agentId, message: "Reply with the word from your SOUL.md.", idempotencyKey: randomUUID() }, { timeoutMs: 60_000 });
      const done = await final;
      assert.equal(done.state, "final", `chat ended ${done.state}: ${done.errorMessage ?? text(done).slice(0, 300)}`);
      assert.ok(stub.requests.length > 0, "the Gateway never called the model");
      const history = await gateway.request<{ messages?: { role: string; content: unknown }[] }>("chat.history", { sessionKey, agentId, limit: 10 });
      assert.ok(Array.isArray(history.messages), "no messages array");
      assert.ok(history.messages.some((m) => m.role === "assistant" && text(m.content).includes(REPLY)), `stub reply not in history: ${text(history.messages).slice(0, 400)}`);
      // Stop on a finished turn: the panel's Stop button may arrive late, and that must not fail.
      await gateway.request("chat.abort", { sessionKey, agentId });
    });

    await step("model change: a chat's own model is cleared, the model check answers, juniors' tools exist", async () => {
      const sessionKey = `agent:${agentId}:main`;
      const listed = await gateway.request<{ sessions?: Record<string, unknown>[] }>("sessions.list", { limit: 500 });
      const row = listed.sessions?.find((s) => s.key === sessionKey);
      assert.ok(row, `sessions.list has no row for ${sessionKey}: ${text(listed.sessions?.map((s) => s.key)).slice(0, 300)}`);
      // The panel reads this field to find chats that hold their own model (ai-setup/model-chain.ts).
      assert.ok("modelOverrideSource" in row, `sessions.list rows have no modelOverrideSource: ${Object.keys(row).join(", ")}`);
      await gateway.request("sessions.patch", { key: sessionKey, model: null });
      assert.deepEqual(await clearSessionPins(gateway, [agentId!]), [], "a chat without its own model was reported as changed");
      const check = await gateway.request<{ ok?: unknown; modelRef?: unknown; error?: unknown }>("openclaw.setup.verify", { agentId }, { timeoutMs: 90_000 });
      assert.equal(typeof check.ok, "boolean", `openclaw.setup.verify: ${text(check).slice(0, 200)}`);
      assert.equal(typeof (check.ok ? check.modelRef : check.error), "string", `openclaw.setup.verify: ${text(check).slice(0, 200)}`);
      // Names the sandbox policy is given for junior agents: a renamed tool would be allowed under a name nothing has.
      const catalog = await gateway.request<{ groups?: { tools?: { id: string }[] }[] }>("tools.catalog", { agentId, includePlugins: true });
      const tools = new Set((catalog.groups ?? []).flatMap((group) => (group.tools ?? []).map((tool) => tool.id)));
      assert.deepEqual(JUNIOR_SANDBOX_TOOLS.filter((tool) => !tools.has(tool)), [], `tools missing from tools.catalog (has: ${[...tools].join(", ").slice(0, 600)})`);
    });

    await step("own skill: skills.upload.begin/chunk/commit + skills.install (upload)", async () => {
      await patchConfig(gateway, (config) => ((config as { skills?: { install?: { allowUploadedArchives?: boolean } } }).skills?.install?.allowUploadedArchives === true ? null : { skills: { install: { allowUploadedArchives: true } } }), { note: "ClawDesk contract test" });
      const slug = `contract-${randomUUID().slice(0, 6)}`;
      const archive = zipSkillMd(ownSkillMd({ slug, name: "Contract skill", description: "Contract test skill", instructions: "Say hello." }));
      const sha256 = createHash("sha256").update(archive).digest("hex");
      const { uploadId } = await gateway.request<{ uploadId: string }>("skills.upload.begin", { kind: "skill-archive", slug, sizeBytes: archive.length, sha256, force: true });
      assert.equal(typeof uploadId, "string");
      await gateway.request("skills.upload.chunk", { uploadId, offset: 0, dataBase64: archive.toString("base64") });
      await gateway.request("skills.upload.commit", { uploadId, sha256 });
      await gateway.request("skills.install", { agentId, source: "upload", uploadId, slug, force: true, sha256, timeoutMs: 60_000 }, { timeoutMs: 75_000 });
      const status = await gateway.request<{ skills?: { name?: string; baseDir?: string }[] }>("skills.status", { agentId }, { timeoutMs: 30_000 });
      assert.ok(status.skills?.some((skill) => skill.name === slug || skill.baseDir?.endsWith(`/${slug}`)), `uploaded skill not in skills.status: ${text(status.skills?.map((s) => s.name)).slice(0, 300)}`);
    });

    // The panel adds these plugins by path when an owner turns the feature on; a release that stops loading
    // them silently takes away asking the main agent and company requests.
    await step(`plugins load: ${ASK_MAIN_PLUGIN}, ${REQUESTS_PLUGIN} (the panel's config patches)`, async () => {
      const id = agentId!;
      pluginsPatched = true;
      await patchConfig(gateway, (config) => mainPluginPatch(config as never, [{ id, canAskMain: true }], new Set([id])), { replacePaths: communicationReplacePaths, note: "ClawDesk contract test" });
      await patchConfig(gateway, (config) => requestsPluginPatch(config as never, [id], true), { replacePaths: communicationReplacePaths, note: "ClawDesk contract test" });
      const { plugins } = await gateway.request<{ plugins?: { id: string; state?: string }[] }>("plugins.list", {});
      for (const pluginId of [ASK_MAIN_PLUGIN, REQUESTS_PLUGIN, SCHEDULE_GUARD_PLUGIN]) {
        const plugin = plugins?.find((p) => p.id === pluginId);
        assert.ok(plugin, `${pluginId} not loaded`);
        console.log(`    ${pluginId}: ${plugin.state ?? "listed"}`);
      }
    });

    await step("personal space, named chat with Office attachment, materials, memory and restart", async () => {
      assert.ok(agentId);
      const id = agentId;
      const file = path.join(dataDir, "personal.sqlite");
      const logger = createLogger("warn");
      let opened = openDb(file);
      try {
        const space = new SpaceService({ db: opened.db, logger });
        space.create({ mode: "personal", name: "Contract personal", locale: "en", timezone: "Asia/Dushanbe" });
        const library = new LibraryService(opened.db);
        const chat = new ChatService(gateway, library, opened.db);
        const conversation = await chat.createConversation(id, "Contract document");
        const bytes = zipSync({ "word/document.xml": strToU8('<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Fixture document</w:t></w:r></w:p></w:body></w:document>') });
        const files = [{ fileName: "fixture.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" as const,
          sizeBytes: bytes.length, content: Buffer.from(bytes).toString("base64") }];
        const sendId = randomUUID();
        let off = () => {};
        let timer: ReturnType<typeof setTimeout> | undefined;
        const final = new Promise<void>((resolve, reject) => {
          timer = setTimeout(() => reject(new Error("topic reply timed out")), 120_000);
          off = chat.subscribe(id, (event) => {
            if (event.runId !== sendId) return;
            if (event.type === "final") resolve();
            if (event.type === "error" || event.type === "aborted") reject(new Error("topic did not finish: " + text(event)));
          }, conversation.id);
        });
        // A rejected send has no terminal event. Ensure its timer and listener always go away.
        void final.catch(() => {});
        try {
          const sent = await chat.send(id, "Read the document.", files, sendId, conversation.id);
          assert.equal(sent.reads[0]?.state, "read");
          await final;
          assert.deepEqual(await chat.send(id, "Read the document.", files, sendId, conversation.id), sent);
          const topic = await chat.history(id, 60, conversation.id, sendId);
          assert.equal(topic.acceptedSend, true);
          assert.ok(topic.messages.some((message) => message.role === "assistant" && message.text.includes(REPLY)));
        } finally { clearTimeout(timer); off(); }
        assert.ok(!(await chat.history(id)).messages.some((message) => message.text.includes("Fixture document")));
        const material = library.recent(id)[0]!;
        assert.equal(library.recent(id).length, 1);
        assert.equal(library.material(material.id)?.text.trim(), "Fixture document");
        const notes = new MemoryNoteService({ db: opened.db, gateway, logger });
        assert.equal((await notes.add(id, { text: "Fixture owner fact" })).applied, true);
        const dueAt = Date.now() + 60_000;
        const reminderDeps = { gateway, telegram: { ownerDelivery: () => null }, mode: () => "personal", now: () => dueAt };
        new ReminderService({ ...reminderDeps, db: opened.db }).create({ requestId: randomUUID(), text: "Fixture reminder", dueAt, timeZone: "Asia/Dushanbe" });
        opened.close();
        opened = openDb(file);
        const restarted = new ReminderService({ ...reminderDeps, db: opened.db });
        restarted.recover();
        await restarted.tick();
        assert.equal(restarted.list().reminders[0]?.reason, "owner_not_connected");
        assert.equal(new MemoryNoteService({ db: opened.db, gateway, logger }).list(id).applied, true);
        assert.equal(new ChatService(gateway, undefined, opened.db).conversations(id)[0]?.id, conversation.id);
      } finally { opened.close(); }
    });

    // The panel's own Telegram calls, in a Gateway with several agents. Telegram is not connected here, so a
    // delivery error is expected; a refusal of the call's shape is not (2026.8.35 broke both, unnoticed).
    await step("send + message.action (Telegram, the panel's params)", async () => {
      const shapes = [
        telegramSendRequest("default", agentId!, { to: "100000001", message: "contract" }, [], randomUUID()),
        telegramSendRequest("default", agentId!, { to: "100000001", message: "contract" }, [{ label: "OK", data: "cdreq:contract", style: "success" }], randomUUID()),
        telegramSendRequest("default", "main", { to: "-1000000000001", threadId: "7", message: "contract" }, [{ label: "OK", data: "cdreq:contract" }], randomUUID()),
      ];
      for (const { method, params } of shapes) {
        const error = await gateway.request(method, params).then(() => null, (failure: Error) => failure.message);
        console.log(`    ${method}${(params as { params?: unknown }).params ? " (buttons)" : ""}: ${error ?? "accepted"}`);
        assert.ok(error === null || !SHAPE_REFUSED.test(error), `${method} refused the panel's call: ${error}`);
      }
    });

    await step("gateway.restart.request + reconnect (as after a provider install)", async () => {
      const generation = gateway.generation;
      // The socket may close before the reply arrives; the reconnect is the real check.
      await gateway.request("gateway.restart.request", { reason: "clawdesk: contract test" }, { timeoutMs: 10_000 }).catch(() => undefined);
      await gateway.waitForReconnect(generation);
      const list = await gateway.request<{ agents: { id: string }[] }>("agents.list", {});
      assert.ok(list.agents.some((a) => a.id === agentId), "the test agent is gone after a restart");
    });

    await step("agents.delete", async () => {
      const result = await deleteAgentInGateway(gateway, agentId!);
      assert.deepEqual(result.failed ?? [], [], "deleted agent left files in the Gateway state directory");
      const list = await gateway.request<{ agents: { id: string }[] }>("agents.list", {});
      assert.ok(!list.agents.some((a) => a.id === agentId), "deleted agent still listed");
      agentId = null;
    });
  } finally {
    // Leave the Gateway as it was, even after a failure.
    if (gateway.status.state === "connected") {
      if (cronId) await gateway.request("cron.remove", { id: cronId }).catch(() => undefined);
      if (agentId) await gateway.request("agents.delete", { agentId, deleteFiles: true }).catch(() => undefined);
      await patchConfig(gateway, (config) => ((config as { models?: { providers?: Record<string, unknown> } }).models?.providers?.[PROVIDER] ? { models: { providers: { [PROVIDER]: null } } } : null)).catch(() => undefined);
      if (pluginsPatched) await patchConfig(gateway, { plugins: { entries: { [ASK_MAIN_PLUGIN]: { enabled: false }, [REQUESTS_PLUGIN]: { enabled: false } } } }).catch(() => undefined);
    }
    await gateway.stop();
    stub.server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

try {
  await main();
  console.log(`\nContract OK: ${steps.length} steps against OpenClaw ${process.env.OPENCLAW_EXPECTED_VERSION ?? "(version not pinned)"}`);
} catch {
  console.error(`\nContract FAILED at "${steps.find((s) => !s.ok)?.name ?? "setup"}"`);
  process.exitCode = 1;
}
