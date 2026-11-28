import {
  type Access,
  AgentSummary,
  Connector,
  ConnectorAuth,
  ConnectorChanges,
  type ConnectorKind,
  ConnectorPreset,
  ConnectorsTag,
  NewConnector,
} from "#domain/Api";
import { ListConnectors } from "#queries/ListConnectors";
import { Api } from "#services/Api";
import { Browser } from "#services/Browser";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Cable, Plug, Plus, Trash2, Unplug } from "lucide";
import { CopyButton } from "./CopyButton.ts";
import { Sheet } from "./Sheet.ts";
import {
  Button,
  buttonClass,
  DashedNote,
  ErrorText,
  Icon,
  inputClass,
  selectClass,
  Spinner,
  textareaClass,
} from "./ui.ts";

const KIND_LABELS: Record<ConnectorKind, string> = {
  mcp: "MCP server",
  api: "HTTP API",
  inbound: "Inbound messages",
};

const STATE_LABELS: Record<Connector["status"]["state"], string> = {
  ready: "Ready",
  unconfigured: "Needs setup",
  disconnected: "Not connected",
  authorizing: "Waiting for sign-in",
  connecting: "Connecting",
  connected: "Connected",
  error: "Error",
};

const Option = <M>(h: Html.H<M>, value: string, label: string, selected: boolean) =>
  h.option
    .key(value)
    .attr("value", value)
    .attr("selected", selected ? "" : undefined)
    .children(label);

const StatusBadge = <M>(h: Html.H<M>, status: Connector["status"]) => {
  const tone =
    status.state === "connected" || status.state === "ready"
      ? "bg-emerald-500"
      : status.state === "error" || status.state === "unconfigured"
        ? "bg-destructive"
        : "bg-muted-foreground";
  const busy = status.state === "authorizing" || status.state === "connecting";
  return h.span
    .class("flex items-center gap-1.5 text-xs text-muted-foreground")
    .children(
      busy ? Spinner(h, "size-3") : h.span.class("size-2 rounded-full", tone),
      STATE_LABELS[status.state],
      status.tools ? ` · ${status.tools.read} read, ${status.tools.write} write tools` : "",
    );
};

// ---------------------------------------------------------------------------------------------------------------------
// One connector

const ConnectorCardMessage = UiSchema.TaggedEnum({
  ClickedConnect: {},
  ClickedSignIn: { url: Schema.String },
  ClickedDisconnect: {},
  ClickedRemove: {},
  ChangedGrant: { agentId: Schema.Number, access: Schema.Literals(["none", "read", "write"]) },
  ChangedInboundAgent: { agentId: Schema.Number },
  UpdatedHeaderName: { value: Schema.String },
  UpdatedHeaderValue: { value: Schema.String },
  ClickedSetHeader: {},
  ClickedClearHeader: {},
  SucceededChangeConnector: { connector: Connector, clearHeader: Schema.Boolean },
  FailedChangeConnector: { error: Schema.String },
});

const ConnectorCardEvents = UiSchema.TaggedEnum({
  Failed: { error: Schema.String },
  Succeeded: {},
});

const Change = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal("Connect") }),
  Schema.Struct({ _tag: Schema.Literal("Disconnect") }),
  Schema.Struct({
    _tag: Schema.Literal("Update"),
    changes: ConnectorChanges,
    clearHeader: Schema.Boolean,
  }),
]);

/** Connects, disconnects or changes a connector; a connect that needs a sign-in opens it in a new tab. */
class ChangeConnector extends Command.Service<ChangeConnector>()("connectors/ChangeConnector", {
  args: { id: Schema.String, change: Change },
  success: ConnectorCardMessage,
  invalidates: () => [ConnectorsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api;
      const browser = yield* Browser;
      return ({ id, change }) =>
        (change._tag === "Connect"
          ? api
              .connectConnector(id)
              .pipe(
                Effect.tap((next) =>
                  next.status.authorizationUrl
                    ? browser.openTab(next.status.authorizationUrl)
                    : Effect.void,
                ),
              )
          : change._tag === "Disconnect"
            ? api.disconnectConnector(id)
            : api.updateConnector(id, change.changes)
        ).pipe(
          Effect.match({
            onSuccess: (connector) =>
              ConnectorCardMessage.SucceededChangeConnector({
                connector,
                clearHeader: change._tag === "Update" && change.clearHeader,
              }),
            onFailure: (error) =>
              ConnectorCardMessage.FailedChangeConnector({ error: error.message }),
          }),
        );
    }),
  );
}

class RemoveConnector extends Command.Service<RemoveConnector>()("connectors/RemoveConnector", {
  args: { id: Schema.String },
  success: Schema.Union([ConnectorCardMessage, Component.Noop]),
  invalidates: () => [ConnectorsTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id }) =>
          api.removeConnector(id).pipe(
            Effect.match({
              onSuccess: () => Component.noop,
              onFailure: (error) =>
                ConnectorCardMessage.FailedChangeConnector({ error: error.message }),
            }),
          ),
    ),
  );
}

class OpenTab extends Command.Service<OpenTab>()("connectors/OpenTab", {
  args: { url: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Browser.useSync(
      (browser) =>
        ({ url }) =>
          browser.openTab(url),
    ),
  );
}

const ConnectorCard = Html.component({
  name: "ConnectorCard",
  props: Schema.Struct({ connector: Connector, agents: Schema.Array(AgentSummary) }),
  model: Schema.Struct({
    confirm: Schema.Boolean,
    headerName: Schema.String,
    headerValue: Schema.String,
  }),
  message: ConnectorCardMessage,
  events: ConnectorCardEvents,
  // A secret header's value never goes into history.
  restore: (model) => ({ ...model, headerValue: "" }),
}).make({
  init: () => ({ confirm: false, headerName: "Authorization", headerValue: "" }),
  update: {
    ClickedConnect: ($) =>
      $.run(ChangeConnector.make({ id: $.props.connector.id, change: { _tag: "Connect" } })),
    ClickedSignIn: ($, { url }) => $.run(OpenTab.make({ url })),
    ClickedDisconnect: ($) =>
      $.run(ChangeConnector.make({ id: $.props.connector.id, change: { _tag: "Disconnect" } })),
    ClickedRemove: ($) =>
      $.model.confirm
        ? $.run(RemoveConnector.make({ id: $.props.connector.id }))
        : $.evolve({ confirm: true }),
    ChangedGrant: ($, { agentId, access }) =>
      $.run(
        ChangeConnector.make({
          id: $.props.connector.id,
          change: {
            _tag: "Update",
            clearHeader: false,
            changes: {
              grants: { ...$.props.connector.grants, [agentId]: access === "none" ? null : access },
            },
          },
        }),
      ),
    ChangedInboundAgent: ($, { agentId }) =>
      $.run(
        ChangeConnector.make({
          id: $.props.connector.id,
          change: { _tag: "Update", clearHeader: false, changes: { config: { agentId } } },
        }),
      ),
    UpdatedHeaderName: ($, { value }) => $.evolve({ headerName: value }),
    UpdatedHeaderValue: ($, { value }) => $.evolve({ headerValue: value }),
    ClickedSetHeader: ($) =>
      $.model.headerName.trim() === "" || $.model.headerValue === ""
        ? $.model
        : $.run(
            ChangeConnector.make({
              id: $.props.connector.id,
              change: {
                _tag: "Update",
                clearHeader: true,
                changes: { headers: { [$.model.headerName.trim()]: $.model.headerValue } },
              },
            }),
          ),
    ClickedClearHeader: ($) =>
      $.run(
        ChangeConnector.make({
          id: $.props.connector.id,
          change: {
            _tag: "Update",
            clearHeader: true,
            changes: { headers: { [$.model.headerName.trim()]: "" } },
          },
        }),
      ),
    SucceededChangeConnector: ($, { clearHeader }) =>
      (clearHeader ? $.evolve({ headerValue: "" }) : $.evolve({})).emit(
        ConnectorCardEvents.Succeeded(),
      ),
    FailedChangeConnector: ($, { error }) => $.emit(ConnectorCardEvents.Failed({ error })),
  },
  view: (h, model) => {
    const { connector, agents } = h.props;
    const { status } = connector;
    const usesHeaders =
      connector.kind === "api" || (connector.kind === "mcp" && connector.config.auth === "headers");
    return h.div.class("flex flex-col gap-3 rounded-md border p-3").children(
      h.div.class("flex items-start gap-2").children(
        h.div
          .class("flex min-w-0 flex-col gap-0.5")
          .children(
            h.span.class("font-medium").children(connector.name),
            h.span
              .class("truncate text-xs text-muted-foreground")
              .children(
                KIND_LABELS[connector.kind],
                connector.config.url ? ` · ${connector.config.url}` : "",
                connector.config.baseUrl ? ` · ${connector.config.baseUrl}` : "",
                connector.kind !== "inbound" ? ` · tools ${connector.slug}__…` : "",
              ),
            StatusBadge(h, status),
          ),
        h.div.class("ml-auto flex shrink-0 gap-1").children(
          connector.kind === "mcp" &&
            status.state !== "unconfigured" &&
            (status.state === "connected"
              ? Button(h, "outline", "sm")
                  .on("click", ConnectorCardMessage.ClickedDisconnect())
                  .children(Icon(h, Unplug), "Disconnect")
              : status.state === "authorizing" && status.authorizationUrl
                ? Button(h, "outline", "sm")
                    .on(
                      "click",
                      ConnectorCardMessage.ClickedSignIn({ url: status.authorizationUrl }),
                    )
                    .children(Icon(h, Plug), "Sign in")
                : Button(h, "outline", "sm")
                    .disabled(status.state === "connecting")
                    .on("click", ConnectorCardMessage.ClickedConnect())
                    .children(Icon(h, Plug), "Connect")),
          Button(h, "ghost", "sm")
            .on("click", ConnectorCardMessage.ClickedRemove())
            .children(
              Icon(h, Trash2),
              model.confirm ? "Remove?" : h.span.class("sr-only").children("Remove"),
            ),
        ),
      ),
      ErrorText(h, status.error),
      connector.kind === "inbound"
        ? h.div.class("flex flex-col gap-2 text-sm").children(
            h.label.class("flex items-center gap-2").children(
              "Delivers to",
              h.select
                .class(selectClass)
                .on("change", ({ value }) =>
                  ConnectorCardMessage.ChangedInboundAgent({ agentId: Number(value) }),
                )
                .children(
                  agents.map((agent) =>
                    Option(h, String(agent.id), agent.name, agent.id === connector.config.agentId),
                  ),
                ),
            ),
            connector.inboundUrl !== undefined &&
              h.div.class("flex flex-col gap-1").children(
                h.span
                  .class("text-xs text-muted-foreground")
                  .children(
                    "POST a message (plain text, or JSON with ",
                    h.code.children("text"),
                    ") to this URL. Keep it secret: it is the only credential.",
                  ),
                h.div.class("flex gap-1").children(
                  h.input
                    .attr("readonly", "")
                    .class(inputClass, "font-mono text-xs")
                    .value(connector.inboundUrl),
                  CopyButton(h, {
                    props: { value: connector.inboundUrl, variant: "outline", size: "icon-sm" },
                  }),
                ),
              ),
          )
        : h.div.class("flex flex-col gap-1.5").children(
            h.span.class("text-xs font-medium text-muted-foreground").children("Access"),
            agents.map((agent) => {
              const access = (connector.grants[agent.id] as Access | undefined) ?? "none";
              return h.label
                .key(String(agent.id))
                .class("flex items-center justify-between gap-2 text-sm")
                .children(
                  h.span.class("truncate").children(agent.name),
                  h.select
                    .class(selectClass)
                    .on("change", ({ value }) =>
                      ConnectorCardMessage.ChangedGrant({
                        agentId: agent.id,
                        access: value === "read" || value === "write" ? value : "none",
                      }),
                    )
                    .children(
                      Option(h, "none", "No access", access === "none"),
                      Option(h, "read", "Read", access === "read"),
                      Option(h, "write", "Read & write", access === "write"),
                    ),
                );
            }),
          ),
      usesHeaders &&
        h.div.class("flex flex-col gap-1.5").children(
          h.span
            .class("text-xs font-medium text-muted-foreground")
            .children(
              `Secret headers${connector.headers.length > 0 ? `: ${connector.headers.join(", ")}` : ""}`,
            ),
          h.div.class("flex gap-1").children(
            h.input
              .attr("placeholder", "Header")
              .class(inputClass, "w-40")
              .value(model.headerName)
              .on("input", ({ value }) => ConnectorCardMessage.UpdatedHeaderName({ value })),
            h.input
              .attrs({ type: "password", placeholder: "Value, such as Bearer …" })
              .class(inputClass)
              .value(model.headerValue)
              .on("input", ({ value }) => ConnectorCardMessage.UpdatedHeaderValue({ value })),
            Button(h, "outline", "sm")
              .disabled(model.headerName.trim() === "" || model.headerValue === "")
              .on("click", ConnectorCardMessage.ClickedSetHeader())
              .children("Set"),
            connector.headers.includes(model.headerName.trim()) &&
              Button(h, "ghost", "sm")
                .on("click", ConnectorCardMessage.ClickedClearHeader())
                .children("Clear"),
          ),
        ),
    );
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Adding a connector

const DraftField = Schema.Literals([
  "name",
  "url",
  "clientId",
  "instructions",
  "agentId",
  "headerName",
  "headerValue",
]);

const AddConnectorMessage = UiSchema.TaggedEnum({
  ClickedChoice: { choice: Schema.String },
  UpdatedField: { field: DraftField, value: Schema.String },
  ChangedAuth: { auth: ConnectorAuth },
  SubmittedForm: {},
  SucceededCreateConnector: {},
  FailedCreateConnector: { error: Schema.String },
  ClickedCancel: {},
});

const AddConnectorEvents = UiSchema.TaggedEnum({ Added: {}, Cancelled: {} });

class CreateConnector extends Command.Service<CreateConnector>()("connectors/CreateConnector", {
  args: { input: NewConnector },
  success: AddConnectorMessage,
  invalidates: () => [ConnectorsTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ input }) =>
          api.createConnector(input).pipe(
            Effect.match({
              onSuccess: () => AddConnectorMessage.SucceededCreateConnector(),
              onFailure: (error) =>
                AddConnectorMessage.FailedCreateConnector({ error: error.message }),
            }),
          ),
    ),
  );
}

const AddConnectorModel = Schema.Struct({
  /** A preset's ID, or a kind. */
  choice: Schema.String,
  name: Schema.String,
  url: Schema.String,
  auth: ConnectorAuth,
  clientId: Schema.String,
  instructions: Schema.String,
  agentId: Schema.String,
  headerName: Schema.String,
  headerValue: Schema.String,
  error: Schema.NullOr(Schema.String),
});
type AddConnectorModel = typeof AddConnectorModel.Type;

const toInput = (draft: AddConnectorModel, preset: ConnectorPreset | undefined): NewConnector => {
  if (preset) return { preset: preset.id };
  const kind = draft.choice as ConnectorKind;
  const instructions = draft.instructions.trim() ? { instructions: draft.instructions } : {};
  const headers =
    draft.headerValue !== "" && draft.headerName.trim() !== ""
      ? { headers: { [draft.headerName.trim()]: draft.headerValue } }
      : {};
  return kind === "mcp"
    ? {
        kind,
        name: draft.name,
        config: {
          url: draft.url,
          auth: draft.auth,
          ...(draft.clientId.trim() ? { clientId: draft.clientId.trim() } : {}),
          ...instructions,
        },
        ...(draft.auth === "headers" ? headers : {}),
      }
    : kind === "api"
      ? { kind, name: draft.name, config: { baseUrl: draft.url, ...instructions }, ...headers }
      : { kind, name: draft.name, config: { agentId: Number(draft.agentId) } };
};

const AddConnector = Html.component({
  name: "AddConnector",
  props: Schema.Struct({
    presets: Schema.Array(ConnectorPreset),
    /** Presets already added. */
    taken: Schema.Array(Schema.String),
    agents: Schema.Array(AgentSummary),
  }),
  model: AddConnectorModel,
  message: AddConnectorMessage,
  events: AddConnectorEvents,
  // A secret header's value never goes into history.
  restore: (model) => ({ ...model, headerValue: "" }),
}).make({
  init: ($) => ({
    choice: $.props.presets.find((preset) => !$.props.taken.includes(preset.id))?.id ?? "mcp",
    name: "",
    url: "",
    auth: "oauth",
    clientId: "",
    instructions: "",
    agentId: String($.props.agents[0]?.id ?? ""),
    headerName: "Authorization",
    headerValue: "",
    error: null,
  }),
  update: {
    ClickedChoice: ($, { choice }) => $.evolve({ choice }),
    UpdatedField: ($, { field, value }) => {
      switch (field) {
        case "name":
          return $.evolve({ name: value });
        case "url":
          return $.evolve({ url: value });
        case "clientId":
          return $.evolve({ clientId: value });
        case "instructions":
          return $.evolve({ instructions: value });
        case "agentId":
          return $.evolve({ agentId: value });
        case "headerName":
          return $.evolve({ headerName: value });
        case "headerValue":
          return $.evolve({ headerValue: value });
      }
    },
    ChangedAuth: ($, { auth }) => $.evolve({ auth }),
    SubmittedForm: ($) =>
      $.evolve({ error: null }).run(
        CreateConnector.make({
          input: toInput(
            $.model,
            $.props.presets.find((item) => item.id === $.model.choice),
          ),
        }),
      ),
    SucceededCreateConnector: ($) => $.emit(AddConnectorEvents.Added()),
    FailedCreateConnector: ($, { error }) => $.evolve({ error }),
    ClickedCancel: ($) => $.emit(AddConnectorEvents.Cancelled()),
  },
  view: (h, model) => {
    const { presets, taken, agents } = h.props;
    const preset = presets.find((item) => item.id === model.choice);
    const kind = (preset ? "mcp" : model.choice) as ConnectorKind;
    const update =
      (field: typeof DraftField.Type) =>
      ({ value }: { readonly value: string }) =>
        AddConnectorMessage.UpdatedField({ field, value });
    const choices = [
      ...presets
        .filter((item) => !taken.includes(item.id))
        .map((item) => ({ id: item.id, label: item.name })),
      ...(["mcp", "api", "inbound"] as const).map((item) => ({
        id: item,
        label: KIND_LABELS[item],
      })),
    ];
    return h.form
      .class("flex flex-col gap-3 rounded-md border border-dashed p-3")
      .on("submit", AddConnectorMessage.SubmittedForm())
      .children(
        h.div
          .class("flex items-center gap-2 text-sm font-medium")
          .children(Icon(h, Cable, "size-4"), "New connector"),
        h.div.class("flex flex-wrap gap-1").children(
          choices.map((item) =>
            Button(h, model.choice === item.id ? "secondary" : "ghost", "sm")
              .key(item.id)
              .on("click", AddConnectorMessage.ClickedChoice({ choice: item.id }))
              .children(item.label),
          ),
        ),
        preset
          ? h.div
              .class("flex flex-col gap-1 text-sm")
              .children(
                h.span.class("text-muted-foreground").children(preset.description),
                preset.setup !== undefined &&
                  h.span.class("text-destructive").children(preset.setup),
              )
          : h.div.class("flex flex-col gap-3").children(
              h.label
                .class("flex flex-col gap-1.5 text-sm")
                .children(
                  "Name",
                  h.input
                    .attrs({ maxlength: "40", required: "" })
                    .class(inputClass)
                    .value(model.name)
                    .on("input", update("name")),
                ),
              kind !== "inbound" &&
                h.label.class("flex flex-col gap-1.5 text-sm").children(
                  kind === "mcp" ? "Server URL" : "Base URL",
                  h.input
                    .attrs({
                      placeholder:
                        kind === "mcp" ? "https://example.com/mcp" : "https://api.example.com/v1",
                      required: "",
                    })
                    .class(inputClass)
                    .value(model.url)
                    .on("input", update("url")),
                ),
              kind === "mcp" &&
                h.div.class("flex flex-wrap items-center gap-2 text-sm").children(
                  "Authentication",
                  h.select
                    .class(selectClass)
                    .on("change", ({ value }) =>
                      AddConnectorMessage.ChangedAuth({
                        auth: value === "headers" || value === "none" ? value : "oauth",
                      }),
                    )
                    .children(
                      Option(h, "oauth", "Sign in (OAuth)", model.auth === "oauth"),
                      Option(
                        h,
                        "headers",
                        "Secret header, such as an API key",
                        model.auth === "headers",
                      ),
                      Option(h, "none", "None", model.auth === "none"),
                    ),
                  model.auth === "oauth" &&
                    h.input
                      .attr("placeholder", "OAuth client ID, if the server needs one")
                      .class(inputClass, "flex-1")
                      .value(model.clientId)
                      .on("input", update("clientId")),
                ),
              (kind === "api" || (kind === "mcp" && model.auth === "headers")) &&
                h.div
                  .class("flex gap-1")
                  .children(
                    h.input
                      .class(inputClass, "w-40")
                      .value(model.headerName)
                      .on("input", update("headerName")),
                    h.input
                      .attrs({ type: "password", placeholder: "Value, such as Bearer …" })
                      .class(inputClass)
                      .value(model.headerValue)
                      .on("input", update("headerValue")),
                  ),
              kind === "inbound" &&
                h.label.class("flex items-center gap-2 text-sm").children(
                  "Delivers to",
                  h.select
                    .class(selectClass)
                    .on("change", update("agentId"))
                    .children(
                      agents.map((agent) =>
                        Option(h, String(agent.id), agent.name, String(agent.id) === model.agentId),
                      ),
                    ),
                ),
              kind !== "inbound" &&
                h.label
                  .class("flex flex-col gap-1.5 text-sm")
                  .children(
                    "Notes for agents",
                    h.textarea
                      .attr("placeholder", "What it is for and how to use it well.")
                      .class(textareaClass, "min-h-16")
                      .value(model.instructions)
                      .on("input", update("instructions")),
                  ),
            ),
        ErrorText(h, model.error),
        h.div
          .class("flex justify-end gap-2")
          .children(
            Button(h, "ghost").on("click", AddConnectorMessage.ClickedCancel()).children("Cancel"),
            h.button
              .attr("type", "submit")
              .class(buttonClass())
              .disabled(h.isRunning(CreateConnector))
              .children("Add"),
          ),
      );
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// The panel

const ConnectorsPanelMessage = UiSchema.TaggedEnum({
  ClickedAddConnector: {},
  AddedConnector: {},
  CancelledAddConnector: {},
  FailedConnectorCard: { error: Schema.String },
  SucceededConnectorCard: {},
  RequestedCloseSheet: {},
  SettledSheet: {},
});

export const ConnectorsPanelEvents = UiSchema.TaggedEnum({ RequestedClose: {}, Settled: {} });

/**
 * The person's connectors, opened from the sidebar: MCP servers, HTTP APIs, and inbound message endpoints. The person
 * adds them, signs in, and grants each agent read or write access; agents cannot grant themselves anything.
 */
export const ConnectorsPanelNoDeps = Html.component({
  name: "ConnectorsPanel",
  props: Schema.Struct({ agents: Schema.Array(AgentSummary), open: Schema.Boolean }),
  model: Schema.Struct({ adding: Schema.Boolean, error: Schema.NullOr(Schema.String) }),
  message: ConnectorsPanelMessage,
  events: ConnectorsPanelEvents,
  queries: { connectors: { query: ListConnectors, args: () => ({}) } },
  restore: false,
}).make({
  init: () => ({ adding: false, error: null }),
  update: {
    ClickedAddConnector: ($) => $.evolve({ adding: true }),
    AddedConnector: ($) => $.evolve({ adding: false }),
    CancelledAddConnector: ($) => $.evolve({ adding: false }),
    FailedConnectorCard: ($, { error }) => $.evolve({ error }),
    SucceededConnectorCard: ($) => $.evolve({ error: null }),
    RequestedCloseSheet: ($) => $.emit(ConnectorsPanelEvents.RequestedClose()),
    SettledSheet: ($) => $.emit(ConnectorsPanelEvents.Settled()),
  },
  view: (h, model) => {
    const result = h.queries.connectors;
    const data = AsyncResult.isSuccess(result) ? result.value : undefined;
    return Sheet(h, {
      title: ["Connectors"],
      description:
        "Connect your agents to outside services: MCP servers, HTTP APIs, and messages from elsewhere. Only you grant access. Read access offers an agent only the tools that change nothing; write access offers the rest, which agents confirm with you before using.",
      open: h.props.open,
      onClose: ConnectorsPanelMessage.RequestedCloseSheet(),
      onClosed: ConnectorsPanelMessage.SettledSheet(),
      children: [
        h.div.class("flex flex-col gap-3").children(
          ErrorText(
            h,
            model.error ??
              (AsyncResult.isFailure(result) ? "Connectors couldn't be loaded." : null),
          ),
          data?.connectors.length === 0 && !model.adding && DashedNote(h, "No connectors yet."),
          (data?.connectors ?? []).map((connector) =>
            ConnectorCard(h, {
              key: connector.id,
              props: { connector, agents: h.props.agents },
              onEmit: {
                Failed: ({ error }) => ConnectorsPanelMessage.FailedConnectorCard({ error }),
                Succeeded: () => ConnectorsPanelMessage.SucceededConnectorCard(),
              },
            }),
          ),
          model.adding
            ? AddConnector(h, {
                props: {
                  presets: data?.presets ?? [],
                  taken: (data?.connectors ?? []).flatMap((item) =>
                    item.preset ? [item.preset] : [],
                  ),
                  agents: h.props.agents,
                },
                onEmit: {
                  Added: () => ConnectorsPanelMessage.AddedConnector(),
                  Cancelled: () => ConnectorsPanelMessage.CancelledAddConnector(),
                },
              })
            : Button(h, "outline")
                .on("click", ConnectorsPanelMessage.ClickedAddConnector())
                .children(Icon(h, Plus), "Add connector"),
        ),
      ],
    });
  },
});

export const ConnectorsPanel = ConnectorsPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ChangeConnector.layer,
      RemoveConnector.layer,
      OpenTab.layer,
      CreateConnector.layer,
      ListConnectors.layer,
    ).pipe(Layer.provide([Api.layer, Browser.layer])),
  ),
);
