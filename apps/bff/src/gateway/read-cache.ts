// The panel asked the Gateway the same read on every page, and one Gateway process answers every agent too, so
// each repeat also slows the agents. Measured on a busy install (10.12.2026): the model list took 13-26 s, and
// every status the bridge gets by starting the OpenClaw CLI (speech, MCP sign-in, Google) took 6-25 s per page.
// Reads listed here are answered once and reused for a short time. A request that may change what they return
// empties the cache, so the panel never shows what it has just changed as it was before.

/** How long an answer may be reused, by method. Not listed: never reused. */
export const READ_TTL_MS: Record<string, number> = {
  "config.get": 3_000,
  "channels.status": 3_000,
  "agents.list": 3_000,
  "models.authStatus": 3_000,
  "sessions.usage": 30_000,
  // Changes only when an AI is connected or removed, and both are requests that empty the cache.
  "models.list": 300_000,
};

/**
 * Requests that neither are reused nor change what is: chats and other reads. Without this list a chat message
 * would empty the cache, and the slow model list would be asked again after every message.
 */
const NEUTRAL = new Set([
  "chat.send", "chat.history", "chat.abort", "send", "sessions.list", "sessions.messages.subscribe",
  "cron.list", "cron.runs", "cron.get", "skills.status", "skills.search", "plugins.list", "plugins.inspect",
  "plugin.approval.list", "exec.approval.list", "exec.approval.waitDecision", "exec.approvals.get", "audit.list",
  "approval.history", "agents.files.get", "channels.pairing.list", "tools.effective", "tools.github.status",
  "tools.github.authorize.poll", "openclaw.setup.detect", "browser.request",
]);

/**
 * The model list is the slowest read (13-26 s measured) and changes only when an AI is connected or removed.
 * So an old list is shown at once and refreshed behind it, and saving an agent or a Telegram topic does not
 * throw it away: only a request that can change which models exist does.
 */
const CATALOG = "models.list";
const CATALOG_STALE_MS = 24 * 60 * 60_000;
const changesCatalog = (method: string, params: unknown) =>
  /^(openclaw\.setup\.|models\.|secrets\.|wizard\.|plugins\.)/.test(method)
  || (method === "config.patch" && /"(models|auth|plugins)"\s*:/.test(String((params as { raw?: unknown } | undefined)?.raw ?? "")));

export type ReadPolicy = (method: string) => number | "neutral" | undefined;

const gatewayPolicy: ReadPolicy = (method) => READ_TTL_MS[method] ?? (NEUTRAL.has(method) ? "neutral" : undefined);

export class ReadCache {
  #answers = new Map<string, { at: number; value: Promise<unknown> }>();
  /** When the panel last sent a request that changes something (start or end of it). */
  lastChangeAt = 0;

  /** policy: milliseconds an answer is reused, "neutral" for a request that changes nothing, undefined for a change. */
  constructor(private readonly now: () => number = Date.now, private readonly policy: ReadPolicy = gatewayPolicy) {}

  /** Runs `ask` unless the same read is still fresh or already on its way. */
  request<T>(method: string, params: unknown, ask: () => Promise<T>): Promise<T> {
    const ttl = this.policy(method);
    if (ttl === "neutral") return ask();
    if (ttl === undefined) {
      // Also when it ends: a slow change (config.patch took over a minute here) lets a page that polls read
      // the old state meanwhile, and the screen that made the change would then show it as not saved.
      const all = changesCatalog(method, params);
      this.clear(all);
      this.lastChangeAt = this.now();
      return ask().finally(() => {
        this.lastChangeAt = this.now();
        this.clear(all);
      });
    }
    const key = `${method} ${JSON.stringify(params ?? {})}`;
    const hit = this.#answers.get(key);
    const age = hit ? this.now() - hit.at : Number.POSITIVE_INFINITY;
    let value = hit && age < ttl ? (hit.value as Promise<T>) : undefined;
    if (!value) {
      const fresh = ask();
      // An old model list is better than a 20-second wait: it is returned now and replaced when the new one arrives.
      const old = method === CATALOG && hit && age < CATALOG_STALE_MS ? (hit.value as Promise<T>) : undefined;
      this.#answers.set(key, { at: this.now(), value: old ?? fresh });
      if (old) fresh.then(() => { if (this.#answers.get(key)?.value === old) this.#answers.set(key, { at: this.now(), value: fresh }); }, () => {});
      // A failed read is not an answer: the next caller asks again.
      else fresh.catch(() => { if (this.#answers.get(key)?.value === fresh) this.#answers.delete(key); });
      value = old ?? fresh;
    }
    // Each caller gets its own copy: some change the config they read while building a patch.
    return value.then((answer) => structuredClone(answer));
  }

  /** everything: also the model list, for a change that can alter which models exist (and for a new Gateway). */
  clear(everything = true): void {
    for (const key of this.#answers.keys()) if (everything || !key.startsWith(`${CATALOG} `)) this.#answers.delete(key);
  }
}
