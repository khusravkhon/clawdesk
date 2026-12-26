import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { agents } from "../db/schema.js";
import { patchConfig } from "../gateway/config-patch.js";
import type { GatewayService } from "../gateway/gateway-service.js";

export type CommunicationConfig = {
  tools?: { alsoAllow?: string[]; agentToAgent?: { enabled?: boolean; allow?: string[] }; sessions?: { visibility?: string }; sandbox?: { tools?: AgentTools } };
  agents?: {
    defaults?: { sandbox?: { sessionToolsVisibility?: string } };
    entries?: Record<string, { tools?: AgentTools }>;
  };
  plugins?: { load?: { paths?: string[] }; allow?: string[]; entries?: Record<string, { enabled?: boolean; config?: { allowedAgentIds?: string[] } }> };
};

type AgentTools = { allow?: string[]; alsoAllow?: string[]; deny?: string[] };
export const ASK_MAIN_PLUGIN = "clawdesk-ask-main";
export const ASK_MAIN_TOOL = "clawdesk_ask_main";
export const ASK_MAIN_PATH = "/usr/local/share/clawdesk/plugins/clawdesk-ask-main";
export const CROSS_SESSION_TOOLS = [
  "agent_to_agent", "agents_list", "sessions_list", "sessions_history", "sessions_search",
  "sessions_send", "sessions_spawn", "sessions_yield", "session_status", "subagents",
  "conversations_list", "conversations_send", "conversations_turn",
];

/**
 * An agent's own alsoAllow replaces the global one in OpenClaw instead of adding to it, so the global list
 * (`inherited`, where Telegram's `message` lives) is copied in: without it juniors lose those tools.
 */
export function personalAgentTools(before: AgentTools | undefined, permitted: boolean, inherited: string[] = []): AgentTools {
  const deny = [...new Set([...(before?.deny ?? []), ...CROSS_SESSION_TOOLS, ...(!permitted ? [ASK_MAIN_TOOL] : [])])];
  const alsoAllow = [...new Set([...inherited, ...(before?.alsoAllow ?? []).filter((tool) => tool !== ASK_MAIN_TOOL), ...(permitted ? [ASK_MAIN_TOOL] : [])])];
  if (before?.allow) return { deny, allow: [...new Set([...before.allow.filter((tool) => tool !== ASK_MAIN_TOOL), ...(permitted ? [ASK_MAIN_TOOL] : [])])], ...(before.alsoAllow ? { alsoAllow: before.alsoAllow.filter((tool) => tool !== ASK_MAIN_TOOL) } : {}) };
  return { deny, alsoAllow };
}

export function agentCommunicationPatch(config: CommunicationConfig, personal: { id: string; canAskMain: boolean }[], existing: ReadonlySet<string>) {
  const entries: Record<string, { tools: AgentTools }> = {};
  for (const { id, canAskMain } of personal) {
    // Existence comes from agents.list: a just-created agent may not have a config entry yet.
    if (!existing.has(id)) continue;
    const current = config.agents?.entries?.[id];
    const tools = personalAgentTools(current?.tools, canAskMain, config.tools?.alsoAllow);
    if (Object.entries(tools).some(([key, value]) => JSON.stringify(current?.tools?.[key as keyof AgentTools] ?? []) !== JSON.stringify(value))) entries[id] = { tools };
  }
  const managed = new Set(personal.map(({ id }) => id));
  const live = personal.filter(({ id }) => existing.has(id)).map(({ id }) => id);
  const allow = [...new Set([...(config.tools?.agentToAgent?.allow ?? []).filter((id) => !managed.has(id) || live.includes(id)), "main", ...live])];
  const native = live.length && (!config.tools?.agentToAgent?.enabled || JSON.stringify(config.tools.agentToAgent.allow) !== JSON.stringify(allow) || config.tools.sessions?.visibility !== "all");
  if (!Object.keys(entries).length && !native) return null;
  return {
    ...(native ? { tools: { agentToAgent: { enabled: true, allow }, sessions: { visibility: "all" } } } : {}),
    // Personal juniors cannot use native cross-session tools, regardless of the global visibility gate.
    ...(Object.keys(entries).length ? { agents: { entries } } : {}),
  };
}

/**
 * Sandboxed sessions see a plugin's tools only when tools.sandbox.tools names the plugin (or group:plugins).
 * Adds it, never removes it and never overrides a deny.
 */
export function sandboxPluginGate(policy: AgentTools = {}, pluginId: string): AgentTools | null {
  if (policy.deny?.includes(pluginId)) return null;
  const key = policy.allow?.length ? "allow" : "alsoAllow";
  const current = policy[key] ?? [];
  return current.includes(pluginId) || current.includes("group:plugins") ? null : { [key]: [...current, pluginId] };
}

/** OpenClaw 2026.8.35 names its cron tool "automations". */
export const SCHEDULE_TOOL = "automations";
/** A junior manages only the schedules it owns, searches only its own memory, and may look things up on the web. */
export const JUNIOR_SANDBOX_TOOLS = [SCHEDULE_TOOL, "memory_search", "memory_get", "web_search", "web_fetch"];

export function mainPluginPatch(config: CommunicationConfig, personal: { id: string; canAskMain: boolean }[], existing: ReadonlySet<string>) {
  const allowedAgentIds = personal.filter(({ id, canAskMain }) => canAskMain && existing.has(id)).map(({ id }) => id).sort();
  const current = config.plugins?.entries?.[ASK_MAIN_PLUGIN];
  if (!personal.length && !current) return null;
  const paths = [...new Set([...(config.plugins?.load?.paths ?? []), ASK_MAIN_PATH])];
  const allow = config.plugins?.allow ? [...new Set([...config.plugins.allow, ASK_MAIN_PLUGIN])] : undefined;
  // Personal juniors run sandboxed: without the gate the granted tool is invisible to them.
  const askGate = allowedAgentIds.length ? sandboxPluginGate(config.tools?.sandbox?.tools, ASK_MAIN_PLUGIN) : null;
  // A sandbox allows only OpenClaw's short default list plus what is named here: scheduling and the agent's own memory are not on it.
  let gate = askGate;
  for (const tool of personal.length ? JUNIOR_SANDBOX_TOOLS : []) gate = sandboxPluginGate({ ...config.tools?.sandbox?.tools, ...gate }, tool) ?? gate;
  const same = current?.enabled === true && JSON.stringify(current.config?.allowedAgentIds) === JSON.stringify(allowedAgentIds)
    && JSON.stringify(config.plugins?.load?.paths) === JSON.stringify(paths) && (!allow || JSON.stringify(config.plugins?.allow) === JSON.stringify(allow));
  if (same && !gate) return null;
  return {
    ...(gate ? { tools: { sandbox: { tools: gate } } } : {}),
    ...(same ? {} : { plugins: { load: { paths }, ...(allow ? { allow } : {}), entries: { [ASK_MAIN_PLUGIN]: { enabled: true, config: { allowedAgentIds } } } } }),
  };
}

export const SCHEDULE_GUARD_PLUGIN = "clawdesk-schedule-guard";
export const SCHEDULE_GUARD_PATH = "/usr/local/share/clawdesk/plugins/clawdesk-schedule-guard";

/**
 * Scheduled runs answer once (see the plugin): it is loaded for every agent, in both modes. An owner who
 * turned it off or denied it keeps that choice.
 */
export function scheduleGuardPatch(config: CommunicationConfig) {
  const current = config.plugins?.entries?.[SCHEDULE_GUARD_PLUGIN];
  if (current?.enabled === false || (config.plugins as { deny?: string[] } | undefined)?.deny?.includes(SCHEDULE_GUARD_PLUGIN)) return null;
  const paths = [...new Set([...(config.plugins?.load?.paths ?? []), SCHEDULE_GUARD_PATH])];
  const allow = config.plugins?.allow ? [...new Set([...config.plugins.allow, SCHEDULE_GUARD_PLUGIN])] : undefined;
  const same = current?.enabled === true && JSON.stringify(config.plugins?.load?.paths) === JSON.stringify(paths)
    && (!allow || JSON.stringify(config.plugins?.allow) === JSON.stringify(allow));
  return same ? null : { plugins: { load: { paths }, ...(allow ? { allow } : {}), entries: { [SCHEDULE_GUARD_PLUGIN]: { enabled: true } } } };
}

export const communicationReplacePaths =(_config: unknown, patch: Record<string, unknown>): string[] => {
  const collect = (value: unknown, prefix: string): string[] => {
    if (Array.isArray(value)) return [prefix];
    if (!value || typeof value !== "object") return [];
    return Object.entries(value).flatMap(([key, item]) => collect(item, prefix ? `${prefix}.${key}` : key));
  };
  return collect(patch, "");
};

export function personalAgents(db: Db): { id: string; canAskMain: boolean }[] {
  return db.select({ id: agents.id, canAskMain: agents.canAskMain }).from(agents).where(eq(agents.role, "specialist")).all();
}

/** Agents the Gateway really has now: our rows may still name an agent deleted outside the panel. */
export async function liveAgentIds(gateway: GatewayService): Promise<Set<string>> {
  const list = await gateway.request<{ agents?: { id: string }[] }>("agents.list", {});
  return new Set((list.agents ?? []).map(({ id }) => id));
}

/** Bring existing agents with the owner's permission onto the same policy as new agents. */
export async function repairAgentCommunication(deps: { gateway: GatewayService; db: Db }): Promise<void> {
  const personal = personalAgents(deps.db);
  const existing = await liveAgentIds(deps.gateway);
  await patchConfig(deps.gateway, (config) => agentCommunicationPatch(config as CommunicationConfig, personal, existing), { replacePaths: communicationReplacePaths, note: "clawdesk: isolate personal agent sessions" });
  await patchConfig(deps.gateway, (config) => mainPluginPatch(config as CommunicationConfig, personal, existing), { replacePaths: communicationReplacePaths, note: "clawdesk: configure restricted ask-main tool (availability unverified)" });
}

type BackgroundConfig = { agents?: { defaults?: { subagents?: { maxConcurrent?: number; runTimeoutSeconds?: number } }; entries?: Record<string, { subagents?: { allowAgents?: string[] } }> } };

/**
 * The main agent hands work to the juniors in the background (its instructions say how) instead of waiting for
 * each answer. For that it may start a run under any junior. OpenClaw's defaults then allow 8 such runs at once
 * with no time limit, which is more than a small server carries: two at a time, fifteen minutes each.
 * Only what is not set: the owner's own values stay.
 */
export function backgroundWorkPatch(config: BackgroundConfig): Record<string, unknown> | null {
  const defaults = config.agents?.defaults?.subagents ?? {};
  const limits = {
    ...(defaults.maxConcurrent === undefined ? { maxConcurrent: 2 } : {}),
    ...(defaults.runTimeoutSeconds === undefined ? { runTimeoutSeconds: 900 } : {}),
  };
  const allow = config.agents?.entries?.main?.subagents?.allowAgents === undefined;
  if (!Object.keys(limits).length && !allow) return null;
  return { agents: { ...(Object.keys(limits).length ? { defaults: { subagents: limits } } : {}), ...(allow ? { entries: { main: { subagents: { allowAgents: ["*"] } } } } : {}) } };
}

export async function repairBackgroundWork(deps: { gateway: GatewayService }): Promise<void> {
  await patchConfig(deps.gateway, (config) => backgroundWorkPatch(config as BackgroundConfig), { note: "clawdesk: background work limits" });
}

export async function repairScheduleGuard(deps: { gateway: GatewayService }): Promise<void> {
  await patchConfig(deps.gateway, (config) => scheduleGuardPatch(config as CommunicationConfig), { replacePaths: communicationReplacePaths, note: "clawdesk: scheduled runs answer once" });
}
