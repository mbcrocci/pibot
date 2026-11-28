import { MAX_WORKSPACE_NAME, MeTag, WorkspaceInfo } from "#domain/Api";
import { Api } from "#services/Api";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { Modal } from "./Sheet.ts";
import { Button, buttonClass, ErrorText, inputClass } from "./ui.ts";

const WorkspaceDialogMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  UpdatedConfirmation: { value: Schema.String },
  SubmittedForm: {},
  SucceededSaveWorkspace: { workspace: WorkspaceInfo },
  FailedSaveWorkspace: { error: Schema.String },
  ClickedRemove: {},
  SucceededRemoveWorkspace: {},
  FailedRemoveWorkspace: { error: Schema.String },
  ClickedCancel: {},
  RequestedCloseDialog: {},
  SettledDialog: {},
});

export const WorkspaceDialogEvents = UiSchema.TaggedEnum({
  /** A workspace was created or renamed. */
  Saved: { workspace: WorkspaceInfo, created: Schema.Boolean },
  Removed: { id: Schema.String },
  RequestedClose: {},
  Settled: {},
});

class SaveWorkspace extends Command.Service<SaveWorkspace>()("workspaces/SaveWorkspace", {
  args: { id: Schema.NullOr(Schema.String), name: Schema.String },
  success: WorkspaceDialogMessage,
  invalidates: () => [MeTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id, name }) =>
          (id === null ? api.createWorkspace(name) : api.renameWorkspace(id, name)).pipe(
            Effect.match({
              onSuccess: (workspace) =>
                WorkspaceDialogMessage.SucceededSaveWorkspace({ workspace }),
              onFailure: (error) =>
                WorkspaceDialogMessage.FailedSaveWorkspace({ error: error.message }),
            }),
          ),
    ),
  );
}

class RemoveWorkspace extends Command.Service<RemoveWorkspace>()("workspaces/RemoveWorkspace", {
  args: { id: Schema.String },
  success: WorkspaceDialogMessage,
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id }) =>
          api.removeWorkspace(id).pipe(
            Effect.match({
              onSuccess: () => WorkspaceDialogMessage.SucceededRemoveWorkspace(),
              onFailure: (error) =>
                WorkspaceDialogMessage.FailedRemoveWorkspace({ error: error.message }),
            }),
          ),
    ),
  );
}

/**
 * Creates a workspace, or renames or removes one. Removing deletes the workspace's whole team and everything it
 * holds, so the person types its name to confirm. The parent renders it while it is open, so each opening starts
 * from the workspace's current name.
 */
export const WorkspaceDialogNoDeps = Html.component({
  name: "WorkspaceDialog",
  props: Schema.Struct({
    /** The workspace to rename or remove; null to create one. */
    workspace: Schema.NullOr(WorkspaceInfo),
    /** False for the person's last workspace, which stays. */
    removable: Schema.Boolean,
    open: Schema.Boolean,
  }),
  model: Schema.Struct({
    name: Schema.String,
    /** What the person typed to confirm a removal; null until they ask to remove. */
    confirmation: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
  }),
  message: WorkspaceDialogMessage,
  events: WorkspaceDialogEvents,
  restore: false,
}).make({
  init: ($) => ({
    name: $.props.workspace?.name ?? "",
    confirmation: null,
    error: null,
    busy: false,
  }),
  update: {
    UpdatedName: ($, { value }) => $.evolve({ name: value }),
    UpdatedConfirmation: ($, { value }) => $.evolve({ confirmation: value }),
    // Enter while confirming a removal, or with the name unchanged, saves nothing.
    SubmittedForm: ($) =>
      $.model.busy ||
      $.model.confirmation !== null ||
      $.model.name.trim() === "" ||
      $.model.name.trim() === $.props.workspace?.name
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            SaveWorkspace.make({ id: $.props.workspace?.id ?? null, name: $.model.name }),
          ),
    SucceededSaveWorkspace: ($, { workspace }) =>
      $.evolve({ busy: false }).emit(
        WorkspaceDialogEvents.Saved({ workspace, created: $.props.workspace === null }),
        WorkspaceDialogEvents.RequestedClose(),
      ),
    FailedSaveWorkspace: ($, { error }) => $.evolve({ busy: false, error }),
    ClickedRemove: ($) => {
      const { workspace } = $.props;
      if (workspace === null || !$.props.removable || $.model.busy) return $.model;
      if ($.model.confirmation === null) return $.evolve({ confirmation: "", error: null });
      return $.model.confirmation.trim() === workspace.name
        ? $.evolve({ busy: true, error: null }).run(RemoveWorkspace.make({ id: workspace.id }))
        : $.model;
    },
    SucceededRemoveWorkspace: ($) =>
      $.props.workspace === null
        ? $.model
        : $.emit(WorkspaceDialogEvents.Removed({ id: $.props.workspace.id })),
    FailedRemoveWorkspace: ($, { error }) => $.evolve({ busy: false, error }),
    ClickedCancel: ($) => $.emit(WorkspaceDialogEvents.RequestedClose()),
    RequestedCloseDialog: ($) => $.emit(WorkspaceDialogEvents.RequestedClose()),
    SettledDialog: ($) => $.emit(WorkspaceDialogEvents.Settled()),
  },
  view: (h, model) => {
    const { workspace, removable } = h.props;
    const removing = model.confirmation !== null && workspace !== null;
    const confirmed = removing && model.confirmation?.trim() === workspace.name;

    return Modal(h, {
      title: workspace === null ? "New workspace" : `${workspace.name} settings`,
      description:
        workspace === null
          ? "A separate team with its own Chief of Staff, memory, tasks, skills, connectors, and routines. Your ChatGPT sign-in is shared."
          : "Renaming keeps everything in the workspace as it is.",
      open: h.props.open,
      onClose: WorkspaceDialogMessage.RequestedCloseDialog(),
      onClosed: WorkspaceDialogMessage.SettledDialog(),
      children: [
        h.form
          .class("flex flex-col gap-4")
          .on("submit", WorkspaceDialogMessage.SubmittedForm())
          .children(
            h.label.class("flex flex-col gap-1.5 text-sm").children(
              "Name",
              h.input
                .attrs({
                  placeholder: "Client work",
                  maxlength: String(MAX_WORKSPACE_NAME),
                  required: "",
                  autofocus: "",
                })
                .class(inputClass)
                .value(model.name)
                .on("input", ({ value }) => WorkspaceDialogMessage.UpdatedName({ value })),
            ),
            removing &&
              h.div
                .class(
                  "flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3",
                )
                .children(
                  h.p.children(
                    "This stops every agent in ",
                    h.strong.children(workspace.name),
                    " and deletes its conversations, memory, tasks, skills, connectors, and routines. It cannot be undone.",
                  ),
                  h.label.class("flex flex-col gap-1.5 text-sm").children(
                    `Type “${workspace.name}” to confirm`,
                    h.input
                      .attr("autocomplete", "off")
                      .class(inputClass)
                      .value(model.confirmation ?? "")
                      .on("input", ({ value }) =>
                        WorkspaceDialogMessage.UpdatedConfirmation({ value }),
                      ),
                  ),
                ),
            ErrorText(h, model.error),
            h.div
              .class(
                "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-between",
              )
              .children(
                workspace !== null && removable
                  ? Button(h, "destructive")
                      .disabled(model.busy || (removing && !confirmed))
                      .on("click", WorkspaceDialogMessage.ClickedRemove())
                      .children(removing ? `Remove ${workspace.name}` : "Remove workspace")
                  : h.span,
                h.div.class("flex gap-2").children(
                  Button(h, "ghost")
                    .on("click", WorkspaceDialogMessage.ClickedCancel())
                    .children("Cancel"),
                  h.button
                    .attr("type", "submit")
                    .class(buttonClass())
                    .disabled(
                      model.busy ||
                        model.name.trim() === "" ||
                        model.name.trim() === workspace?.name,
                    )
                    .children(workspace === null ? "Create" : "Save"),
                ),
              ),
          ),
      ],
    });
  },
});

export const WorkspaceDialog = WorkspaceDialogNoDeps.pipe(
  Component.provide(
    Layer.merge(SaveWorkspace.layer, RemoveWorkspace.layer).pipe(Layer.provide(Api.layer)),
  ),
);
