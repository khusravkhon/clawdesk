import fs from "node:fs";
import path from "node:path";
import fastifyStatic from "@fastify/static";
import { GatewayClientRequestError, GatewayClientRequestTimeoutError } from "@openclaw/gateway-client";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import type { Logger } from "pino";
import { ZodError } from "zod";
import type { ApiErrorDto } from "@clawdesk/shared";
import type { AiSetupService } from "./ai-setup/ai-setup-service.js";
import type { ApprovalsService } from "./approvals/approvals-service.js";
import type { AssistantService } from "./assistant/assistant-service.js";
import type { AuthService } from "./auth/auth-service.js";
import type { BackupService } from "./backups/backup-service.js";
import type { BridgeClient } from "./gateway/bridge-client.js";
import type { SpaceService } from "./space/space-service.js";
import { CompanyService } from "./company/company-service.js";
import { registerCompanyRoutes } from "./routes/company.js";
import type { TeamService } from "./teams/team-service.js";
import type { AuditService } from "./audit/audit-service.js";
import type { SignInSessionManager } from "./ai-setup/signin-sessions.js";
import { ChatSendError, ChatService } from "./chat/chat-service.js";
import { VideoService } from "./video/video-service.js";
import { BudgetExceededError, BudgetService, BudgetUsageUnavailableError } from "./budget/budget-service.js";
import { LibraryService } from "./library/library-service.js";
import { MemoryNoteService } from "./library/memory-note-service.js";
import { DashboardService } from "./dashboard/dashboard-service.js";
import { ScheduleService } from "./schedules/schedule-service.js";
import { ReminderService } from "./schedules/reminder-service.js";
import { registerReminderRoutes } from "./routes/reminders.js";
import type { Db } from "./db/client.js";
import { GatewayUnavailableError, type GatewayService } from "./gateway/gateway-service.js";
import { registerAgentRoutes } from "./routes/agents.js";
import { registerAgentCharterRoutes } from "./routes/agent-charter.js";
import { oneShot } from "./chat/one-shot.js";
import { registerCapabilityRoutes } from "./routes/capabilities.js";
import type { AgentCharterService } from "./company/agent-charter-service.js";
import { registerAiRoutes } from "./routes/ai.js";
import { registerApprovalRoutes } from "./routes/approvals.js";
import { registerAssistantRoutes } from "./routes/assistant.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerChatRoutes } from "./routes/chat.js";
import { registerVideoRoutes } from "./routes/video.js";
import { registerLibraryRoutes } from "./routes/library.js";
import { registerDashboardRoutes } from "./routes/dashboard.js";
import { registerTodayRoutes } from "./routes/today.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerSecurityHeaders } from "./security-headers.js";
import { ChangeBus, topicsOfGatewayEvent } from "./changes/change-bus.js";
import { registerChangeRoutes } from "./routes/changes.js";
import { registerGatewayRestartRoutes } from "./routes/gateway-restart.js";
import type { FreeModelsService } from "./free-models/free-models-service.js";
import { registerFreeModelRoutes } from "./routes/free-models.js";
import { registerScheduleRoutes } from "./routes/schedules.js";
import { registerSourceRoutes } from "./routes/sources.js";
import { registerExtensionRoutes } from "./routes/extensions.js";
import type { McpService } from "./skills/mcp-service.js";
import type { SkillsService } from "./skills/skills-service.js";
import { registerSystemRoutes } from "./routes/system.js";
import { registerOpenClawUpdateRoutes } from "./routes/openclaw-update.js";
import { registerStorageRoutes } from "./routes/storage.js";
import type { AlertService } from "./alerts/alert-service.js";
import { registerAlertRoutes } from "./routes/alerts.js";
import { registerBackgroundWorkRoutes } from "./routes/background-work.js";
import { registerServerLoadRoutes } from "./routes/server-load.js";
import { registerNotionHookRoutes } from "./routes/notion-hook.js";
import { registerChromeRoutes } from "./routes/chrome.js";
import { registerSpaceRoutes } from "./routes/space.js";
import { registerTeamRoutes } from "./routes/teams.js";
import { registerWorkRequestRoutes } from "./routes/work-requests.js";
import { registerWorkItemRoutes } from "./routes/work-items.js";
import { registerActivityRoutes } from "./routes/activity.js";
import type { ActivityService } from "./company/activity-service.js";
import type { WorkItemsService } from "./company/work-items-service.js";
import type { WorkRequestsService } from "./company/work-requests-service.js";
import type { AccessService } from "./company/access-service.js";
import { registerAuditRoutes } from "./routes/audit.js";
import { registerUsageRoutes } from "./routes/usage.js";
import { UsageService } from "./dashboard/usage-service.js";
import { registerTelegramRoutes } from "./routes/telegram.js";
import { registerTemplateRoutes } from "./routes/templates.js";
import type { SourcesService } from "./sources/sources-service.js";
import type { NotionPatternService } from "./sources/notion-pattern.js";
import type { TelegramService } from "./telegram/telegram-service.js";

export type AppDeps = {
  logger: Logger;
  gateway: GatewayService;
  db: Db;
  aiSetup: AiSetupService;
  signIn: SignInSessionManager;
  sandboxEnabled: boolean;
  telegram: TelegramService;
  freeModels: FreeModelsService;
  sources: SourcesService;
  /** How the owner's Notion is organised; absent in tests that do not need it. */
  notionPattern?: NotionPatternService;
  skills: SkillsService;
  mcp: McpService;
  approvals: ApprovalsService;
  assistant: AssistantService;
  auth: AuthService;
  backups: BackupService;
  bridge: BridgeClient;
  /** Studying videos by link; the panel passes its own instance so startup can recover jobs. */
  video?: VideoService;
  /** Kept video originals, read-only for the panel; absent when this install keeps none. */
  videoDir?: string | undefined;
  /** Where the panel keeps its data: the disk the load card measures. */
  dataDir?: string | undefined;
  /** The owner's library of read materials; the panel passes its own instance. */
  library?: LibraryService;
  /** Spending limits; the panel passes its own instance so startup can apply them. */
  budget?: BudgetService;
  notes?: MemoryNoteService;
  reminders?: ReminderService;
  space: SpaceService;
  teams: TeamService;
  /** Stage 6 requests up the company structure; absent in tests that do not need them. */
  requests?: WorkRequestsService;
  /** Stage 5: agents' access to shared folders and MCP servers. */
  access?: AccessService;
  /** Stage 6, part 2: company tasks. */
  workItems?: WorkItemsService;
  /** Stage 4: agents' charters (responsibilities and limits) with versions. */
  charters?: AgentCharterService;
  /** Stage 9: agents' activity for the work list and the office, and a way to hear about changes. */
  activity?: ActivityService;
  onActivity?: (listener: () => void) => () => void;
  audit: AuditService;
  alerts?: AlertService;
  webDist: string | undefined;
  /** Fastify trustProxy: client address and HTTPS come from the proxy's headers (Caddy). */
  trustProxy?: string | false;
};

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ loggerInstance: deps.logger as FastifyBaseLogger, trustProxy: deps.trustProxy ?? false });

  app.setErrorHandler((error, request, reply) => {
    const send = (status: number, body: ApiErrorDto) => reply.status(status).send(body);
    if (error instanceof ZodError) return send(400, { error: "invalid_request", message: "request validation failed", details: error.issues });
    if (error instanceof BudgetUsageUnavailableError) return send(503, { error: "budget_usage_unavailable", message: error.message });
    if (error instanceof BudgetExceededError) return send(409, { error: "budget_exceeded", message: error.reason });
    if (error instanceof ChatSendError) {
      const status = { send_conflict: 409, send_unknown: 503, send_rejected: 422, conversation_missing: 404 }[error.code];
      return send(status, { error: error.code, message: error.message });
    }
    if (error instanceof GatewayUnavailableError) {
      return send(503, { error: "gateway_unavailable", message: error.message, details: { state: error.status.state, hint: error.status.hint } });
    }
    if (error instanceof GatewayClientRequestTimeoutError) return send(504, { error: "gateway_timeout", message: `gateway did not answer ${error.method} in time` });
    if (error instanceof GatewayClientRequestError) {
      request.log.warn({ code: error.gatewayCode, msg: error.message }, "gateway rejected request");
      return send(502, { error: "gateway_error", message: error.message, details: { code: error.gatewayCode } });
    }
    const status = typeof (error as { statusCode?: unknown }).statusCode === "number" ? (error as { statusCode: number }).statusCode : 500;
    if (status >= 500) request.log.error({ err: error }, "unhandled error");
    return send(status, { error: status >= 500 ? "internal_error" : "request_error", message: status >= 500 ? "internal error" : (error as Error).message });
  });

  // An action the owner started and the panel could not carry out. Reads are left out: a page that polls while the
  // Gateway restarts would raise an alert on every poll. A plain 500 is logged as an error and reported from there.
  app.addHook("onSend", async (request, reply, payload) => {
    if (deps.alerts && reply.statusCode >= 500 && request.method !== "GET" && request.url.startsWith("/api/")) {
      let body: { error?: string; message?: string } = {};
      try { body = JSON.parse(String(payload)); } catch { /* not JSON: the status line is enough */ }
      if (body.error !== "internal_error") deps.alerts.report(`${request.method} ${request.routeOptions?.url ?? request.url.split("?")[0]} → ${reply.statusCode}`, body.message ?? body.error ?? "");
    }
    return payload;
  });

  registerSecurityHeaders(app);
  deps.audit.attach(app);
  // First: its guard stands in front of every other /api route.
  registerAuthRoutes(app, deps);
  registerHealthRoutes(app, deps);
  // What changed, for screens that would otherwise poll: the panel's own changes and the Gateway's runs.
  const changes = new ChangeBus();
  registerChangeRoutes(app, changes);
  const leaveGateway = deps.gateway.onEvent?.((event) => changes.emit(topicsOfGatewayEvent(event as { event: string })));
  app.addHook("onClose", async () => leaveGateway?.());
  registerGatewayRestartRoutes(app, deps);
  registerAgentRoutes(app, deps);
  registerAiRoutes(app, deps);
  registerTemplateRoutes(app, deps);
  registerTelegramRoutes(app, deps);
  registerFreeModelRoutes(app, deps);
  registerSourceRoutes(app, deps);
  registerNotionHookRoutes(app, deps);
  registerExtensionRoutes(app, deps);
  registerApprovalRoutes(app, deps);
  registerAssistantRoutes(app, deps);
  registerStorageRoutes(app, deps);
  registerChromeRoutes(app, deps);
  registerAlertRoutes(app, deps);
  registerBackgroundWorkRoutes(app, deps);
  registerServerLoadRoutes(app, deps);
  const personalTimeZone = () => deps.space.mode() === "personal" ? deps.space.get()?.timezone : undefined;
  const budget = deps.budget ?? new BudgetService({ gateway: deps.gateway, db: deps.db, logger: deps.logger.child({ component: "budget" }) });
  registerScheduleRoutes(app, { schedules: new ScheduleService({ ...deps, timeZone: personalTimeZone, checkAutomaticWork: async () => {
    if (deps.space.mode() === "personal") await budget.guard(personalTimeZone() ?? "UTC");
  } }) });
  const reminders = deps.reminders ?? new ReminderService({ db: deps.db, gateway: deps.gateway, telegram: deps.telegram, mode: () => deps.space.mode(), timeZone: personalTimeZone });
  registerReminderRoutes(app, { reminders });
  const library = deps.library ?? new LibraryService(deps.db);
  const chat = new ChatService(deps.gateway, library, deps.db, deps.bridge);
  registerChatRoutes(app, { chat, personal: () => deps.space.mode() === "personal" });

  const notes = deps.notes ?? new MemoryNoteService({ db: deps.db, gateway: deps.gateway, logger: deps.logger.child({ component: "memory-notes" }) });
  registerLibraryRoutes(app, { library, notes, budget, bridge: deps.bridge });
  registerTodayRoutes(app, { ...deps, notes, reminders, chat, library, budget });
  registerVideoRoutes(app, { video: deps.video ?? new VideoService({ db: deps.db, bridge: deps.bridge, chat, logger: deps.logger.child({ component: "video" }), videoDir: deps.videoDir, library }), budget });
  registerDashboardRoutes(app, { dashboard: new DashboardService(deps), timeZone: personalTimeZone });
  registerSystemRoutes(app, deps);
  registerOpenClawUpdateRoutes(app, deps);
  registerSpaceRoutes(app, deps);
  registerTeamRoutes(app, deps);
  registerWorkRequestRoutes(app, deps);
  registerWorkItemRoutes(app, deps);
  registerActivityRoutes(app, deps);
  if (deps.charters) registerAgentCharterRoutes(app, deps.charters);
  registerCapabilityRoutes(app, deps);
  registerCompanyRoutes(app, new CompanyService({ ...deps, model: oneShot(deps.gateway) }));
  registerAuditRoutes(app, deps);
  registerUsageRoutes(app, { usage: new UsageService(deps), timeZone: personalTimeZone });

  if (deps.webDist && fs.existsSync(path.join(deps.webDist, "index.html"))) {
    await app.register(fastifyStatic, { root: deps.webDist, wildcard: false });
    // SPA fallback: any non-API GET serves index.html so client-side routes work on reload.
    app.setNotFoundHandler((request, reply) => {
      // A file of an older build (a tab open across an update) is gone: 404, so the page can reload itself.
      if (request.method === "GET" && !request.url.startsWith("/api/") && !request.url.startsWith("/assets/")) return reply.sendFile("index.html");
      return reply.status(404).send({ error: "not_found", message: `${request.method} ${request.url} not found` } satisfies ApiErrorDto);
    });
  }

  return app;
}
