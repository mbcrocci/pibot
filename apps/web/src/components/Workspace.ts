import {
  type AgentSummary,
  iconOf,
  Me,
  ModelChoice,
  RoutinesTag,
  TasksTag,
  WorkspaceInfo,
} from "#domain/Api";
import { ArtifactRef, taskArtifacts } from "#domain/ArtifactRef";
import type { AgentDoc } from "#domain/Transcript";
import { emptyTranscript } from "#domain/Transcript";
import { workspacePath } from "#domain/WorkspaceId";
import { GetModels } from "#queries/GetModels";
import { ListRoutines } from "#queries/ListRoutines";
import { ListSkills } from "#queries/ListSkills";
import { ListTasks } from "#queries/ListTasks";
import { WatchAgent } from "#queries/WatchAgent";
import { WatchAgents } from "#queries/WatchAgents";
import { Api } from "#services/Api";
import { Browser, Seen } from "#services/Browser";
import { Command, Component, Router, UiSchema, UiStruct } from "@effect/ui";
import { Dialog, Menu } from "@effect/ui-kit";
import { Html, HtmlSubscription } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  AlarmClock,
  BookOpen,
  Bot,
  Brain,
  Cable,
  Check,
  ChevronsUpDown,
  ClipboardList,
  LogOut,
  Settings,
  PanelLeft,
  Pencil,
  Plus,
  ScrollText,
  User,
} from "lucide";
import { agentRoute, AppRoute, memoryRoute, tasksRoute } from "../routes.ts";
import { AgentDialog } from "./AgentDialog.ts";
import { AGENT_ICON_NODES } from "./agentIcons.ts";
import { ArtifactPanel } from "./ArtifactPanel.ts";
import { Chat } from "./Chat.ts";
import { ConnectorsPanel } from "./ConnectorsPanel.ts";
import { MemoryPage } from "./MemoryPage.ts";
import { ModelSelector } from "./ModelSelector.ts";
import { RoutinesPanel } from "./RoutinesPanel.ts";
import { SkillsPanel } from "./SkillsPanel.ts";
import { SystemPromptPanel } from "./SystemPromptPanel.ts";
import { TasksPage } from "./TasksPage.ts";
import { WorkspaceDialog } from "./WorkspaceDialog.ts";
import { Button, Icon, menuItemClass, menuLabelClass, menuPopupClass } from "./ui.ts";

const CHIEF_SUGGESTIONS = [
  "What can you and your team do for me?",
  "Set me up with a research assistant",
  "Plan my week with me",
  "Create a writer who drafts in my voice",
];

const Panel = Schema.Literals([
  "none",
  "create",
  "edit",
  "skills",
  "routines",
  "prompt",
  "connectors",
  "artifact",
  "new-workspace",
  "workspace-settings",
]);
type Panel = typeof Panel.Type;

const WorkspaceMessage = UiSchema.TaggedEnum({
  ChangedAgents: {},
  ChangedAgentView: {},
  CompletedLoadSeen: { seen: Seen },
  RequestedSendChat: { text: Schema.String },
  RequestedStopChat: {},
  RequestedOpenChatArtifact: { artifact: ArtifactRef },
  FailedSendMessage: { error: Schema.String },
  FailedStopAgent: { error: Schema.String },
  PickedModelChoice: { choice: ModelChoice },
  FailedUpdateAgentModel: { error: Schema.String },
  ToggledModelMenu: { open: Schema.Boolean },
  ToggledLevelMenu: { open: Schema.Boolean },
  ToggledAccountMenu: { open: Schema.Boolean },
  PickedAccountAction: { value: Schema.String },
  ToggledWorkspaceMenu: { open: Schema.Boolean },
  PickedWorkspaceMenuItem: { value: Schema.String },
  SavedWorkspaceDialog: { workspace: WorkspaceInfo, created: Schema.Boolean },
  RemovedWorkspaceDialog: { id: Schema.String },
  ClickedPanel: { panel: Panel },
  RequestedClosePanel: {},
  SettledPanel: {},
  SavedAgentDialog: { id: Schema.Number },
  RemovedAgentDialog: {},
  ClickedSidebarToggle: {},
  PressedSidebarShortcut: {},
  ChangedMobile: { mobile: Schema.Boolean },
  ClickedSidebarLink: {},
  RequestedToggleSidebarTasks: {},
  RequestedToggleSidebarMemory: {},
  RequestedCloseMobileSidebar: {},
});

export const WorkspaceEvents = UiSchema.TaggedEnum({ RequestedSignOut: {} });

class LoadSeen extends Command.Service<LoadSeen>()("workspace/LoadSeen", {
  success: WorkspaceMessage,
}) {
  static readonly layer = this.toLayer(
    Browser.useSync(
      (browser) => () =>
        Effect.map(browser.loadSeen, (seen) => WorkspaceMessage.CompletedLoadSeen({ seen })),
    ),
  );
}

/** Notes that this browser was last in the workspace, so a visit to `/` lands here again. */
class RememberWorkspace extends Command.Service<RememberWorkspace>()(
  "workspace/RememberWorkspace",
  { args: { id: Schema.String } },
) {
  static readonly layer = this.toLayer(
    Browser.useSync(
      (browser) =>
        ({ id }) =>
          browser.saveLastWorkspace(id),
    ),
  );
}

/**
 * Loads the page in another workspace, at its home. `replace` leaves no history entry behind, as when the workspace
 * being left was removed.
 */
class OpenWorkspace extends Command.Service<OpenWorkspace>()("workspace/OpenWorkspace", {
  args: { id: Schema.String, replace: Schema.Boolean },
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Browser.useSync(
      (browser) =>
        ({ id, replace }) =>
          Effect.andThen(browser.saveLastWorkspace(id), browser.load(workspacePath(id), replace)),
    ),
  );
}

/**
 * Fetches what agents change from their conversations again: the tasks, so chat links to artifacts saved in other
 * conversations, and the routines, so one an agent set up shows without a reload.
 */
class RefreshAgentWork extends Command.Service<RefreshAgentWork>()("workspace/RefreshAgentWork", {
  invalidates: () => [TasksTag, RoutinesTag],
  mode: "switch",
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

class SaveSeen extends Command.Service<SaveSeen>()("workspace/SaveSeen", {
  args: { seen: Seen },
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Browser.useSync(
      (browser) =>
        ({ seen }) =>
          browser.saveSeen(seen),
    ),
  );
}

class SendMessage extends Command.Service<SendMessage>()("workspace/SendMessage", {
  args: { id: Schema.Number, text: Schema.String },
  success: Schema.Union([WorkspaceMessage, Component.Noop]),
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id, text }) =>
          api.sendMessage(id, text).pipe(
            Effect.match({
              onSuccess: () => Component.noop,
              onFailure: (error) => WorkspaceMessage.FailedSendMessage({ error: error.message }),
            }),
          ),
    ),
  );
}

class StopAgent extends Command.Service<StopAgent>()("workspace/StopAgent", {
  args: { id: Schema.Number },
  success: Schema.Union([WorkspaceMessage, Component.Noop]),
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id }) =>
          api.stopAgent(id).pipe(
            Effect.match({
              onSuccess: () => Component.noop,
              onFailure: (error) => WorkspaceMessage.FailedStopAgent({ error: error.message }),
            }),
          ),
    ),
  );
}

class UpdateAgentModel extends Command.Service<UpdateAgentModel>()("workspace/UpdateAgentModel", {
  args: { id: Schema.Number, choice: ModelChoice },
  success: Schema.Union([WorkspaceMessage, Component.Noop]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id, choice }) =>
          api.updateAgent(id, choice).pipe(
            Effect.match({
              onSuccess: () => Component.noop,
              onFailure: (error) =>
                WorkspaceMessage.FailedUpdateAgentModel({ error: error.message }),
            }),
          ),
    ),
  );
}

const sameChoice = (a: ModelChoice | undefined | null, b: ModelChoice | undefined | null) =>
  a?.model.provider === b?.model.provider &&
  a?.model.modelId === b?.model.modelId &&
  a?.thinkingLevel === b?.thinkingLevel;

const storedChoiceOf = (doc: AgentDoc | undefined): ModelChoice | undefined =>
  doc?.model && doc.thinkingLevel
    ? { model: doc.model, thinkingLevel: doc.thinkingLevel }
    : undefined;

/** The agent the route picks; only the home route picks one. */
const selectedOf = (route: AppRoute) => (route._tag === "Home" ? (route.search.a ?? null) : null);

/** Without a selection, or after the selected agent is removed, the Chief of Staff shows. */
const agentOf = (agents: ReadonlyArray<AgentSummary> | undefined, selected: number | null) =>
  agents?.find((item) => item.id === selected) ?? agents?.find((item) => item.role === "chief");

/**
 * Marks agents seen: one this browser has never seen counts as seen, and the agent on screen is seen up to its
 * newest entry. Returns `null` when nothing changed.
 */
const markSeen = (
  seen: Seen,
  agents: ReadonlyArray<AgentSummary>,
  activeId: number | undefined,
): Seen | null => {
  let changed = false;
  const next: Record<string, number> = { ...seen };
  for (const { id, lastEntryId } of agents) {
    const known = next[id];
    if (known === undefined || (id === activeId && known < lastEntryId)) {
      next[id] = lastEntryId;
      changed = true;
    }
  }
  return changed ? next : null;
};

type AgentStatus = "working" | "done" | undefined;

const WorkspaceDef = Html.component({
  name: "Workspace",
  props: Schema.Struct({
    me: Me,
    /** The workspace this page works in, one of `me.workspaces`. */
    workspace: WorkspaceInfo,
    route: AppRoute,
  }),
  model: Schema.Struct({
    /** A sent message shows right away, until the transcript has a user turn for it. */
    pending: Schema.NullOr(
      Schema.Struct({ agentId: Schema.Number, text: Schema.String, after: Schema.Number }),
    ),
    error: Schema.NullOr(Schema.String),
    panel: Panel,
    /** The artifact the `artifact` panel shows. */
    artifact: Schema.NullOr(ArtifactRef),
    /** False while the panel plays its exit, until it settles and `panel` goes back to `none`. */
    panelOpen: Schema.Boolean,
    /** The latest pick shows at once, until the agent's stored choice catches up. */
    switching: Schema.NullOr(ModelChoice),
    /** The newest entry the person has seen of each agent; null until loaded. */
    seen: Schema.NullOr(Seen),
    sidebarOpen: Schema.Boolean,
    mobile: Schema.Boolean,
    mobileSidebarOpen: Schema.Boolean,
    modelMenu: Schema.Boolean,
    levelMenu: Schema.Boolean,
    accountMenu: Schema.Boolean,
    workspaceMenu: Schema.Boolean,
  }),
  message: WorkspaceMessage,
  events: WorkspaceEvents,
  queries: {
    agents: {
      query: WatchAgents,
      args: () => ({}),
      onChange: () => WorkspaceMessage.ChangedAgents(),
    },
    live: {
      query: WatchAgent,
      args: ({ props, queries }) => {
        if (props.route._tag !== "Home") return undefined;
        const agent = agentOf(
          AsyncResult.isSuccess(queries.agents) ? queries.agents.value : undefined,
          selectedOf(props.route),
        );
        return agent === undefined ? undefined : { id: agent.id };
      },
      // Never show the previous agent's conversation under the next one.
      dropPrevious: true,
      onChange: () => WorkspaceMessage.ChangedAgentView(),
    },
    catalog: { query: GetModels, args: () => ({}) },
    ownSkills: {
      query: ListSkills,
      args: ({ props, queries }) => {
        if (props.route._tag !== "Home") return undefined;
        const agent = agentOf(
          AsyncResult.isSuccess(queries.agents) ? queries.agents.value : undefined,
          selectedOf(props.route),
        );
        return agent === undefined
          ? undefined
          : { owner: { kind: "agent", agentId: agent.id } as const };
      },
    },
    personSkills: { query: ListSkills, args: () => ({ owner: { kind: "person" } as const }) },
    routines: { query: ListRoutines, args: () => ({}) },
    tasks: { query: ListTasks, args: () => ({}) },
  },
  restore: (model) =>
    UiStruct.evolve(model, {
      pending: null,
      panel: "none",
      artifact: null,
      panelOpen: false,
      switching: null,
      modelMenu: false,
      levelMenu: false,
      accountMenu: false,
      workspaceMenu: false,
      mobileSidebarOpen: false,
    }),
});

const agentsOf = (result: AsyncResult.AsyncResult<ReadonlyArray<AgentSummary>, unknown>) =>
  AsyncResult.isSuccess(result) ? result.value : undefined;

/** Records what the person has now seen, and saves it. */
const noteSeen = WorkspaceDef.update(($) => {
  const agents = agentsOf($.queries.agents);
  if ($.model.seen === null || agents === undefined) return $.model;
  // Only the conversation on screen counts as seen.
  const activeId =
    $.props.route._tag === "Home" ? agentOf(agents, selectedOf($.props.route))?.id : undefined;
  const next = markSeen($.model.seen, agents, activeId);
  return next === null ? $.model : $.evolve({ seen: next }).run(SaveSeen.make({ seen: next }));
});

const closeMenus = {
  modelMenu: false,
  levelMenu: false,
  accountMenu: false,
  workspaceMenu: false,
} as const;

/** The workspace menu's items: each workspace by its ID, then these. */
const NEW_WORKSPACE = "new-workspace";
const WORKSPACE_SETTINGS = "workspace-settings";

const toggleSidebar = WorkspaceDef.update(($) =>
  $.model.mobile
    ? $.evolve({ mobileSidebarOpen: (open) => !open })
    : $.evolve({ sidebarOpen: (open) => !open }),
);

const StatusIndicator = WorkspaceDef.fragment((h, status: AgentStatus) =>
  status === "working"
    ? h.span
        .attr("title", "Working")
        .class("ml-auto flex size-4 shrink-0 items-center justify-center")
        .children(
          h.span.class("size-1.5 rounded-full bg-signal animate-signal"),
          h.span.class("sr-only").children("Working"),
        )
    : status === "done"
      ? h.span
          .attr("title", "New reply")
          .class("ml-auto flex size-4 shrink-0 items-center justify-center")
          .children(
            h.span.class("size-1.5 rounded-full bg-signal shadow-[0_0_8px_var(--signal)]"),
            h.span.class("sr-only").children("New reply"),
          )
      : null,
);

/** Up to two letters for the account avatar. */
const initialsOf = (name: string | null) =>
  (name ?? "")
    .split(/[\s@._-]+/)
    .filter((word) => word.length > 0)
    .slice(0, 2)
    .map((word) => word[0])
    .join("");

/** The agent's live state beside its name: a small mono readout, with the dot pulsing while it works. */
const AgentState = <M>(h: Html.H<M>, state: "ready" | "working" | "offline") =>
  h.span
    .attr("data-state", state)
    .class(
      "group/state hidden shrink-0 items-center gap-1.5 rounded-full border border-border px-2 py-0.5 label-mono text-[0.625rem] text-muted-foreground transition-colors duration-200 ease-out sm:inline-flex data-[state=working]:border-signal/25 data-[state=working]:text-signal",
    )
    .children(
      h.span.class(
        "size-1.5 rounded-full bg-muted-foreground/60 group-data-[state=ready]/state:bg-signal/70 group-data-[state=working]/state:bg-signal group-data-[state=working]/state:animate-signal group-data-[state=offline]/state:bg-destructive",
      ),
      state === "working" ? "Working" : state === "offline" ? "Reconnecting" : "Ready",
    );

const headerButtonClass =
  "h-7 rounded-md px-2.5 text-[0.8125rem] font-normal text-muted-foreground hover:text-foreground dark:hover:bg-accent/70 aria-expanded:text-foreground";

/** A header button's label, which narrow screens drop for the icon alone. */
const Label = <M>(h: Html.H<M>, text: string) => h.span.class("hidden sm:inline").children(text);

// The current agent gets a short signal-coloured bar at its leading edge, like a selected channel.
const sidebarButtonClass =
  "peer/menu-button relative flex w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-lg px-2.5 py-2 text-left text-sm text-sidebar-foreground/75 outline-hidden ring-sidebar-ring transition-colors duration-150 ease-out before:absolute before:top-1/2 before:left-0 before:h-3.5 before:w-[3px] before:-translate-y-1/2 before:rounded-r-full before:bg-signal before:opacity-0 before:transition-opacity before:duration-150 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 active:bg-sidebar-accent disabled:pointer-events-none disabled:opacity-50 aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-sidebar-accent-foreground aria-[current=page]:before:opacity-100 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:opacity-80 [&>span:last-child]:truncate";

const AgentIcon = WorkspaceDef.fragment((h, agent: AgentSummary) =>
  Icon(h, AGENT_ICON_NODES[iconOf(agent)]),
);

const SidebarContent = WorkspaceDef.fragment(
  (
    h,
    model: { readonly accountMenu: boolean; readonly workspaceMenu: boolean },
    section: AppRoute["_tag"],
    agents: ReadonlyArray<AgentSummary> | undefined,
    activeId: number | undefined,
    statusOf: (agent: AgentSummary) => AgentStatus,
  ) => {
    const { me, workspace } = h.props;
    return h.div.class("flex h-full w-full flex-col bg-sidebar text-sidebar-foreground").children(
      h.div.class("flex h-14 shrink-0 items-center px-2").children(
        Menu(h, {
          key: "workspace",
          props: {
            open: model.workspaceMenu,
            side: "bottom",
            align: "start",
            sideOffset: 4,
            items: [
              ...me.workspaces.map((item) => ({
                value: item.id,
                label: item.name,
                checked: item.id === workspace.id,
              })),
              { value: NEW_WORKSPACE, label: "New workspace" },
              { value: WORKSPACE_SETTINGS, label: "Workspace settings" },
            ],
          },
          onEmit: {
            RequestedOpen: () => WorkspaceMessage.ToggledWorkspaceMenu({ open: true }),
            RequestedClose: () => WorkspaceMessage.ToggledWorkspaceMenu({ open: false }),
            Picked: ({ value }) => WorkspaceMessage.PickedWorkspaceMenuItem({ value }),
            Highlighted: () => undefined,
            RequestedQuery: () => undefined,
            Settled: () => undefined,
          },
          view: (workspaceMenu) =>
            h.div.class("contents").children(
              workspaceMenu
                .trigger({ element: h.button.attr("type", "button") })
                .class(sidebarButtonClass, "h-11 text-sidebar-foreground")
                .attrs({
                  title: "Switch workspace",
                  "aria-label": `Workspace: ${workspace.name}. Switch workspace`,
                })
                .children(
                  h.span
                    .attr("aria-hidden", "true")
                    .class(
                      "flex size-7 shrink-0 items-center justify-center rounded-lg bg-signal text-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.35),0_0_16px_-4px_var(--signal)]",
                    )
                    .children(Icon(h, Bot, "size-4")),
                  h.div
                    .class("flex min-w-0 flex-col text-left leading-tight")
                    .children(
                      h.span
                        .class("truncate text-[0.8125rem] font-medium")
                        .children(workspace.name),
                      h.span
                        .class("font-mono text-[0.6875rem] text-muted-foreground")
                        .children("pibot"),
                    ),
                  Icon(h, ChevronsUpDown, "ml-auto opacity-50"),
                ),
              workspaceMenu.positioner(h.div.class("z-50 outline-none")).children(
                workspaceMenu.popup(h.div.class(menuPopupClass, "w-60")).children(
                  h.div.class(menuLabelClass).children("Workspaces"),
                  me.workspaces.map((item) =>
                    workspaceMenu
                      .item({ element: h.div.key(item.id), value: item.id })
                      .class(menuItemClass)
                      .attr("aria-current", item.id === workspace.id ? "true" : undefined)
                      .children(
                        h.span.class("min-w-0 flex-1 truncate").children(item.name),
                        item.id === workspace.id && Icon(h, Check, "opacity-70"),
                      ),
                  ),
                  workspaceMenu.separator(h.div.class("-mx-1 my-1 h-px bg-border")),
                  workspaceMenu
                    .item({ element: h.div, value: NEW_WORKSPACE })
                    .class(menuItemClass)
                    .children(Icon(h, Plus), "New workspace"),
                  workspaceMenu
                    .item({ element: h.div, value: WORKSPACE_SETTINGS })
                    .class(menuItemClass)
                    .children(Icon(h, Settings), "Rename or remove…"),
                ),
              ),
            ),
        }),
      ),
      h.div.class("flex min-h-0 flex-1 flex-col gap-2 overflow-auto").children(
        h.div.class("relative flex w-full min-w-0 flex-col px-2 pb-2").children(
          h.div
            .class(
              "flex h-8 shrink-0 items-center gap-2 px-2.5 label-mono text-sidebar-foreground/55",
            )
            .children(
              "Agents",
              agents !== undefined &&
                h.span
                  .class("tabular-nums text-sidebar-foreground/40")
                  .children(String(agents.length)),
            ),
          h.button
            .attrs({ type: "button", title: "New agent" })
            .class(
              "absolute top-1 right-3 flex size-6 cursor-pointer items-center justify-center rounded-md p-0 text-sidebar-foreground/60 outline-hidden ring-sidebar-ring transition-[color,background-color,scale] duration-150 ease-out hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 active:scale-[0.94] [&>svg]:size-4 [&>svg]:shrink-0",
            )
            .on("click", WorkspaceMessage.ClickedPanel({ panel: "create" }))
            .children(Icon(h, Plus), h.span.class("sr-only").children("New agent")),
          h.ul.class("flex w-full min-w-0 flex-col gap-0.5 text-sm").children(
            agents === undefined
              ? [0, 1, 2].map((index) =>
                  h.li
                    .key(String(index))
                    .class("flex h-9 items-center gap-2.5 rounded-lg px-2.5")
                    .children(
                      h.div.class("size-4 animate-pulse rounded-md bg-muted"),
                      h.div
                        .class("h-4 flex-1 animate-pulse rounded-md bg-muted")
                        .style({ maxWidth: `${50 + index * 15}%` }),
                    ),
                )
              : agents.map((agent) =>
                  h.li
                    .key(String(agent.id))
                    .class("group/menu-item relative")
                    .children(
                      h.a
                        .attrs({
                          href: AppRoute.print(
                            agentRoute(agent.role === "chief" ? undefined : agent.id),
                          ),
                          title: agent.description || undefined,
                          "aria-current": agent.id === activeId ? "page" : undefined,
                        })
                        .class(sidebarButtonClass, "h-9")
                        .on("click", WorkspaceMessage.ClickedSidebarLink())
                        .children(
                          AgentIcon(h, agent),
                          h.span.class("truncate").children(agent.name),
                          StatusIndicator(h, statusOf(agent)),
                        ),
                    ),
                ),
          ),
        ),
      ),
      h.div.class("flex flex-col gap-0.5 p-2").children(
        h.a
          .attrs({
            href: AppRoute.print(tasksRoute()),
            "aria-current": section === "Tasks" ? "page" : undefined,
          })
          .class(sidebarButtonClass, "h-8")
          .on("click", WorkspaceMessage.ClickedSidebarLink())
          .children(Icon(h, ClipboardList), h.span.children("Tasks")),
        h.a
          .attrs({
            href: AppRoute.print(memoryRoute()),
            "aria-current": section === "Memory" ? "page" : undefined,
          })
          .class(sidebarButtonClass, "h-8")
          .on("click", WorkspaceMessage.ClickedSidebarLink())
          .children(Icon(h, Brain), h.span.children("Memory")),
        h.button
          .attr("type", "button")
          .class(sidebarButtonClass, "h-8")
          .on("click", WorkspaceMessage.ClickedPanel({ panel: "connectors" }))
          .children(Icon(h, Cable), h.span.children("Connectors")),
        Menu(h, {
          key: "account",
          props: {
            open: model.accountMenu,
            side: "top",
            align: "end",
            sideOffset: 4,
            items: [{ value: "sign-out", label: "Sign out" }],
          },
          onEmit: {
            RequestedOpen: () => WorkspaceMessage.ToggledAccountMenu({ open: true }),
            RequestedClose: () => WorkspaceMessage.ToggledAccountMenu({ open: false }),
            Picked: ({ value }) => WorkspaceMessage.PickedAccountAction({ value }),
            Highlighted: () => undefined,
            RequestedQuery: () => undefined,
            Settled: () => undefined,
          },
          view: (accountMenu) =>
            h.div.class("contents").children(
              accountMenu
                .trigger({ element: h.button.attr("type", "button") })
                .class(sidebarButtonClass, "mt-1 h-12 text-sidebar-foreground")
                .children(
                  h.span
                    .attr("aria-hidden", "true")
                    .class(
                      "flex size-7 shrink-0 items-center justify-center rounded-full border border-sidebar-border bg-sidebar-accent font-mono text-[0.6875rem] font-medium uppercase",
                    )
                    .children(initialsOf(me.name ?? me.email) || Icon(h, User, "size-3.5")),
                  h.div
                    .class("flex min-w-0 flex-col text-left leading-tight")
                    .children(
                      h.span
                        .class("truncate text-[0.8125rem] font-medium")
                        .children(me.name ?? me.email ?? "Signed in"),
                      me.name !== null &&
                        me.email !== null &&
                        h.span
                          .class("truncate font-mono text-[0.6875rem] text-muted-foreground")
                          .children(me.email),
                    ),
                  Icon(h, ChevronsUpDown, "ml-auto opacity-50"),
                ),
              accountMenu
                .positioner(h.div.class("z-50 outline-none"))
                .children(
                  accountMenu
                    .popup(h.div.class(menuPopupClass, "w-56"))
                    .children(
                      h.div
                        .class("px-1.5 py-1 text-xs font-medium text-muted-foreground")
                        .children(
                          "Signed in with ChatGPT",
                          h.div
                            .class("font-normal text-muted-foreground")
                            .children("Your agents keep working after you sign out."),
                        ),
                      accountMenu.separator(h.div.class("-mx-1 my-1 h-px bg-border")),
                      accountMenu
                        .item({ element: h.div, value: "sign-out" })
                        .class(
                          menuItemClass,
                          "text-destructive data-highlighted:bg-destructive/10 data-highlighted:text-destructive",
                        )
                        .children(Icon(h, LogOut), "Sign out"),
                    ),
                ),
            ),
        }),
      ),
    );
  },
);

/** The signed-in page: the team in the sidebar, and the conversation with the agent the route picks. */
export const WorkspaceNoDeps = WorkspaceDef.make({
  init: ($) =>
    $.set({
      pending: null,
      error: null,
      panel: "none",
      artifact: null,
      panelOpen: false,
      switching: null,
      seen: null,
      sidebarOpen: true,
      mobile: false,
      mobileSidebarOpen: false,
      ...closeMenus,
    }).run(LoadSeen.make(), RememberWorkspace.make({ id: $.props.workspace.id })),
  update: {
    // An agent started or finished work, which may have saved artifacts.
    ChangedAgents: ($) => $.combine(noteSeen, ($) => $.run(RefreshAgentWork.make())),
    ChangedAgentView: ($) => {
      const live = $.queries.live;
      const stored = AsyncResult.isSuccess(live) ? storedChoiceOf(live.value.view?.doc) : undefined;
      // The stored choice caught up with the latest pick.
      const caughtUp = $.model.switching !== null && sameChoice($.model.switching, stored);
      return caughtUp
        ? $.combine(($) => $.evolve({ switching: null }), noteSeen)
        : $.combine(noteSeen);
    },
    CompletedLoadSeen: ($, { seen }) => $.combine(($) => $.evolve({ seen }), noteSeen),
    RequestedSendChat: ($, { text }) => {
      const agent = agentOf(agentsOf($.queries.agents), selectedOf($.props.route));
      if (agent === undefined) return $.model;
      const live = $.queries.live;
      const turns = AsyncResult.isSuccess(live) ? (live.value.view?.transcript.turns ?? []) : [];
      const after = turns.filter((turn) => turn.role === "user").length;
      return $.evolve({ error: null, pending: { agentId: agent.id, text, after } }).run(
        SendMessage.make({ id: agent.id, text }),
      );
    },
    RequestedStopChat: ($) => {
      const agent = agentOf(agentsOf($.queries.agents), selectedOf($.props.route));
      return agent === undefined ? $.model : $.run(StopAgent.make({ id: agent.id }));
    },
    RequestedOpenChatArtifact: ($, { artifact }) =>
      $.evolve({ panel: "artifact", artifact, panelOpen: true }),
    FailedSendMessage: ($, { error }) => $.evolve({ pending: null, error }),
    FailedStopAgent: ($, { error }) => $.evolve({ error }),
    PickedModelChoice: ($, { choice }) => {
      const agent = agentOf(agentsOf($.queries.agents), selectedOf($.props.route));
      return agent === undefined
        ? $.model
        : $.evolve({ switching: choice, ...closeMenus }).run(
            UpdateAgentModel.make({ id: agent.id, choice }),
          );
    },
    FailedUpdateAgentModel: ($, { error }) => $.evolve({ switching: null, error }),
    ToggledModelMenu: ($, { open }) => $.evolve({ modelMenu: open }),
    ToggledLevelMenu: ($, { open }) => $.evolve({ levelMenu: open }),
    ToggledAccountMenu: ($, { open }) => $.evolve({ accountMenu: open }),
    ToggledWorkspaceMenu: ($, { open }) => $.evolve({ workspaceMenu: open }),
    PickedWorkspaceMenuItem: ($, { value }) =>
      value === NEW_WORKSPACE || value === WORKSPACE_SETTINGS
        ? $.evolve({
            workspaceMenu: false,
            panel: value,
            panelOpen: true,
            mobileSidebarOpen: false,
          })
        : value === $.props.workspace.id
          ? $.evolve({ workspaceMenu: false })
          : $.evolve({ workspaceMenu: false }).run(
              OpenWorkspace.make({ id: value, replace: false }),
            ),
    // A new workspace opens at once; a renamed one shows its new name when `me` is fetched again.
    SavedWorkspaceDialog: ($, { workspace, created }) =>
      created ? $.run(OpenWorkspace.make({ id: workspace.id, replace: false })) : $.model,
    RemovedWorkspaceDialog: ($, { id }) => {
      const next = $.props.me.workspaces.find((item) => item.id !== id);
      return next === undefined
        ? $.model
        : $.run(OpenWorkspace.make({ id: next.id, replace: true }));
    },
    PickedAccountAction: ($, { value }) =>
      value === "sign-out"
        ? $.evolve({ accountMenu: false }).emit(WorkspaceEvents.RequestedSignOut())
        : $.model,
    ClickedPanel: ($, { panel }) => $.evolve({ panel, panelOpen: true, mobileSidebarOpen: false }),
    RequestedClosePanel: ($) => $.evolve({ panelOpen: false }),
    // Another panel may have opened while this one played its exit.
    SettledPanel: ($) =>
      $.model.panelOpen ? $.model : $.evolve({ panel: "none", artifact: null }),
    SavedAgentDialog: ($, { id }) =>
      $.model.panel === "create"
        ? $.run(Router.push(AppRoute, agentRoute(id)).pipe(Command.asNoop))
        : $.model,
    RemovedAgentDialog: ($) =>
      $.run(Router.push(AppRoute, agentRoute(undefined)).pipe(Command.asNoop)),
    ClickedSidebarToggle: toggleSidebar,
    PressedSidebarShortcut: toggleSidebar,
    ChangedMobile: ($, { mobile }) => $.evolve({ mobile, mobileSidebarOpen: false }),
    ClickedSidebarLink: ($) => $.evolve({ mobileSidebarOpen: false }),
    RequestedToggleSidebarTasks: toggleSidebar,
    RequestedToggleSidebarMemory: toggleSidebar,
    RequestedCloseMobileSidebar: ($) => $.evolve({ mobileSidebarOpen: false }),
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery("(max-width: 767px)", (mobile) =>
      WorkspaceMessage.ChangedMobile({ mobile }),
    ),
    // Ctrl+B or Cmd+B shows and hides the sidebar.
    HtmlSubscription.onDocument(
      "keydown",
      ({ key, ctrl, meta }) =>
        key === "b" && (ctrl || meta) ? WorkspaceMessage.PressedSidebarShortcut() : undefined,
      { preventDefault: true },
    ),
  ],
  view: (h, model) => {
    const agents = agentsOf(h.queries.agents);
    const { route } = h.props;
    const agent = agentOf(agents, selectedOf(route));
    const live = AsyncResult.isSuccess(h.queries.live) ? h.queries.live.value : undefined;
    const view = live?.view ?? undefined;
    const transcript = view?.transcript ?? emptyTranscript;
    const userTurns = transcript.turns.filter((turn) => turn.role === "user").length;
    const pending =
      model.pending !== null &&
      model.pending.agentId === agent?.id &&
      userTurns <= model.pending.after
        ? model.pending.text
        : null;
    const catalog = AsyncResult.isSuccess(h.queries.catalog) ? h.queries.catalog.value : undefined;
    const choice = model.switching ?? storedChoiceOf(view?.doc) ?? catalog?.default;
    const chief = agent?.role === "chief";
    const ownSkills = AsyncResult.isSuccess(h.queries.ownSkills) ? h.queries.ownSkills.value : [];
    const personSkills = AsyncResult.isSuccess(h.queries.personSkills)
      ? h.queries.personSkills.value
      : [];
    const ownNames = new Set(ownSkills.map((skill) => skill.name));
    const skillCount =
      ownSkills.length + personSkills.filter((skill) => !ownNames.has(skill.name)).length;
    const routineCount = AsyncResult.isSuccess(h.queries.routines)
      ? h.queries.routines.value.filter((routine) => routine.agentId === agent?.id).length
      : 0;
    const artifacts = AsyncResult.isSuccess(h.queries.tasks)
      ? taskArtifacts(h.queries.tasks.value)
      : [];
    const activeId = route._tag === "Home" ? agent?.id : undefined;
    const statusOf = (item: AgentSummary): AgentStatus => {
      if (item.working) return "working";
      const known = model.seen?.[item.id];
      return item.id !== activeId && known !== undefined && item.lastEntryId > known
        ? "done"
        : undefined;
    };
    const panelEvents = {
      RequestedClose: () => WorkspaceMessage.RequestedClosePanel(),
      Settled: () => WorkspaceMessage.SettledPanel(),
    };

    return h.div.class("flex min-h-svh w-full bg-sidebar").children(
      // No animation: Ctrl+B toggles it, and a frequent keyboard action should feel instant.
      !model.mobile &&
        model.sidebarOpen &&
        h.aside
          .class("sticky top-0 h-svh w-64 shrink-0 overflow-hidden")
          .children(SidebarContent(h, model, route._tag, agents, activeId, statusOf)),
      model.mobile &&
        Dialog(h, {
          key: "mobile-sidebar",
          props: { open: model.mobileSidebarOpen },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => WorkspaceMessage.RequestedCloseMobileSidebar(),
            Settled: () => undefined,
          },
          view: (dialog) =>
            h.div
              .class("contents")
              .children(
                dialog
                  .portal(h.dialog)
                  ?.children(
                    dialog.backdrop(
                      h.div.class(
                        "fixed inset-0 z-50 bg-black/50 transition-opacity duration-200 ease-out data-ending-style:duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 supports-backdrop-filter:backdrop-blur-xs",
                      ),
                    ),
                    dialog
                      .popup(
                        h.div.class(
                          "fixed inset-y-0 left-0 z-50 flex h-full w-72 flex-col border-r border-sidebar-border outline-none transition-[translate] duration-300 ease-drawer data-ending-style:duration-200 data-ending-style:ease-out data-starting-style:-translate-x-full data-ending-style:-translate-x-full",
                        ),
                      )
                      .children(
                        dialog.title(h.h2).class("sr-only").children("Sidebar"),
                        SidebarContent(h, model, route._tag, agents, activeId, statusOf),
                      ),
                  ),
              ),
        }),

      h.main
        .class(
          "relative flex w-full min-w-0 flex-1 flex-col overflow-hidden bg-background",
          model.mobile && "h-dvh",
          !model.mobile &&
            "sticky top-2 my-2 mr-2 h-[calc(100dvh-1rem)] rounded-xl border border-border shadow-[0_1px_0_rgb(255_255_255/0.04)_inset,0_12px_40px_-12px_rgb(0_0_0/0.5)]",
          !model.mobile && !model.sidebarOpen && "ml-2",
        )
        .children(
          route._tag === "Tasks" &&
            TasksPage(h, {
              props: { agents: agents ?? [], task: route.search.task ?? null },
              onEmit: {
                RequestedToggleSidebar: () => WorkspaceMessage.RequestedToggleSidebarTasks(),
              },
            }),
          route._tag === "Memory" &&
            MemoryPage(h, {
              props: {
                agents: agents ?? [],
                page: route.search.page ?? null,
                view: route.search.view ?? null,
              },
              onEmit: {
                RequestedToggleSidebar: () => WorkspaceMessage.RequestedToggleSidebarMemory(),
              },
            }),
          route._tag === "Home" &&
            agent !== undefined &&
            h.header
              .class("flex h-14 shrink-0 items-center justify-between gap-4 border-b px-3")
              .children(
                h.div
                  .class("flex min-w-0 items-center gap-2.5")
                  .children(
                    Button(h, "ghost", "icon-sm")
                      .attr("title", "Toggle sidebar (Ctrl+B)")
                      .on("click", WorkspaceMessage.ClickedSidebarToggle())
                      .children(
                        Icon(h, PanelLeft),
                        h.span.class("sr-only").children("Toggle sidebar"),
                      ),
                    h.span.class("h-4 w-px shrink-0 bg-border"),
                    h.span
                      .class("flex shrink-0 text-muted-foreground [&_svg]:size-4")
                      .children(AgentIcon(h, agent)),
                    h.span.class("truncate text-sm font-medium").children(agent.name),
                    AgentState(
                      h,
                      live === undefined || live.connected
                        ? agent.working
                          ? "working"
                          : "ready"
                        : "offline",
                    ),
                  ),
                h.div
                  .class(
                    "flex shrink-0 items-center gap-0.5 rounded-lg border border-border bg-card/60 p-0.5 shadow-[inset_0_1px_0_rgb(255_255_255/0.03)]",
                  )
                  .children(
                    Button(h, "ghost", "sm")
                      .class(headerButtonClass)
                      .attr("aria-label", "Skills")
                      .on("click", WorkspaceMessage.ClickedPanel({ panel: "skills" }))
                      .children(
                        Icon(h, BookOpen),
                        Label(h, "Skills"),
                        skillCount > 0 &&
                          h.span
                            .class("font-mono text-[0.6875rem] text-muted-foreground tabular-nums")
                            .children(String(skillCount)),
                      ),
                    Button(h, "ghost", "sm")
                      .class(headerButtonClass)
                      .attr("aria-label", "Routines")
                      .on("click", WorkspaceMessage.ClickedPanel({ panel: "routines" }))
                      .children(
                        Icon(h, AlarmClock),
                        Label(h, "Routines"),
                        routineCount > 0 &&
                          h.span
                            .class("font-mono text-[0.6875rem] text-muted-foreground tabular-nums")
                            .children(String(routineCount)),
                      ),
                    view?.systemPrompt != null &&
                      Button(h, "ghost", "sm")
                        .class(headerButtonClass)
                        .attr("aria-label", "System prompt")
                        .on("click", WorkspaceMessage.ClickedPanel({ panel: "prompt" }))
                        .children(Icon(h, ScrollText), Label(h, "System prompt")),
                    Button(h, "ghost", "sm")
                      .class(headerButtonClass)
                      .attr("aria-label", "Edit")
                      .on("click", WorkspaceMessage.ClickedPanel({ panel: "edit" }))
                      .children(Icon(h, Pencil), Label(h, "Edit")),
                  ),
              ),
          route._tag === "Home" &&
            agent !== undefined &&
            Chat(h, {
              key: String(agent.id),
              props: {
                transcript,
                pending,
                loading: live === undefined || live.view === null,
                icon: iconOf(agent),
                empty: chief
                  ? {
                      title: "Your Chief of Staff",
                      description:
                        "Tell it what you need. It answers, hands work to the right agent, and builds your team as you go.",
                    }
                  : {
                      title: agent.name,
                      description: agent.description || "A specialist on your team.",
                    },
                suggestions: chief ? CHIEF_SUGGESTIONS : [],
                placeholder: `Message ${agent.name}…`,
                artifacts,
              },
              onEmit: {
                RequestedSend: ({ text }) => WorkspaceMessage.RequestedSendChat({ text }),
                RequestedStop: () => WorkspaceMessage.RequestedStopChat(),
                RequestedOpenArtifact: ({ artifact }) =>
                  WorkspaceMessage.RequestedOpenChatArtifact({ artifact }),
              },
              slots: {
                composer:
                  catalog !== undefined && choice !== undefined
                    ? h.div.class("flex items-center gap-2").children(
                        ModelSelector(h, {
                          models: catalog.models,
                          value: choice,
                          modelMenuOpen: model.modelMenu,
                          levelMenuOpen: model.levelMenu,
                          onModelMenu: (open) => WorkspaceMessage.ToggledModelMenu({ open }),
                          onLevelMenu: (open) => WorkspaceMessage.ToggledLevelMenu({ open }),
                          onChange: (choice) => WorkspaceMessage.PickedModelChoice({ choice }),
                        }),
                      )
                    : null,
              },
            }),
          model.error !== null &&
            h.div
              .attr("role", "alert")
              .class(
                "absolute inset-x-0 bottom-32 z-10 mx-auto w-fit max-w-[calc(100%-2rem)] rounded-lg border border-destructive/25 bg-popover px-3 py-2 text-sm text-destructive shadow-lg shadow-black/20",
              )
              .children(model.error),
        ),

      (model.panel === "create" || (model.panel === "edit" && agent !== undefined)) &&
        AgentDialog(h, {
          key: model.panel === "create" ? "create" : `edit:${agent?.id}`,
          props: {
            agent: model.panel === "edit" ? (agent ?? null) : null,
            agents: agents ?? [],
            initialInstructions: view?.doc.instructions ?? "",
            open: model.panelOpen,
          },
          onEmit: {
            Saved: ({ agent }) => WorkspaceMessage.SavedAgentDialog({ id: agent.id }),
            Removed: () => WorkspaceMessage.RemovedAgentDialog(),
            ...panelEvents,
          },
        }),
      model.panel === "skills" &&
        agent !== undefined &&
        SkillsPanel(h, {
          key: String(agent.id),
          props: { agent, open: model.panelOpen },
          onEmit: panelEvents,
        }),
      model.panel === "routines" &&
        agent !== undefined &&
        RoutinesPanel(h, {
          key: String(agent.id),
          props: { agent, agents: agents ?? [], open: model.panelOpen },
          onEmit: panelEvents,
        }),
      model.panel === "prompt" &&
        view?.systemPrompt != null &&
        SystemPromptPanel(h, {
          props: { prompt: view.systemPrompt, open: model.panelOpen },
          onEmit: panelEvents,
        }),
      model.panel === "connectors" &&
        ConnectorsPanel(h, {
          props: { agents: agents ?? [], open: model.panelOpen },
          onEmit: panelEvents,
        }),
      (model.panel === "new-workspace" || model.panel === "workspace-settings") &&
        WorkspaceDialog(h, {
          key: model.panel,
          props: {
            workspace: model.panel === "new-workspace" ? null : h.props.workspace,
            removable: h.props.me.workspaces.length > 1,
            open: model.panelOpen,
          },
          onEmit: {
            Saved: ({ workspace, created }) =>
              WorkspaceMessage.SavedWorkspaceDialog({ workspace, created }),
            Removed: ({ id }) => WorkspaceMessage.RemovedWorkspaceDialog({ id }),
            ...panelEvents,
          },
        }),
      model.panel === "artifact" &&
        model.artifact !== null &&
        ArtifactPanel(h, {
          key: `${model.artifact.taskId}/${model.artifact.name}`,
          props: { artifact: model.artifact, agents: agents ?? [], open: model.panelOpen },
          onEmit: panelEvents,
        }),
    );
  },
});

export const Workspace = WorkspaceNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      LoadSeen.layer,
      SaveSeen.layer,
      RememberWorkspace.layer,
      OpenWorkspace.layer,
      SendMessage.layer,
      StopAgent.layer,
      UpdateAgentModel.layer,
      WatchAgents.layer,
      WatchAgent.layer,
      GetModels.layer,
      ListSkills.layer,
      ListRoutines.layer,
      ListTasks.layer,
      RefreshAgentWork.layer,
    ).pipe(Layer.provide([Api.layer, Browser.layer])),
  ),
);
