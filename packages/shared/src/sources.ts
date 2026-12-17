import { z } from "zod";

// Data sources screen (5): what the main agent can read. Secrets go in, only statuses come back.

export const NotionMethod = z.enum(["token", "oauth"]);
export type NotionMethod = z.infer<typeof NotionMethod>;

export const NotionSourceDto = z.object({
  connected: z.boolean(),
  method: NotionMethod.nullable(),
  /** Notion workspace the integration belongs to. */
  workspace: z.string().nullable(),
  /** Integration (bot) name as Notion shows it. */
  integration: z.string().nullable(),
  /** Sign-in through Notion's own page (MCP OAuth) is possible on this server. */
  oauthAvailable: z.boolean(),
  error: z.string().nullable(),
});
export type NotionSourceDto = z.infer<typeof NotionSourceDto>;

export const FolderFileDto = z.object({ name: z.string(), size: z.number(), modifiedAt: z.number(), isDir: z.boolean() });
export type FolderFileDto = z.infer<typeof FolderFileDto>;

export const FolderSyncIssueDto = z.object({
  code: z.enum(["file_too_large", "unsupported_file", "file_unavailable", "file_changed", "folder_depth_limit", "folder_entry_limit", "folder_size_limit", "conflict_requires_review", "folder_unavailable"]),
  path: z.string().max(500).refine((value) => !/[\x00-\x1f\x7f\\]/.test(value) && !/^[A-Za-z]:/.test(value) && !value.startsWith("/") && !value.split("/").some((part) => part === ".." || part === ".")).nullable(),
});
export const FolderSyncStatusDto = z.object({
  agentId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/), folder: z.string().max(60),
  /** A fixed workspace folder (a team's "docs"), else folders/<folder>; readOnly: only mirrored into the workspace. */
  dir: z.string().max(40).nullable().optional(), readOnly: z.boolean().optional(),
  state: z.enum(["pending", "ready", "partial", "error"]),
  lastAttempt: z.number().int().positive().max(8_640_000_000_000_000).nullable(), lastSuccess: z.number().int().positive().max(8_640_000_000_000_000).nullable(),
  conflicts: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(),
  issues: z.array(FolderSyncIssueDto).max(20),
});
export const FolderSyncStatusesDto = z.object({ folders: z.array(FolderSyncStatusDto).max(1000) });
export type FolderSyncStatusesDto = z.infer<typeof FolderSyncStatusesDto>;

export const FolderSourceDto = z.object({
  /** The shared folder is mounted into the Gateway. */
  available: z.boolean(),
  /** Where the person puts files on their own computer. */
  hostPath: z.string().nullable(),
  /** Path the agent uses inside its workspace. */
  agentPath: z.string(),
  files: z.array(FolderFileDto),
  total: z.number(),
  sync: FolderSyncStatusesDto.nullable().optional(),
});
export type FolderSourceDto = z.infer<typeof FolderSourceDto>;

export const GoogleService = z.enum(["gmail", "drive", "docs", "sheets", "calendar"]);
export type GoogleService = z.infer<typeof GoogleService>;

export const GoogleSourceDto = z.object({
  /** The gog tool and the ClawDesk bridge are in the Gateway image. */
  available: z.boolean(),
  /** An OAuth client (the person's own Google Cloud project) is stored. */
  clientConfigured: z.boolean(),
  clientId: z.string().nullable(),
  /** The stored client is the ClawDesk Google app: no Google Cloud steps for the owner. */
  builtInClient: z.boolean(),
  accounts: z.array(z.object({ email: z.string(), services: z.array(z.string()) })),
  error: z.string().nullable(),
});
export type GoogleSourceDto = z.infer<typeof GoogleSourceDto>;

/** GitHub for the main agent: OpenClaw's own GitHub sign-in (device code), stored inside OpenClaw. */
export const GitHubSourceDto = z.object({
  connected: z.boolean(),
  /** GitHub login of the connected account. */
  account: z.string().nullable(),
  error: z.string().nullable(),
});
export type GitHubSourceDto = z.infer<typeof GitHubSourceDto>;

export const StartGitHubSignInResultDto = z.object({
  requestId: z.string(),
  /** Typed by the person at verificationUri. */
  userCode: z.string(),
  verificationUri: z.string(),
  expiresAt: z.number(),
  pollAfterMs: z.number(),
});
export type StartGitHubSignInResultDto = z.infer<typeof StartGitHubSignInResultDto>;

export const PollGitHubSignInRequest = z.object({ requestId: z.string().regex(/^github-device-[a-f0-9]{32}$/) });
export type PollGitHubSignInRequest = z.infer<typeof PollGitHubSignInRequest>;

export const PollGitHubSignInResultDto = z.object({
  status: z.enum(["pending", "success", "access_denied", "expired", "failed"]),
  retryAfterMs: z.number(),
  /** Why it failed, as OpenClaw says: incorrect_device_code, identity_changed, setup_failed… */
  reason: z.string().nullable(),
});
export type PollGitHubSignInResultDto = z.infer<typeof PollGitHubSignInResultDto>;

/** Figma: a personal access token for ClawDesk's read-only figma skill (Figma's MCP sign-in admits only approved apps). */
export const FigmaSourceDto = z.object({
  connected: z.boolean(),
  /** Figma handle of the token's owner. */
  handle: z.string().nullable(),
  error: z.string().nullable(),
});
export type FigmaSourceDto = z.infer<typeof FigmaSourceDto>;

export const ConnectFigmaRequest = z.object({
  token: z
    .string()
    .trim()
    .regex(/^figd_[A-Za-z0-9_-]{20,}$/, "this does not look like a Figma personal access token"),
});
export type ConnectFigmaRequest = z.infer<typeof ConnectFigmaRequest>;

export const SourcesDto = z.object({
  notion: NotionSourceDto,
  folder: FolderSourceDto,
  google: GoogleSourceDto,
  github: GitHubSourceDto,
  figma: FigmaSourceDto,
});
export type SourcesDto = z.infer<typeof SourcesDto>;

export const ConnectNotionTokenRequest = z.object({
  token: z
    .string()
    .trim()
    .regex(/^(ntn_|secret_)[A-Za-z0-9]{20,}$/, "this does not look like a Notion integration secret"),
});
export type ConnectNotionTokenRequest = z.infer<typeof ConnectNotionTokenRequest>;

export const StartNotionOAuthResultDto = z.object({
  /** Open this Notion page; null when the server already had a valid sign-in. */
  authorizationUrl: z.string().nullable(),
  connected: z.boolean(),
});
export type StartNotionOAuthResultDto = z.infer<typeof StartNotionOAuthResultDto>;

/** client_secret_….json of a "Desktop app" OAuth client, as Google offers it for download. */
export const UploadGoogleClientRequest = z.object({ json: z.string().min(20).max(20_000) });
export type UploadGoogleClientRequest = z.infer<typeof UploadGoogleClientRequest>;

const GoogleEmail = z.string().trim().toLowerCase().email().max(254);

export const StartGoogleLoginRequest = z.object({
  email: GoogleEmail,
  services: z.array(GoogleService).min(1),
  /** Read-only scopes unless the owner lets the assistant send mail and edit files. */
  readonly: z.boolean().default(true),
});
export type StartGoogleLoginRequest = z.infer<typeof StartGoogleLoginRequest>;

export const StartGoogleLoginResultDto = z.object({
  authorizationUrl: z.string(),
  /** Google returns straight to this panel; otherwise the person pastes the address. */
  returnsToPanel: z.boolean(),
});
export type StartGoogleLoginResultDto = z.infer<typeof StartGoogleLoginResultDto>;

/** After consent Google sends the browser to a localhost address that does not open; the person pastes it. */
export const CompleteGoogleLoginRequest = z.object({
  redirectUrl: z
    .string()
    .trim()
    .max(4000)
    .regex(/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/.*[?&]code=/, "paste the whole address from the browser, it starts with http://localhost"),
});
export type CompleteGoogleLoginRequest = z.infer<typeof CompleteGoogleLoginRequest>;

// How the owner's data in Notion is organised. Once chosen, every agent works by it: the main agent keeps
// Notion in that structure, juniors hand it their results to file. "custom" is the owner's own description.
export const NotionPattern = z.enum(["second_brain", "tasks_notes", "custom"]);
export type NotionPattern = z.infer<typeof NotionPattern>;

export const NotionPatternDto = z.object({
  /** null: no pattern, agents use Notion as they see fit. */
  pattern: NotionPattern.nullable(),
  /** The owner's description of their structure ("custom"), or extra notes for a built-in pattern. */
  notes: z.string(),
  /** Hour (0–23, panel time zone) of the daily digest of today's and overdue tasks; null: no digest. */
  digestHour: z.number().int().min(0).max(23).nullable(),
  /** A weekly review on Sunday evening: what is in the inbox, stuck projects, tasks without a date. */
  weeklyReview: z.boolean(),
  /** Junior agents that file their results through the main agent (they may ask it). */
  agents: z.number().int().min(0),
});
export type NotionPatternDto = z.infer<typeof NotionPatternDto>;

export const SaveNotionPatternRequest = z
  .object({
    pattern: NotionPattern.nullable(),
    notes: z.string().trim().max(4000).default(""),
    digestHour: z.number().int().min(0).max(23).nullable().default(null),
    weeklyReview: z.boolean().default(false),
  })
  .refine((req) => req.pattern !== "custom" || req.notes.length >= 20, { message: "describe your structure (at least 20 characters)", path: ["notes"] });
export type SaveNotionPatternRequest = z.infer<typeof SaveNotionPatternRequest>;

/** The person's own Chrome, driven by agents through the OpenClaw extension. */
export const ChromeStatusDto = z.object({
  /** false: this install cannot reach the browser tool (no bridge, or the browser plugin is off). */
  available: z.boolean(),
  connected: z.boolean(),
});
export type ChromeStatusDto = z.infer<typeof ChromeStatusDto>;

/** The string pasted into the extension once; it works as a password to the browser. */
export const ChromePairingDto = z.object({ pairingString: z.string().min(1) });
export type ChromePairingDto = z.infer<typeof ChromePairingDto>;

/** Notion tells the panel which pages changed, so a scheduled run does not read everything. */
export const NotionHookChange = z.object({ id: z.string(), type: z.string(), event: z.string(), at: z.number(), by: z.enum(["person", "bot"]) });
export type NotionHookChange = z.infer<typeof NotionHookChange>;
export const NotionHookDto = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    /** The address the owner gives Notion. */
    url: z.string(),
    /** Where the agent asks what changed. */
    agentUrl: z.string(),
    /** Notion's verification token, until the first signed event. */
    token: z.string().nullable(),
    verified: z.boolean(),
    waiting: z.number(),
    lastEventAt: z.number().nullable(),
  }),
]);
export type NotionHookDto = z.infer<typeof NotionHookDto>;
export const ConfirmNotionChangesRequest = z.object({ until: z.number() }).strict();
