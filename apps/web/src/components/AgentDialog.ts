import { AGENT_ICONS, AgentIcon, AgentsTag, AgentSummary, iconOf } from "#domain/Api";
import { Menu } from "@effect/ui-kit";
import { Api } from "#services/Api";
import { Command, Component, UiSchema, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AGENT_ICON_NODES } from "./agentIcons.ts";
import { Modal } from "./Sheet.ts";
import {
  Button,
  buttonClass,
  ErrorText,
  Icon,
  inputClass,
  menuItemClass,
  menuPopupClass,
  textareaClass,
} from "./ui.ts";

const iconLabel = (icon: AgentIcon) => icon.replace(/-/g, " ");
const isAgentIcon = (value: string): value is AgentIcon =>
  (AGENT_ICONS as readonly string[]).includes(value);

const FIELD_LABELS: Record<string, string> = {
  created: "created",
  name: "name",
  description: "purpose",
  instructions: "instructions",
  icon: "icon",
  model: "model",
};

const AgentDialogMessage = UiSchema.TaggedEnum({
  UpdatedField: {
    field: Schema.Literals(["name", "description", "instructions"]),
    value: Schema.String,
  },
  ToggledIconMenu: { open: Schema.Boolean },
  PickedIcon: { icon: AgentIcon },
  SubmittedForm: {},
  SucceededSaveAgent: { agent: AgentSummary },
  FailedSaveAgent: { error: Schema.String },
  ClickedRemove: {},
  SucceededRemoveAgent: {},
  FailedRemoveAgent: { error: Schema.String },
  ClickedCancel: {},
  RequestedCloseDialog: {},
  SettledDialog: {},
});

export const AgentDialogEvents = UiSchema.TaggedEnum({
  Saved: { agent: AgentSummary },
  Removed: {},
  RequestedClose: {},
  Settled: {},
});

class SaveAgent extends Command.Service<SaveAgent>()("agents/SaveAgent", {
  args: {
    id: Schema.NullOr(Schema.Number),
    draft: Schema.Struct({
      name: Schema.String,
      description: Schema.String,
      instructions: Schema.String,
      icon: Schema.NullOr(AgentIcon),
    }),
  },
  success: AgentDialogMessage,
  invalidates: () => [AgentsTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id, draft }) =>
          (id === null ? api.createAgent(draft) : api.updateAgent(id, draft)).pipe(
            Effect.match({
              onSuccess: (agent) => AgentDialogMessage.SucceededSaveAgent({ agent }),
              onFailure: (error) => AgentDialogMessage.FailedSaveAgent({ error: error.message }),
            }),
          ),
    ),
  );
}

class RemoveAgent extends Command.Service<RemoveAgent>()("agents/RemoveAgent", {
  args: { id: Schema.Number },
  success: AgentDialogMessage,
  invalidates: () => [AgentsTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id }) =>
          api.removeAgent(id).pipe(
            Effect.match({
              onSuccess: () => AgentDialogMessage.SucceededRemoveAgent(),
              onFailure: (error) => AgentDialogMessage.FailedRemoveAgent({ error: error.message }),
            }),
          ),
    ),
  );
}

const Field = <M, C extends View.Children<M>>(h: Html.H<M>, label: string, control: C) =>
  h.label.class("flex flex-col gap-1.5 text-sm").children(label, control);

/**
 * Creates a specialist, or edits an existing agent: its name, its one-line purpose, and the brief it works from. Any
 * agent can be renamed, the Chief of Staff too, which cannot be removed. An agent's recent changes show below. The
 * parent renders it while it is open, so each opening starts from the agent's current values.
 */
export const AgentDialogNoDeps = Html.component({
  name: "AgentDialog",
  props: Schema.Struct({
    /** The agent to edit; null to create one. */
    agent: Schema.NullOr(AgentSummary),
    /** The team, to name the agents in the change history. */
    agents: Schema.Array(AgentSummary),
    /** The agent's current brief, read when the dialog opens. */
    initialInstructions: Schema.String,
    open: Schema.Boolean,
  }),
  model: Schema.Struct({
    name: Schema.String,
    description: Schema.String,
    instructions: Schema.String,
    /** Null while the agent keeps its role's default. */
    icon: Schema.NullOr(AgentIcon),
    iconMenu: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
    confirmRemove: Schema.Boolean,
  }),
  message: AgentDialogMessage,
  events: AgentDialogEvents,
  restore: false,
}).make({
  init: ($) => ({
    name: $.props.agent?.name ?? "",
    description: $.props.agent?.description ?? "",
    instructions: $.props.agent ? $.props.initialInstructions : "",
    icon: $.props.agent?.icon ?? null,
    iconMenu: false,
    error: null,
    saving: false,
    confirmRemove: false,
  }),
  update: {
    UpdatedField: ($, { field, value }) =>
      field === "name"
        ? $.evolve({ name: value })
        : field === "description"
          ? $.evolve({ description: value })
          : $.evolve({ instructions: value }),
    ToggledIconMenu: ($, { open }) => $.evolve({ iconMenu: open }),
    PickedIcon: ($, { icon }) => $.evolve({ icon, iconMenu: false }),
    SubmittedForm: ($) =>
      $.model.saving || $.model.name.trim() === ""
        ? $.model
        : $.evolve({ saving: true, error: null }).run(
            SaveAgent.make({
              id: $.props.agent?.id ?? null,
              draft: {
                name: $.model.name,
                description: $.model.description,
                instructions: $.model.instructions,
                icon: $.model.icon,
              },
            }),
          ),
    SucceededSaveAgent: ($, { agent }) =>
      $.evolve({ saving: false }).emit(
        AgentDialogEvents.Saved({ agent }),
        AgentDialogEvents.RequestedClose(),
      ),
    FailedSaveAgent: ($, { error }) => $.evolve({ saving: false, error }),
    ClickedRemove: ($) =>
      $.props.agent === null
        ? $.model
        : $.model.confirmRemove
          ? $.run(RemoveAgent.make({ id: $.props.agent.id }))
          : $.evolve({ confirmRemove: true }),
    SucceededRemoveAgent: ($) =>
      $.emit(AgentDialogEvents.Removed(), AgentDialogEvents.RequestedClose()),
    FailedRemoveAgent: ($, { error }) => $.evolve({ error }),
    ClickedCancel: ($) => $.emit(AgentDialogEvents.RequestedClose()),
    RequestedCloseDialog: ($) => $.emit(AgentDialogEvents.RequestedClose()),
    SettledDialog: ($) => $.emit(AgentDialogEvents.Settled()),
  },
  view: (h, model) => {
    const { agent, agents } = h.props;
    const chief = agent?.role === "chief";
    const changes = agent?.changes ?? [];
    const shownIcon = model.icon ?? iconOf({ role: agent?.role ?? "specialist" });
    const update =
      (field: "name" | "description" | "instructions") =>
      ({ value }: { readonly value: string }) =>
        AgentDialogMessage.UpdatedField({ field, value });

    return Modal(h, {
      title: agent ? `Edit ${agent.name}` : "New agent",
      description: agent
        ? "Changes apply from the agent's next answer."
        : "A specialist on your team. Your Chief of Staff can also create agents for you: just ask.",
      open: h.props.open,
      onClose: AgentDialogMessage.RequestedCloseDialog(),
      onClosed: AgentDialogMessage.SettledDialog(),
      children: [
        h.form
          .class("flex flex-col gap-4")
          .on("submit", AgentDialogMessage.SubmittedForm())
          .children(
            // Not a `Field`: a label around the icon button would open its menu on a click on "Name".
            h.div.class("flex flex-col gap-1.5 text-sm").children(
              h.label.attr("for", "agent-name").children("Name"),
              h.div.class("flex gap-2").children(
                Menu(h, {
                  key: "icon",
                  props: {
                    open: model.iconMenu,
                    side: "bottom",
                    align: "start",
                    sideOffset: 4,
                    items: AGENT_ICONS.map((icon) => ({
                      value: icon,
                      label: iconLabel(icon),
                      checked: icon === shownIcon,
                    })),
                  },
                  onEmit: {
                    Highlighted: () => undefined,
                    RequestedQuery: () => undefined,
                    Settled: () => undefined,
                    RequestedOpen: () => AgentDialogMessage.ToggledIconMenu({ open: true }),
                    RequestedClose: () => AgentDialogMessage.ToggledIconMenu({ open: false }),
                    Picked: ({ value }) =>
                      isAgentIcon(value)
                        ? AgentDialogMessage.PickedIcon({ icon: value })
                        : undefined,
                  },
                  view: (iconMenu) =>
                    h.div.class("contents").children(
                      iconMenu
                        .trigger({ element: h.button.attr("type", "button") })
                        .class(buttonClass("outline", "icon"), "size-9 shadow-none")
                        .attrs({ title: "Icon", "aria-label": `Icon: ${iconLabel(shownIcon)}` })
                        .children(Icon(h, AGENT_ICON_NODES[shownIcon])),
                      iconMenu.positioner(h.div.class("z-50 outline-none")).children(
                        iconMenu.popup(h.div.class(menuPopupClass)).children(
                          iconMenu.radioGroup(h.div.class("grid grid-cols-8 gap-0.5")).children(
                            AGENT_ICONS.map((icon) =>
                              iconMenu
                                .radioItem({
                                  element: h.div.key(icon),
                                  value: icon,
                                  closeOnClick: true,
                                })
                                .attr("title", iconLabel(icon))
                                .class(
                                  menuItemClass,
                                  "size-8 justify-center p-0 aria-checked:bg-muted aria-checked:text-foreground",
                                )
                                .children(Icon(h, AGENT_ICON_NODES[icon])),
                            ),
                          ),
                        ),
                      ),
                    ),
                }),
                h.input
                  .attrs({
                    id: "agent-name",
                    placeholder: chief ? "Chief of Staff" : "Researcher",
                    maxlength: "40",
                    required: "",
                  })
                  .class(inputClass, "flex-1")
                  .value(model.name)
                  .on("input", update("name")),
              ),
            ),
            Field(h, "Purpose", [
              h.input
                .attr("placeholder", "Finds and summarizes sources on any topic.")
                .class(inputClass)
                .value(model.description)
                .on("input", update("description")),
            ]),
            Field(h, "Instructions", [
              h.textarea
                .attr("placeholder", "You research topics thoroughly and cite your sources…")
                .class(textareaClass, "max-h-72 min-h-32")
                .value(model.instructions)
                .on("input", update("instructions")),
            ]),
            changes.length > 0 &&
              h.details.class("text-sm").children(
                h.summary
                  .class("cursor-pointer text-muted-foreground")
                  .children(
                    `Revision ${agent?.revision ?? 1} · ${changes.length} ${changes.length === 1 ? "change" : "changes"}`,
                  ),
                h.ol.class("mt-2 flex max-h-40 flex-col gap-1.5 overflow-y-auto").children(
                  changes
                    .slice()
                    .reverse()
                    .map((change) =>
                      h.li
                        .key(String(change.revision))
                        .class("flex flex-col")
                        .children(
                          h.span.children(
                            h.span.class("text-muted-foreground").children(`#${change.revision}`),
                            ` ${change.fields.map((field) => FIELD_LABELS[field] ?? field).join(", ")} by `,
                            change.by === "person"
                              ? "you"
                              : (agents.find((item) => item.id === change.by)?.name ??
                                  "a former agent"),
                            h.span
                              .class("text-muted-foreground")
                              .children(` · ${new Date(change.at).toLocaleString()}`),
                          ),
                          change.reason !== undefined &&
                            h.span.class("text-muted-foreground").children(change.reason),
                        ),
                    ),
                ),
              ),
            ErrorText(h, model.error),
            h.div
              .class(
                "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-between",
              )
              .children(
                agent !== null && !chief
                  ? Button(h, "destructive")
                      .on("click", AgentDialogMessage.ClickedRemove())
                      .children(model.confirmRemove ? `Remove ${agent.name}?` : "Remove")
                  : h.span,
                h.div.class("flex gap-2").children(
                  Button(h, "ghost")
                    .on("click", AgentDialogMessage.ClickedCancel())
                    .children("Cancel"),
                  h.button
                    .attr("type", "submit")
                    .class(buttonClass())
                    .disabled(model.saving || model.name.trim() === "")
                    .children(agent ? "Save" : "Create"),
                ),
              ),
          ),
      ],
    });
  },
});

export const AgentDialog = AgentDialogNoDeps.pipe(
  Component.provide(Layer.merge(SaveAgent.layer, RemoveAgent.layer).pipe(Layer.provide(Api.layer))),
);
