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
  "tools.github.authorize.poll", "openclaw.setup.detect",
]);

export type ReadPolicy = (method: string) => number | "neutral" | undefined;

const gatewayPolicy: ReadPolicy = (method) => READ_TTL_MS[method] ?? (NEUTRAL.has(method) ? "neutral" : undefined);

export class ReadCache {
  #answers = new Map<string, { at: number; value: Promise<unknown> }>();

  /** policy: milliseconds an answer is reused, "neutral" for a request that changes nothing, undefined for a change. */
  constructor(private readonly now: () => number = Date.now, private readonly policy: ReadPolicy = gatewayPolicy) {}

  /** Runs `ask` unless the same read is still fresh or already on its way. */
  request<T>(method: string, params: unknown, ask: () => Promise<T>): Promise<T> {
    const ttl = this.policy(method);
    if (ttl === "neutral") return ask();
    if (ttl === undefined) {
      // Also when it ends: a slow change (config.patch took over a minute here) lets a page that polls read
      // the old state meanwhile, and the screen that made the change would then show it as not saved.
      this.clear();
      return ask().finally(() => this.clear());
    }
    const key = `${method} ${JSON.stringify(params ?? {})}`;
    const hit = this.#answers.get(key);
    const value = hit && this.now() - hit.at < ttl ? (hit.value as Promise<T>) : ask();
    if (value !== hit?.value) {
      this.#answers.set(key, { at: this.now(), value });
      // A failed read is not an answer: the next caller asks again.
      value.catch(() => { if (this.#answers.get(key)?.value === value) this.#answers.delete(key); });
    }
    // Each caller gets its own copy: some change the config they read while building a patch.
    return value.then((answer) => structuredClone(answer));
  }

  clear(): void {
    this.#answers.clear();
  }
}
