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

const MORE: Record<Locale, (n: number) => string> = {
  ru: (n) => `🚨 ClawDesk: ещё ошибок за час — ${n}`,
  en: (n) => `🚨 ClawDesk: ${n} more error(s) in the last hour`,
  tg: (n) => `🚨 ClawDesk: дар як соат боз ${n} хато`,
};
const MODEL_HINT: Record<Locale, string> = {
  ru: "Что сделать: модель агента не отвечает — кончился лимит или провайдер её не отдаёт. В панели откройте агента → «ИИ-модели» и добавьте запасную модель другого ИИ или поставьте её основной.",
  en: "What to do: the agent's model is not answering: its limit ran out or the provider does not offer it. In the panel open the agent → “AI models” and add a backup model from another AI, or make it the main one.",
  tg: "Чӣ бояд кард: модели агент ҷавоб намедиҳад — лимит тамом шуд ё провайдер онро намедиҳад. Дар панел агентро кушоед → «Моделҳои ИИ» ва модели эҳтиётии ИИ-и дигарро илова кунед ё онро асосӣ гузоред.",
};

/** A model that is out of its limit or not served to this account: the owner can fix it in the panel. */
export const isModelUnavailable = (detail: string): boolean =>
  /usage limit|model was not found|model_not_found|is not supported when using|all models failed|rate.?limit|quota|billing|insufficient credit/i.test(detail);

/** After one message the rest of the hour's alerts come as one list, so a run of failures is one more message, not ten. */
const DIGEST_MS = 60 * 60_000;
const DIGEST_LINES = 10;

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

/** Kept across restarts: the list, and when each error was last told (so a restart does not repeat them all). */
export type AlertState = { recent: { at: number; what: string; detail: string }[]; sent: [key: string, last: { at: number; repeats: number }][] };
export type AlertStore = { load: () => AlertState | null; save: (state: AlertState) => void };
const REMEMBER_MS = 24 * 60 * 60_000;

export class AlertService {
  #sent = new Map<string, { at: number; repeats: number }>();
  #recent: { at: number; what: string; detail: string }[] = [];
  #digestUntil = 0;
  #held: { line: string; model: boolean }[] = [];

  constructor(private readonly deps: { send: (text: string) => Promise<void>; locale: () => Locale; version: string; logger: Logger; now?: () => number; enabled?: () => boolean; store?: AlertStore }) {
    try {
      const saved = deps.store?.load();
      if (saved) {
        this.#recent = saved.recent ?? [];
        this.#sent = new Map(saved.sent ?? []);
      }
    } catch (error) {
      deps.logger.warn({ reason: (error as Error).message }, "saved alerts not read");
    }
  }

  #save(now: number): void {
    for (const [key, last] of this.#sent) if (now - last.at > REMEMBER_MS) this.#sent.delete(key);
    this.deps.store?.save({ recent: this.#recent, sent: [...this.#sent] });
  }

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
      this.#save(now);
      return;
    }
    this.#sent.set(key, { at: now, repeats: 0 });
    this.#recent = [{ at: now, what: scrub(what), detail: scrub(detail).slice(0, MAX_DETAIL) }, ...this.#recent].slice(0, KEPT);
    this.#save(now);
    // Switched off: still listed in the panel, not sent.
    if (!send || this.deps.enabled?.() === false) return;
    const locale = this.deps.locale();
    const repeats = last?.repeats ? REPEATS[locale](last.repeats) : "";
    if (now < this.#digestUntil) {
      if (!this.#held.length) setTimeout(() => this.flush(), this.#digestUntil - now).unref();
      this.#held.push({ line: `• ${scrub(what)}: ${scrub(detail).slice(0, 200)}${repeats ? ` (${repeats})` : ""}`, model: isModelUnavailable(detail) });
      return;
    }
    this.#digestUntil = now + DIGEST_MS;
    this.#send([TITLE[locale], scrub(what), scrub(detail).slice(0, MAX_DETAIL), repeats, isModelUnavailable(detail) ? MODEL_HINT[locale] : ""], now);
  }

  /** Sends what the hour collected as one message; the next hour is collected the same way. */
  flush(): void {
    const held = this.#held;
    this.#held = [];
    if (!held.length) return;
    try {
      const now = (this.deps.now ?? Date.now)();
      const locale = this.deps.locale();
      this.#digestUntil = now + DIGEST_MS;
      const rest = held.length - DIGEST_LINES;
      this.#send([MORE[locale](held.length), ...held.slice(0, DIGEST_LINES).map((h) => h.line), rest > 0 ? `… +${rest}` : "", held.some((h) => h.model) ? MODEL_HINT[locale] : ""], now);
    } catch (error) {
      this.deps.logger.warn({ reason: (error as Error).message }, "alert not delivered");
    }
  }

  #send(lines: string[], now: number): void {
    const text = [...lines, `v${this.deps.version} · ${new Date(now).toISOString().slice(0, 16).replace("T", " ")} UTC`].filter(Boolean).join("\n");
    // A warning, never an error: an error here would raise an alert about the alert.
    void this.deps.send(text).catch((error: Error) => this.deps.logger.warn({ reason: error.message }, "alert not delivered"));
  }
}
