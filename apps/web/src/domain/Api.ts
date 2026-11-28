import { Query } from "@effect/ui";
import { Schema } from "effect";

/** A request the server refused; `signedOut` when the session is missing or expired. */
export class ApiError extends Schema.TaggedError<ApiError>()("ApiError", {
  message: Schema.String,
  signedOut: Schema.Boolean,
}) {}

export const ModelRef = Schema.Struct({ provider: Schema.String, modelId: Schema.String });
export type ModelRef = typeof ModelRef.Type;

export const ThinkingLevel = Schema.Literals([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export type ThinkingLevel = typeof ThinkingLevel.Type;

export const ModelChoice = Schema.Struct({ model: ModelRef, thinkingLevel: ThinkingLevel });
export type ModelChoice = typeof ModelChoice.Type;

/** Mirrors `CatalogEntry` in apps/server/src/models.ts. */
export const CatalogModel = Schema.Struct({
  provider: Schema.String,
  modelId: Schema.String,
  name: Schema.String,
  thinkingLevels: Schema.Array(ThinkingLevel),
  available: Schema.Boolean,
});
export type CatalogModel = typeof CatalogModel.Type;

export const ModelCatalog = Schema.Struct({
  models: Schema.Array(CatalogModel),
  default: Schema.optional(ModelChoice),
});
export type ModelCatalog = typeof ModelCatalog.Type;

/** One of the person's workspaces: a team with its own memory, tasks, skills, connectors, and routines. */
export const WorkspaceInfo = Schema.Struct({ id: Schema.String, name: Schema.String });
export type WorkspaceInfo = typeof WorkspaceInfo.Type;

/** The longest workspace name; mirrors `MAX_WORKSPACE_NAME` in apps/server/src/db.ts. */
export const MAX_WORKSPACE_NAME = 60;

/** The signed-in person and their workspaces, oldest first; mirrors `GET /me` in apps/server/src/app.ts. */
export const Me = Schema.Struct({
  email: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  workspaces: Schema.Array(WorkspaceInfo),
});
export type Me = typeof Me.Type;

/** Mirrors `LoginStatus` in apps/server/src/auth.ts, without the session token the cookie carries. */
export const LoginStatus = Schema.Union([
  Schema.Struct({ status: Schema.Literal("idle") }),
  Schema.Struct({ status: Schema.Literal("pending"), url: Schema.optional(Schema.String) }),
  Schema.Struct({ status: Schema.Literal("error"), error: Schema.String }),
  Schema.Struct({ status: Schema.Literal("signed_in") }),
]);
export type LoginStatus = typeof LoginStatus.Type;

export const AgentRole = Schema.Literals(["chief", "specialist"]);
export type AgentRole = typeof AgentRole.Type;

/** Mirrors `AGENT_ICONS` in apps/server/src/team.ts. */
export const AGENT_ICONS = [
  "bot",
  "briefcase",
  "search",
  "microscope",
  "pen-line",
  "newspaper",
  "code",
  "wrench",
  "chart-line",
  "wallet",
  "scale",
  "calendar",
  "mail",
  "megaphone",
  "users",
  "book-open",
  "graduation-cap",
  "languages",
  "brain",
  "lightbulb",
  "sparkles",
  "palette",
  "camera",
  "music",
  "globe",
  "plane",
  "house",
  "shopping-cart",
  "utensils",
  "heart-pulse",
  "dumbbell",
  "shield",
] as const;
export const AgentIcon = Schema.Literals(AGENT_ICONS);
export type AgentIcon = typeof AgentIcon.Type;

/** The icon an agent shows: its own, or its role's default. */
export const iconOf = (agent: {
  readonly role: AgentRole;
  readonly icon?: AgentIcon | undefined;
}) => agent.icon ?? (agent.role === "chief" ? "briefcase" : "bot");

/** The person, or the ID of the agent that did something. */
export const Actor = Schema.Union([Schema.Literal("person"), Schema.Number]);
export type Actor = typeof Actor.Type;

/** One change to an agent; mirrors `AgentChange` in apps/server/src/team.ts. */
export const AgentChange = Schema.Struct({
  revision: Schema.Number,
  at: Schema.String,
  by: Actor,
  reason: Schema.optional(Schema.String),
  fields: Schema.Array(Schema.String),
});
export type AgentChange = typeof AgentChange.Type;

/** Mirrors `AgentSummary` in apps/server/src/workspace.ts. */
export const AgentSummary = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  description: Schema.String,
  role: AgentRole,
  icon: Schema.optional(AgentIcon),
  revision: Schema.optional(Schema.Number),
  changes: Schema.optional(Schema.Array(AgentChange)),
  working: Schema.Boolean,
  lastEntryId: Schema.Number,
});
export type AgentSummary = typeof AgentSummary.Type;

export const AgentDraft = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  instructions: Schema.String,
  /** Null for the role's default. */
  icon: Schema.NullOr(AgentIcon),
});
export type AgentDraft = typeof AgentDraft.Type;

/** The person's skills, for every agent, or one agent's own. */
export const SkillOwner = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("person") }),
  Schema.Struct({ kind: Schema.Literal("agent"), agentId: Schema.Number }),
]);
export type SkillOwner = typeof SkillOwner.Type;

/** Mirrors `SkillSummary` in apps/server/src/skills.ts. */
export const SkillSummary = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  scope: Schema.Literals(["person", "agent"]),
  /** Every file but SKILL.md. */
  files: Schema.Array(Schema.String),
});
export type SkillSummary = typeof SkillSummary.Type;

export const Skill = Schema.Struct({
  ...SkillSummary.fields,
  content: Schema.Record(Schema.String, Schema.String),
});
export type Skill = typeof Skill.Type;

/** One run of a routine; mirrors `RoutineRun` in apps/server/src/routines.ts. */
export const RoutineRun = Schema.Struct({
  trigger: Schema.Literals(["schedule", "manual"]),
  scheduledFor: Schema.String,
  firedAt: Schema.String,
  status: Schema.Literals(["firing", "queued", "done", "unanswered", "skipped"]),
  missed: Schema.optional(Schema.Number),
  answer: Schema.optional(Schema.Number),
  reason: Schema.optional(Schema.String),
  settledAt: Schema.optional(Schema.String),
});
export type RoutineRun = typeof RoutineRun.Type;

/** Mirrors `RoutineSummary` in apps/server/src/routines.ts. */
export const Routine = Schema.Struct({
  id: Schema.String,
  agentId: Schema.Number,
  name: Schema.String,
  prompt: Schema.String,
  schedule: Schema.String,
  timeZone: Schema.String,
  enabled: Schema.Boolean,
  createdAt: Schema.String,
  createdBy: Actor,
  promptBy: Actor,
  runs: Schema.Array(RoutineRun),
  nextRunAt: Schema.optional(Schema.String),
});
export type Routine = typeof Routine.Type;

export const RoutineDraft = Schema.Struct({
  name: Schema.String,
  prompt: Schema.String,
  schedule: Schema.String,
  timeZone: Schema.String,
});
export type RoutineDraft = typeof RoutineDraft.Type;

/** What started the run that changed memory; mirrors `Trigger` in apps/server/src/memory.ts. */
export const MemoryTrigger = Schema.Literals(["person", "agent", "routine", "outside"]);
export type MemoryTrigger = typeof MemoryTrigger.Type;

/** Mirrors `Fact` in apps/server/src/memory.ts; `owner` is "team" or an agent's ID. */
export const Fact = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  owner: Schema.Union([Schema.Literal("team"), Schema.Number]),
  at: Schema.String,
  by: Actor,
  trigger: MemoryTrigger,
});
export type Fact = typeof Fact.Type;

/** Mirrors `PageInfo` in apps/server/src/memory.ts. */
export const PageInfo = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  links: Schema.Array(Schema.String),
  revision: Schema.Number,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  updatedBy: Actor,
  trigger: MemoryTrigger,
  deletedAt: Schema.optional(Schema.String),
  deletedBy: Schema.optional(Actor),
});
export type PageInfo = typeof PageInfo.Type;

export const PageChange = Schema.Struct({
  revision: Schema.Number,
  at: Schema.String,
  by: Actor,
  trigger: MemoryTrigger,
  reason: Schema.optional(Schema.String),
  fields: Schema.Array(Schema.String),
});
export type PageChange = typeof PageChange.Type;

export const PageVersion = Schema.Struct({
  revision: Schema.Number,
  path: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  body: Schema.String,
});
export type PageVersion = typeof PageVersion.Type;

/** `GET /memory/pages/:id`: a page with its content, history, and the pages linking to it. */
export const Page = Schema.Struct({
  ...PageInfo.fields,
  body: Schema.String,
  changes: Schema.Array(PageChange),
  versions: Schema.Array(PageVersion),
  backlinks: Schema.Array(
    Schema.Struct({ id: Schema.String, path: Schema.String, title: Schema.String }),
  ),
});
export type Page = typeof Page.Type;

/** `GET /memory`. */
export const MemoryIndex = Schema.Struct({
  facts: Schema.Array(Fact),
  pages: Schema.Array(PageInfo),
  trash: Schema.Array(PageInfo),
});
export type MemoryIndex = typeof MemoryIndex.Type;

export const PageDraft = Schema.Struct({
  path: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  body: Schema.String,
});
export type PageDraft = typeof PageDraft.Type;

/** Mirrors `STATUSES` in apps/server/src/tasks.ts. */
export const TaskStatus = Schema.Literals([
  "open",
  "in_progress",
  "blocked",
  "review",
  "done",
  "cancelled",
]);
export type TaskStatus = typeof TaskStatus.Type;

/** Mirrors `TaskSummary` in apps/server/src/tasks.ts. */
export const TaskSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  owner: Schema.Number,
  createdBy: Actor,
  status: TaskStatus,
  note: Schema.optional(Schema.String),
  parent: Schema.optional(Schema.String),
  dependsOn: Schema.Array(Schema.String),
  pages: Schema.Array(Schema.String),
  review: Schema.Boolean,
  delivered: Schema.Boolean,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  updatedBy: Actor,
  notices: Schema.Number,
  quiet: Schema.optional(Schema.Boolean),
  artifacts: Schema.Array(Schema.String),
  comments: Schema.Number,
});
export type TaskSummary = typeof TaskSummary.Type;

export const Artifact = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  content: Schema.String,
  revision: Schema.Number,
  at: Schema.String,
  by: Actor,
  promotedTo: Schema.optional(Schema.String),
});
export type Artifact = typeof Artifact.Type;

/** `GET /tasks/:id`: mirrors `FullTask` in apps/server/src/tasks.ts. */
export const FullTask = Schema.Struct({
  ...TaskSummary.fields,
  artifacts: Schema.Array(Artifact),
  comments: Schema.Array(Schema.Struct({ at: Schema.String, by: Actor, text: Schema.String })),
  events: Schema.Array(
    Schema.Struct({
      at: Schema.String,
      by: Actor,
      status: Schema.optional(TaskStatus),
      owner: Schema.optional(Schema.Number),
      note: Schema.optional(Schema.String),
    }),
  ),
  brief: Schema.String,
});
export type FullTask = typeof FullTask.Type;

export const TaskDraft = Schema.Struct({
  title: Schema.String,
  brief: Schema.String,
  ownerId: Schema.Number,
  review: Schema.Boolean,
});
export type TaskDraft = typeof TaskDraft.Type;

export const Access = Schema.Literals(["read", "write"]);
export type Access = typeof Access.Type;

export const ConnectorKind = Schema.Literals(["mcp", "api", "inbound"]);
export type ConnectorKind = typeof ConnectorKind.Type;

export const ConnectorAuth = Schema.Literals(["oauth", "headers", "none"]);
export type ConnectorAuth = typeof ConnectorAuth.Type;

export const ConnectorConfig = Schema.Struct({
  url: Schema.optional(Schema.String),
  auth: Schema.optional(ConnectorAuth),
  clientId: Schema.optional(Schema.String),
  baseUrl: Schema.optional(Schema.String),
  agentId: Schema.optional(Schema.Number),
  instructions: Schema.optional(Schema.String),
});
export type ConnectorConfig = typeof ConnectorConfig.Type;

export const ConnectorState = Schema.Literals([
  "ready",
  "unconfigured",
  "disconnected",
  "authorizing",
  "connecting",
  "connected",
  "error",
]);
export type ConnectorState = typeof ConnectorState.Type;

/** Mirrors `ConnectorView` in apps/server/src/connectors.ts. */
export const Connector = Schema.Struct({
  id: Schema.String,
  kind: ConnectorKind,
  name: Schema.String,
  slug: Schema.String,
  preset: Schema.optional(Schema.String),
  config: ConnectorConfig,
  /** Agent ID → access. */
  grants: Schema.Record(Schema.String, Access),
  status: Schema.Struct({
    state: ConnectorState,
    error: Schema.optional(Schema.String),
    authorizationUrl: Schema.optional(Schema.String),
    tools: Schema.optional(Schema.Struct({ read: Schema.Number, write: Schema.Number })),
  }),
  /** Names of the headers that are set; their values never leave the server. */
  headers: Schema.Array(Schema.String),
  inboundUrl: Schema.optional(Schema.String),
});
export type Connector = typeof Connector.Type;

export const ConnectorPreset = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  setup: Schema.optional(Schema.String),
});
export type ConnectorPreset = typeof ConnectorPreset.Type;

export const Connectors = Schema.Struct({
  connectors: Schema.Array(Connector),
  presets: Schema.Array(ConnectorPreset),
});
export type Connectors = typeof Connectors.Type;

export const NewConnector = Schema.Struct({
  preset: Schema.optional(Schema.String),
  kind: Schema.optional(ConnectorKind),
  name: Schema.optional(Schema.String),
  config: Schema.optional(ConnectorConfig),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type NewConnector = typeof NewConnector.Type;

export const ConnectorChanges = Schema.Struct({
  name: Schema.optional(Schema.String),
  config: Schema.optional(ConnectorConfig),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  grants: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(Access))),
});
export type ConnectorChanges = typeof ConnectorChanges.Type;

export const errorText = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "message" in error &&
  typeof error.message === "string"
    ? error.message
    : String(error);

// Invalidation tags: a write refetches every query under the tags it names.
export const MeTag = Query.Tag("me");
export const AgentsTag = Query.Tag("agents");
export const SkillsTag = Query.Tag("skills");
export const RoutinesTag = Query.Tag("routines");
export const ConnectorsTag = Query.Tag("connectors");
export const MemoryTag = Query.Tag("memory");
export const TasksTag = Query.Tag("tasks");
