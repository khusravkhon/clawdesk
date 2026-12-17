import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { NotionHookChange, NotionHookDto } from "@clawdesk/shared";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { settings } from "../db/schema.js";
import { getSetting, putSetting } from "../db/settings.js";

// Notion tells the panel which pages changed (developers.notion.com/reference/webhooks), so a scheduled run reads
// those instead of the whole workspace. Notion sends ids only: the agent reads the pages through its own access.

const SETTING = "notion.hook";
/** More than this between two runs and reading everything is the better plan; the oldest go first. */
const KEEP = 500;
const ENTITIES = new Set(["page", "database", "data_source"]);

/** `key` is the secret part of the address; `token` is Notion's, shown to the owner once and used to check signatures. */
type Stored = { key: string; token: string | null; verified: boolean; lastEventAt: number | null; changes: NotionHookChange[] };

const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export class NotionHookService {
  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {}

  #read(): Stored | null {
    return getSetting<Stored>(this.db, SETTING);
  }

  #byKey(key: string): Stored | null {
    const hook = this.#read();
    return hook && same(hook.key, key) ? hook : null;
  }

  /** `origin` is the panel's public address; `localPort` is where an agent beside the Gateway reaches the panel. */
  state(origin: string, localPort: number): NotionHookDto {
    const hook = this.#read();
    if (!hook) return { enabled: false };
    return {
      enabled: true,
      url: `${origin}/api/hooks/notion/${hook.key}`,
      agentUrl: `http://127.0.0.1:${localPort}/api/hooks/notion/${hook.key}/changes`,
      // Once events are signed with it the owner has no more use for it.
      token: hook.verified ? null : hook.token,
      verified: hook.verified,
      waiting: hook.changes.length,
      lastEventAt: hook.lastEventAt,
    };
  }

  enable(): void {
    if (!this.#read()) putSetting(this.db, SETTING, { key: randomBytes(24).toString("base64url"), token: null, verified: false, lastEventAt: null, changes: [] } satisfies Stored);
  }

  disable(): void {
    this.db.delete(settings).where(eq(settings.key, SETTING)).run();
  }

  /** One POST from Notion, checked against the exact bytes it sent. Returns the HTTP status to answer. */
  receive(key: string, raw: Buffer, signature: string | undefined): 200 | 400 | 401 | 404 {
    const hook = this.#byKey(key);
    if (!hook) return 404;
    let body: { verification_token?: unknown; type?: unknown; timestamp?: unknown; entity?: { id?: unknown; type?: unknown }; authors?: { type?: unknown }[] };
    try { body = JSON.parse(raw.toString("utf8")); } catch { return 400; }
    if (!body || typeof body !== "object") return 400;

    // The first message of a new subscription. After that only "off and on again" accepts another token.
    if (typeof body.verification_token === "string") {
      if (hook.verified) return 401;
      putSetting(this.db, SETTING, { ...hook, token: body.verification_token } satisfies Stored);
      return 200;
    }
    if (!hook.token || !signature || !same(signature, `sha256=${createHmac("sha256", hook.token).update(raw).digest("hex")}`)) return 401;

    const { id, type } = body.entity ?? {};
    const now = this.now();
    const next: Stored = { ...hook, verified: true, lastEventAt: now };
    if (typeof id === "string" && typeof type === "string" && typeof body.type === "string" && ENTITIES.has(type)) {
      const change: NotionHookChange = { id, type, event: body.type, at: now, by: Array.isArray(body.authors) && body.authors.some((a) => a?.type === "person") ? "person" : "bot" };
      // One line per page: the agent reads its current state anyway.
      next.changes = [...hook.changes.filter((c) => c.id !== id), change].slice(-KEEP);
    }
    putSetting(this.db, SETTING, next);
    return 200;
  }

  /** What changed since the last confirmed run; stays until `confirm`, so a failed run loses nothing. */
  changes(key: string): { until: number; changes: NotionHookChange[] } | null {
    const hook = this.#byKey(key);
    return hook && { until: this.now(), changes: hook.changes };
  }

  confirm(key: string, until: number): boolean {
    const hook = this.#byKey(key);
    if (!hook) return false;
    putSetting(this.db, SETTING, { ...hook, changes: hook.changes.filter((c) => c.at > until) } satisfies Stored);
    return true;
  }
}
