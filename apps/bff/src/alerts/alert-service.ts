import type { Locale } from "@clawdesk/shared";
import type { Logger } from "pino";

// "Alarm": the owner hears in Telegram that something in the panel failed, instead of finding it in the logs.
// Two sources: an action the owner started that ended in a 5xx, and anything the panel logged as an error.

const TITLE: Record<Locale, string> = {
  ru: "🚨 ClawDesk: ошибка",
  en: "🚨 ClawDesk: error",
  tg: "🚨 ClawDesk: хато",
};
const REPEATS: Record<Locale, (n: number) => string> = {
  ru: (n) => `Повторилась ещё ${n} раз с прошлого сообщения.`,
  en: (n) => `Happened ${n} more time(s) since the last message.`,
  tg: (n) => `Аз паёми охирин боз ${n} маротиба такрор шуд.`,
};

/** The same error is sent once in this window; the next message says how often it came back. */
const QUIET_MS = 30 * 60_000;
const MAX_DETAIL = 700;

/** Secrets must not reach a chat: bot tokens, bearer values and anything long enough to be a key. */
export function scrub(text: string): string {
  return text
    .replace(/\b\d{6,}:[A-Za-z0-9_-]{30,}/g, "[hidden]")
    .replace(/(bearer|token|apikey|api_key|password|secret)(["'\s:=]+)[^\s"',}]+/gi, "$1$2[hidden]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[hidden]");
}

/** One key for "the same error": ids, numbers and quoted names differ from one occurrence to the next. */
export function alertKey(what: string, detail: string): string {
  return `${what}|${detail}`.toLowerCase().replace(/"[^"]*"/g, '""').replace(/[0-9a-f]{8}-[0-9a-f-]{3,}/g, "#").replace(/\d+/g, "#").slice(0, 300);
}

/**
 * A run of an agent that ended in an error, from the Gateway's own events: the model refused ("the configured
 * model is unavailable"), a provider failed, a junior's question to the main agent broke. These never pass
 * through the panel's API, so they were visible only in the Gateway log.
 */
export function runFailure(event: { event?: string; payload?: unknown }): [what: string, detail: string] | null {
  const p = (event.payload ?? {}) as { sessionKey?: unknown; state?: unknown; errorMessage?: unknown };
  if (event.event !== "chat" || p.state !== "error" || typeof p.sessionKey !== "string") return null;
  const agentId = /^agent:([a-z0-9][a-z0-9_-]{0,79}):(.*)$/.exec(p.sessionKey);
  if (!agentId) return null;
  const asked = agentId[2]!.startsWith("clawdesk-ask-") ? " (a junior agent's question to it)" : "";
  return [`agent "${agentId[1]}": a run failed${asked}`, typeof p.errorMessage === "string" ? p.errorMessage : ""];
}

/**
 * After one agent answers another, OpenClaw 2026.8.35 runs an extra "announce" step in the answering agent's
 * session, and that step can fail with this text although the answer was delivered (16.12.2026). Nothing for the
 * owner to do: listed in the panel, not sent.
 * shortcut: told apart by the text only, so a real run failing the same way is not sent either; drop it when OpenClaw fixes the step.
 */
export const isFollowUpFailure = (detail: string): boolean => detail.includes("plugin generation was superseded") || isBusySession(detail);

/**
 * A finished background run wakes the agent that asked for it; while that agent is still in its own run OpenClaw
 * refuses the wake with this text and retries by itself in 30 and 120 seconds ("requester settle wake attempt",
 * Gateway log 26.12.2026). Listed in the panel, not sent.
 * shortcut: a last retry that also fails looks the same and is not sent either.
 */
const isBusySession = (detail: string): boolean => detail.includes("already has an active turn claim");

/**
 * While the Gateway is down nothing can be sent: Telegram goes through it. So the owner hears about an outage
 * when it is over, with how long it lasted. Short gaps (a restart after a config change) are not reported.
 */
export class OutageWatch {
  #since: number | null = null;
  #reason = "";

  /** Call with the Gateway's state now and then; returns an alert when a long outage has just ended. */
  check(state: string, lastError: string | null, now: number): [what: string, detail: string] | null {
    if (state !== "connected") {
      this.#since ??= now;
      this.#reason = lastError ?? this.#reason;
      return null;
    }
    const since = this.#since;
    this.#since = null;
    if (since === null || now - since < OUTAGE_MIN_MS) return null;
    return [`the Gateway was unreachable for ${Math.round((now - since) / 60_000)} min`, this.#reason];
  }
}
const OUTAGE_MIN_MS = 3 * 60_000;

/** What the panel shows under System: the last alerts, whether sent or held back by the switch. */
const KEPT = 20;

export class AlertService {
  // shortcut: kept in memory, so a restart forgets what was sent; move to the database if repeats after restarts annoy.
  #sent = new Map<string, { at: number; repeats: number }>();
  #recent: { at: number; what: string; detail: string }[] = [];

  constructor(private readonly deps: { send: (text: string) => Promise<void>; locale: () => Locale; version: string; logger: Logger; now?: () => number; enabled?: () => boolean }) {}

  /** Newest first. */
  recent(): { at: number; what: string; detail: string }[] {
    return this.#recent;
  }

  /** Never throws and never waits: an alert must not break or slow what it reports. `send` false: only listed. */
  report(what: string, detail = "", send = true): void {
    try {
      this.#report(what, detail, send);
    } catch (error) {
      this.deps.logger.warn({ reason: (error as Error).message }, "alert not delivered");
    }
  }

  #report(what: string, detail: string, send: boolean): void {
    const now = (this.deps.now ?? Date.now)();
    const key = alertKey(what, detail);
    const last = this.#sent.get(key);
    if (last && now - last.at < QUIET_MS) {
      last.repeats++;
      return;
    }
    this.#sent.set(key, { at: now, repeats: 0 });
    this.#recent = [{ at: now, what: scrub(what), detail: scrub(detail).slice(0, MAX_DETAIL) }, ...this.#recent].slice(0, KEPT);
    // Switched off: still listed in the panel, not sent.
    if (!send || this.deps.enabled?.() === false) return;
    const locale = this.deps.locale();
    const text = [
      TITLE[locale],
      scrub(what),
      scrub(detail).slice(0, MAX_DETAIL),
      last?.repeats ? REPEATS[locale](last.repeats) : "",
      `v${this.deps.version} · ${new Date(now).toISOString().slice(0, 16).replace("T", " ")} UTC`,
    ].filter(Boolean).join("\n");
    // A warning, never an error: an error here would raise an alert about the alert.
    void this.deps.send(text).catch((error: Error) => this.deps.logger.warn({ reason: error.message }, "alert not delivered"));
  }
}
