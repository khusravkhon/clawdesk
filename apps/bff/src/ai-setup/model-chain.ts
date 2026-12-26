import { FREE_MODEL_REF, MAX_BACKUP_MODELS, type ModelOptionDto } from "@clawdesk/shared";
import { inArray } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { agents } from "../db/schema.js";
import { getConfig, patchConfig } from "../gateway/config-patch.js";
import type { GatewayService } from "../gateway/gateway-service.js";

// An agent's model chain: chain[0] is its main model, the rest are the backups
// OpenClaw tries in order when the main one fails with a limit, billing, auth or
// overload error (agents.entries.<id>.model { primary, fallbacks }). An agent's own
// primary without its own fallbacks is strict in OpenClaw, so the list is always
// written explicitly, always through patchConfig: agents.update { model } writes a
// string and drops the fallbacks (checked on the Gateway). Connecting a provider "as
// a backup": OpenClaw can only make it the main model, so the chain is saved first,
// then restored with the new model appended last; a rejected key changes nothing.
// Junior agents that use the main agent's AI follow its whole chain (syncFollowers).

type ModelSetting = string | { primary?: string; fallbacks?: string[] } | undefined;
type AgentsConfig = { agents?: { defaults?: { model?: ModelSetting }; entries?: Record<string, { model?: ModelSetting }> } };
/** limitedUntil: the provider's usage window is used up; when it resets (ms), or null when OpenClaw does not say. */
export type CatalogModel = { id: string; name?: string; provider: string; available?: boolean; limitedUntil?: number | null };

/** FreeLLMAPI is for junior agents in personal mode only, never for the main agent. */
const MAIN_FORBIDDEN_PROVIDERS = new Set(["freellmapi"]);

export class ModelChainError extends Error {
  constructor(
    readonly code: "chain_full" | "invalid_chain",
    message: string,
  ) {
    super(message);
    this.name = "ModelChainError";
  }
}

export function chainFromSetting(setting: ModelSetting): string[] {
  if (!setting) return [];
  if (typeof setting === "string") return [setting];
  return dedupe([setting.primary, ...(setting.fallbacks ?? [])].filter((ref): ref is string => !!ref));
}

/** Drops a pinned auth profile: "deepseek/deepseek-v4-flash@deepseek:default" → "deepseek/deepseek-v4-flash". */
export function baseRef(ref: string): string {
  const at = ref.indexOf("@");
  return at === -1 ? ref : ref.slice(0, at);
}

/** `before` stays as it was; `added` becomes the last backup (unless the chain already has it). */
export function withBackup(before: string[], added: string): string[] {
  if (before.some((ref) => baseRef(ref) === baseRef(added))) return before;
  return [...before, added];
}

export function assertRoomForBackup(chain: string[]): void {
  if (chain.length >= 1 + MAX_BACKUP_MODELS) throw new ModelChainError("chain_full", `at most ${MAX_BACKUP_MODELS} backup models`);
}

export function toOptions(refs: string[], catalog: CatalogModel[]): ModelOptionDto[] {
  const byRef = new Map(catalog.map((m) => [`${m.provider}/${m.id}`, m]));
  return refs.map((ref) => {
    const model = byRef.get(baseRef(ref));
    const provider = model?.provider ?? baseRef(ref).split("/")[0] ?? "";
    return { ref, label: model?.name ?? baseRef(ref).slice(provider.length + 1), provider, ready: model?.available ?? false, ...(model?.limitedUntil !== undefined ? { limitedUntil: model.limitedUntil } : {}) };
  });
}

/** Models of providers the agent can already use that are not in its chain yet. */
export function choicesFor(agentId: string, chain: string[], catalog: CatalogModel[]): ModelOptionDto[] {
  const inChain = new Set(chain.map(baseRef));
  const refs = catalog
    .filter((m) => m.available && !inChain.has(`${m.provider}/${m.id}`) && allowed(agentId, m.provider))
    .map((m) => `${m.provider}/${m.id}`);
  return toOptions(refs, catalog);
}

/** Null when the chain can be saved; otherwise what is wrong with it. */
export function validateChain(agentId: string, chain: string[], catalog: CatalogModel[], current: string[]): string | null {
  if (!chain.length) return "the main model is required";
  if (chain.length > 1 + MAX_BACKUP_MODELS) return `at most ${MAX_BACKUP_MODELS} backup models`;
  if (new Set(chain.map(baseRef)).size !== chain.length) return "a model is listed twice";
  const known = new Set([...catalog.map((m) => `${m.provider}/${m.id}`), ...current.map(baseRef)]);
  for (const ref of chain) {
    if (!known.has(baseRef(ref))) return `unknown model: ${ref}`;
    if (!allowed(agentId, baseRef(ref).split("/")[0] ?? "")) return `${ref} cannot be used by the main agent`;
  }
  return null;
}

function allowed(agentId: string, provider: string): boolean {
  return agentId !== "main" || !MAIN_FORBIDDEN_PROVIDERS.has(provider);
}

function dedupe(refs: string[]): string[] {
  const seen = new Set<string>();
  return refs.filter((ref) => !seen.has(baseRef(ref)) && seen.add(baseRef(ref)));
}

// --- Gateway I/O ---

export async function readChain(gateway: GatewayService, agentId: string): Promise<string[]> {
  const { config } = await getConfig<AgentsConfig>(gateway);
  return chainFromSetting(config.agents?.entries?.[agentId]?.model ?? config.agents?.defaults?.model);
}

export async function writeChain(gateway: GatewayService, agentId: string, chain: string[], note: string): Promise<void> {
  const [primary, ...fallbacks] = chain;
  await patchConfig(gateway, { agents: { entries: { [agentId]: { model: { primary, fallbacks } } } } }, { replacePaths: [`agents.entries.${agentId}.model.fallbacks`], note });
}

type SessionRow = { key?: string; modelOverrideSource?: string | null; modelSelectionLocked?: boolean };

/**
 * A chat keeps the model picked in it (/model, an agent's own choice, an old fallback) and ignores the agent's
 * list from then on: no backups, and a new main model never reaches it (OpenClaw docs, concepts/models.md).
 * So after the owner changes an agent's models, its chats are put back on the list. Returns the chats changed.
 */
export async function clearSessionPins(gateway: GatewayService, agentIds: string[]): Promise<string[]> {
  if (!agentIds.length) return [];
  const { sessions = [] } = await gateway.request<{ sessions?: SessionRow[] }>("sessions.list", { limit: 500 });
  const pinned = sessions.filter((s) => s.key && s.modelOverrideSource && !s.modelSelectionLocked && agentIds.includes(s.key.split(":")[1] ?? "")).map((s) => s.key!);
  for (const key of pinned) await gateway.request("sessions.patch", { key, model: null });
  return pinned;
}

export async function readCatalog(gateway: GatewayService): Promise<CatalogModel[]> {
  const [res, auth] = await Promise.all([
    gateway.request<{ models?: CatalogModel[] }>("models.list", { view: "all" }),
    // Only narrows the list: without it the catalog is what OpenClaw says.
    gateway.request<{ providers?: AuthProvider[] }>("models.authStatus", { agentId: "main" }).catch(() => ({ providers: [] })),
  ]);
  return withLimits(withClaudePlanModels(withoutSynthesizedCodexModels(res.models ?? [], auth.providers ?? [])), auth.providers ?? []);
}

export type AuthProvider = { provider?: string; apiKey?: unknown; profiles?: { type?: string }[]; usage?: { windows?: { usedPercent?: number; resetAt?: number }[] } };

/**
 * "Connected" only says a credential exists. A subscription reports its usage windows (models.authStatus), so a
 * provider whose window is used up is marked on its models with the time it resets.
 * shortcut: the main agent's sign-in, as above; providers that report no usage (most API keys) are never marked.
 */
export function withLimits(models: CatalogModel[], providers: AuthProvider[]): CatalogModel[] {
  const limits = new Map<string, number | null>();
  for (const p of providers) {
    const full = (p.usage?.windows ?? []).filter((w) => (w.usedPercent ?? 0) >= 100);
    if (p.provider && full.length) limits.set(p.provider, Math.max(...full.map((w) => w.resetAt ?? 0)) || null);
  }
  return limits.size ? models.map((m) => (limits.has(m.provider) ? { ...m, limitedUntil: limits.get(m.provider)! } : m)) : models;
}

// OpenClaw 2026.8.35 adds an openai/gpt-5.5 row for every ChatGPT sign-in even when the account's own catalog
// omits it (docs/providers/openai.md, "Catalog recovery"), and marks it available. On such an account OpenAI
// answers model_not_found, and OpenClaw then holds the whole sign-in in cooldown, so the backups fail too
// (seen 29.11.2026). With an API key the model is real and stays.
// shortcut: checks the main agent's sign-in; a junior with its own OpenAI key loses this one choice. Read auth per agent if that matters.
const SYNTHESIZED_FOR_CHATGPT = new Set(["gpt-5.5"]);

export function withoutSynthesizedCodexModels(models: CatalogModel[], providers: AuthProvider[]): CatalogModel[] {
  const openai = providers.find((p) => p.provider === "openai");
  const types = (openai?.profiles ?? []).map((p) => p.type);
  if (!types.includes("oauth") || types.includes("api_key") || openai?.apiKey) return models;
  return models.map((m) => (m.provider === "openai" && SYNTHESIZED_FOR_CHATGPT.has(m.id) ? { ...m, available: false } : m));
}

// OpenClaw 2026.8.35's Claude plan catalog lacks the newest models, yet the plan runs them (each checked live, 21.11.2026).
// Models OpenClaw already lists keep its own entry.
const CLAUDE_PLAN_EXTRA: CatalogModel[] = [
  ["claude-fable-5-2", "Fable 5.2"],
  ["claude-fable-5", "Fable 5"],
  ["claude-opus-5-5", "Opus 5.5"],
  ["claude-sonnet-5-5", "Sonnet 5.5"],
  ["claude-sonnet-5", "Sonnet 5"],
  ["claude-haiku-5-5", "Haiku 5.5"],
  ["claude-haiku-4-5", "Haiku 4.5"],
].map(([id, name]) => ({ id: id!, name: `Claude ${name} (Claude CLI)`, provider: "claude-cli" }));

export function withClaudePlanModels(models: CatalogModel[]): CatalogModel[] {
  const plan = models.find((m) => m.provider === "claude-cli");
  if (!plan) return models;
  const extra = CLAUDE_PLAN_EXTRA.filter((e) => !models.some((m) => m.provider === e.provider && m.id === e.id));
  return [...models, ...extra.map((e) => ({ ...e, available: plan.available }))];
}

/**
 * Junior agents created with "same AI as the main agent". The panel DB keeps the main
 * model they copied ("own" access keeps null, free models keep the free ref).
 */
export function followerIds(db: Db): string[] {
  return db
    .select({ id: agents.id, model: agents.model })
    .from(agents)
    .where(inArray(agents.role, ["specialist", "team_member"]))
    .all()
    .filter((a) => a.model !== null && a.model !== FREE_MODEL_REF)
    .map((a) => a.id);
}

/**
 * Juniors with the main agent's AI use its whole chain: when the main model runs out,
 * they switch to the same backups. Only agents whose chain differs are written.
 * Returns the ids that were updated.
 */
export async function syncFollowers(gateway: GatewayService, db: Db): Promise<string[]> {
  const ids = followerIds(db);
  if (!ids.length) return [];
  const plan = (snapshot: unknown) => {
    const config = snapshot as AgentsConfig;
    const main = chainFromSetting(config.agents?.entries?.main?.model ?? config.agents?.defaults?.model);
    const entries = config.agents?.entries ?? {};
    // Agents removed outside the panel are skipped: patching them would recreate a config entry.
    const stale = ids.filter((id) => id in entries && JSON.stringify(chainFromSetting(entries[id]!.model)) !== JSON.stringify(main));
    const [primary, ...fallbacks] = main;
    return { primary, stale, patch: primary && stale.length ? { agents: { entries: Object.fromEntries(stale.map((id) => [id, { model: { primary, fallbacks } }])) } } : null };
  };
  const applied = await patchConfig(
    gateway,
    (snapshot) => plan(snapshot).patch,
    { replacePaths: (snapshot) => plan(snapshot).stale.map((id) => `agents.entries.${id}.model.fallbacks`), note: "clawdesk: juniors follow the main agent's models" },
  );
  if (!applied) return [];
  const entries = (applied as NonNullable<ReturnType<typeof plan>["patch"]>).agents.entries;
  const stale = Object.keys(entries);
  const primary = entries[stale[0]!]!.model.primary;
  db.update(agents).set({ model: primary }).where(inArray(agents.id, stale)).run();
  return stale;
}

/**
 * Connecting a key or a subscription makes the new model the agent's main one
 * (OpenClaw's setup has no "add as backup"). Afterwards: put the chain from before
 * back and keep the new model as its last backup. Returns the new model's ref.
 */
export async function keepAsBackup(gateway: GatewayService, agentId: string, before: string[]): Promise<string | null> {
  const added = (await readChain(gateway, agentId))[0] ?? null;
  if (!added || !before.length) return added;
  await writeChain(gateway, agentId, withBackup(before, added), "clawdesk: backup model");
  return added;
}
