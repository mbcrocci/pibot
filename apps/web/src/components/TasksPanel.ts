import {
  type Actor,
  AgentSummary,
  MemoryTag,
  TaskStatus,
  TaskSummary,
  TasksTag,
} from "#domain/Api";
import { GetTask } from "#queries/GetTask";
import { ListTasks } from "#queries/ListTasks";
import { Api } from "#services/Api";
import { Command, Component, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Ban, Check, ClipboardList, FileText, MessageSquare, Plus, RotateCcw, Undo2 } from "lucide";
import { Disclosure } from "./Disclosure.ts";
import { Markdown } from "./Markdown.ts";
import { Sheet } from "./Sheet.ts";
import { Chevron } from "./SystemPromptPanel.ts";
import {
  Button,
  buttonClass,
  DashedNote,
  ErrorText,
  Icon,
  inputClass,
  selectClass,
  textareaClass,
} from "./ui.ts";

const STATUS_LABELS: Record<TaskStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  blocked: "Blocked",
  review: "Review",
  done: "Done",
  cancelled: "Cancelled",
};

const STATUS_TONES: Record<TaskStatus, string> = {
  open: "bg-muted text-muted-foreground",
  in_progress: "bg-sky-500/15 text-sky-700 dark:text-sky-400",
  blocked: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  review: "bg-violet-500/15 text-violet-700 dark:text-violet-400",
  done: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  cancelled: "bg-muted text-muted-foreground line-through",
};

const finished = (status: TaskStatus) => status === "done" || status === "cancelled";

const formatTime = (iso: string) =>
  new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));

const nameOf = (agents: ReadonlyArray<AgentSummary>, by: Actor) =>
  by === "person" ? "you" : (agents.find((agent) => agent.id === by)?.name ?? "a removed agent");

const StatusBadge = <M>(h: Html.H<M>, task: TaskSummary) =>
  h.span
    .class("shrink-0 rounded px-1.5 py-0.5 text-xs font-medium", STATUS_TONES[task.status])
    .children(!task.delivered && !finished(task.status) ? "Waiting" : STATUS_LABELS[task.status]);

const Option = <M>(h: Html.H<M>, value: string, label: string, selected: boolean) =>
  h.option
    .key(value)
    .attr("value", value)
    .attr("selected", selected ? "" : undefined)
    .children(label);

// ---------------------------------------------------------------------------------------------------------------------
// One task

const PromoteField = Schema.Literals(["path", "title", "summary"]);

const TaskItemMessage = UiSchema.TaggedEnum({
  ToggledTask: { open: Schema.Boolean },
  ClickedArtifact: { name: Schema.String },
  UpdatedText: { value: Schema.String },
  ClickedComment: {},
  ClickedStatus: { status: TaskStatus },
  ChangedOwner: { ownerId: Schema.Number },
  ClickedPromote: { title: Schema.String },
  UpdatedPromoteField: { field: PromoteField, value: Schema.String },
  SubmittedPromote: {},
  ClickedCancelPromote: {},
  SucceededChangeTask: {},
  FailedChangeTask: { error: Schema.String },
});

const TaskChange = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("comment"), text: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("update"),
    status: Schema.NullOr(TaskStatus),
    ownerId: Schema.NullOr(Schema.Number),
    note: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("promote"),
    artifact: Schema.String,
    path: Schema.String,
    title: Schema.String,
    summary: Schema.String,
  }),
]);

/** Comments on a task, moves it along or reassigns it, or keeps one of its artifacts in memory. */
class ChangeTask extends Command.Service<ChangeTask>()("tasks/ChangeTask", {
  args: { id: Schema.String, change: TaskChange },
  success: TaskItemMessage,
  invalidates: () => [TasksTag, MemoryTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id, change }) =>
          (change.kind === "comment"
            ? api.commentTask(id, change.text)
            : change.kind === "update"
              ? api.updateTask(id, {
                  ...(change.status === null ? {} : { status: change.status }),
                  ...(change.ownerId === null ? {} : { ownerId: change.ownerId }),
                  ...(change.note.trim() === "" ? {} : { note: change.note }),
                })
              : api.promoteArtifact(id, change.artifact, {
                  path: change.path,
                  title: change.title,
                  summary: change.summary,
                })
          ).pipe(
            Effect.match({
              onSuccess: () => TaskItemMessage.SucceededChangeTask(),
              onFailure: (error) => TaskItemMessage.FailedChangeTask({ error: error.message }),
            }),
          ),
    ),
  );
}

const TaskItem = Html.component({
  name: "TaskItem",
  props: Schema.Struct({ task: TaskSummary, agents: Schema.Array(AgentSummary) }),
  model: Schema.Struct({
    open: Schema.Boolean,
    artifact: Schema.NullOr(Schema.String),
    text: Schema.String,
    promoting: Schema.Boolean,
    path: Schema.String,
    title: Schema.String,
    summary: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: TaskItemMessage,
  queries: {
    full: {
      query: GetTask,
      args: ({ model, props }) => (model.open ? { id: props.task.id } : undefined),
    },
  },
}).make({
  init: () => ({
    open: false,
    artifact: null,
    text: "",
    promoting: false,
    path: "",
    title: "",
    summary: "",
    error: null,
  }),
  update: {
    ToggledTask: ($, { open }) => $.evolve({ open }),
    ClickedArtifact: ($, { name }) =>
      $.evolve({ artifact: $.model.artifact === name ? null : name, promoting: false }),
    UpdatedText: ($, { value }) => $.evolve({ text: value }),
    ClickedComment: ($) =>
      $.model.text.trim() === ""
        ? $.model
        : $.evolve({ error: null }).run(
            ChangeTask.make({
              id: $.props.task.id,
              change: { kind: "comment", text: $.model.text },
            }),
          ),
    ClickedStatus: ($, { status }) =>
      $.evolve({ error: null }).run(
        ChangeTask.make({
          id: $.props.task.id,
          change: { kind: "update", status, ownerId: null, note: $.model.text },
        }),
      ),
    ChangedOwner: ($, { ownerId }) =>
      $.evolve({ error: null }).run(
        ChangeTask.make({
          id: $.props.task.id,
          change: { kind: "update", status: null, ownerId, note: $.model.text },
        }),
      ),
    ClickedPromote: ($, { title }) =>
      $.evolve({ promoting: true, path: "", title, summary: "", error: null }),
    UpdatedPromoteField: ($, { field, value }) =>
      field === "path"
        ? $.evolve({ path: value })
        : field === "title"
          ? $.evolve({ title: value })
          : $.evolve({ summary: value }),
    SubmittedPromote: ($) => {
      const { artifact, path, title, summary } = $.model;
      return artifact === null || [path, title, summary].some((value) => value.trim() === "")
        ? $.model
        : $.evolve({ error: null }).run(
            ChangeTask.make({
              id: $.props.task.id,
              change: { kind: "promote", artifact, path, title, summary },
            }),
          );
    },
    ClickedCancelPromote: ($) => $.evolve({ promoting: false }),
    SucceededChangeTask: ($) => $.evolve({ text: "", promoting: false }),
    FailedChangeTask: ($, { error }) => $.evolve({ error }),
  },
  view: (h, model) => {
    const { task, agents } = h.props;
    const full = h.queries.full;
    const busy = h.isRunning(ChangeTask);
    const statusButton = (
      status: TaskStatus,
      label: string,
      icon: typeof Check,
      variant: "default" | "outline" | "destructive" = "outline",
    ) =>
      Button(h, variant, "sm")
        .key(status)
        .disabled(busy)
        .on("click", TaskItemMessage.ClickedStatus({ status }))
        .children(Icon(h, icon), label);
    const promoteInput = (field: typeof PromoteField.Type, placeholder: string, value: string) =>
      h.input
        .attrs({ placeholder, required: "", "aria-label": field })
        .class(inputClass, field === "path" && "font-mono")
        .value(value)
        .on("input", ({ value }) => TaskItemMessage.UpdatedPromoteField({ field, value }));

    return Disclosure(h, {
      key: task.id,
      open: model.open,
      onToggle: (open) => TaskItemMessage.ToggledTask({ open }),
      class: "rounded-md border",
      triggerClass:
        "flex w-full cursor-pointer items-start gap-2 p-3 text-left [&[aria-expanded=true]_.chevron]:rotate-90",
      panelClass: "flex flex-col gap-3 border-t px-4 py-3",
      trigger: [
        h.span.class("mt-0.5").children(Chevron(h)),
        h.span
          .class("flex min-w-0 flex-1 flex-col gap-0.5")
          .children(
            h.span
              .class("flex flex-wrap items-baseline gap-x-2")
              .children(
                h.span.class("font-mono text-xs text-muted-foreground").children(task.id),
                h.span.class("text-sm font-medium").children(task.title),
              ),
            h.span
              .class("text-xs text-muted-foreground")
              .children(
                `${nameOf(agents, task.owner)} · from ${nameOf(agents, task.createdBy)}`,
                !task.delivered && !finished(task.status)
                  ? ` · waits on ${task.dependsOn.join(", ")}`
                  : "",
                task.quiet ? " · quiet" : "",
              ),
            task.note !== undefined &&
              h.span.class("text-sm text-muted-foreground").children(task.note),
          ),
        StatusBadge(h, task),
      ],
      panel: () => {
        if (!AsyncResult.isSuccess(full)) {
          return [
            AsyncResult.isFailure(full)
              ? ErrorText(h, "This task couldn't be loaded.")
              : h.p.class("text-sm text-muted-foreground").children("Loading…"),
          ];
        }
        const detail = full.value;
        const selected = detail.artifacts.find((item) => item.name === model.artifact);
        const meta = [
          task.parent && `Part of ${task.parent}`,
          task.dependsOn.length > 0 && `Depends on ${task.dependsOn.join(", ")}`,
          task.pages.length > 0 && `Pages: ${task.pages.join(", ")}`,
          task.review && "Reviewed by its creator",
        ].filter((item): item is string => typeof item === "string");
        return [
          Markdown(h, detail.brief, { id: `task:${task.id}` }),
          meta.length > 0 && h.p.class("text-xs text-muted-foreground").children(meta.join(" · ")),

          detail.artifacts.length > 0 &&
            h.section.class("flex flex-col gap-2").children(
              h.h4.class("text-xs font-medium text-muted-foreground").children("Artifacts"),
              h.div.class("flex flex-wrap gap-1").children(
                detail.artifacts.map((item) =>
                  Button(h, model.artifact === item.name ? "secondary" : "ghost", "sm")
                    .key(item.name)
                    .on("click", TaskItemMessage.ClickedArtifact({ name: item.name }))
                    .children(Icon(h, FileText), item.title),
                ),
              ),
              selected !== undefined &&
                h.div.class("flex flex-col gap-2 rounded-md bg-muted/40 p-3").children(
                  h.p
                    .class("text-xs text-muted-foreground")
                    .children(
                      `Revision ${selected.revision} by ${nameOf(agents, selected.by)} · ${formatTime(selected.at)}`,
                      selected.promotedTo ? ` · kept in memory as ${selected.promotedTo}` : "",
                    ),
                  Markdown(h, selected.content, { id: `artifact:${task.id}:${selected.name}` }),
                  task.status === "done" &&
                    (model.promoting
                      ? h.form
                          .class("flex flex-col gap-2")
                          .on("submit", TaskItemMessage.SubmittedPromote())
                          .children(
                            h.div
                              .class("grid gap-2 sm:grid-cols-2")
                              .children(
                                promoteInput("path", "templates/proposal", model.path),
                                promoteInput("title", "Title", model.title),
                              ),
                            promoteInput("summary", "One line: what the page holds", model.summary),
                            h.div
                              .class("flex justify-end gap-2")
                              .children(
                                Button(h, "ghost", "sm")
                                  .on("click", TaskItemMessage.ClickedCancelPromote())
                                  .children("Cancel"),
                                h.button
                                  .attr("type", "submit")
                                  .class(buttonClass("default", "sm"))
                                  .disabled(busy)
                                  .children("Keep in memory"),
                              ),
                          )
                      : Button(h, "outline", "sm")
                          .class("self-start")
                          .on("click", TaskItemMessage.ClickedPromote({ title: selected.title }))
                          .children(Icon(h, Plus), "Keep in memory")),
                ),
            ),

          detail.comments.length > 0 &&
            h.section.class("flex flex-col gap-1").children(
              h.h4.class("text-xs font-medium text-muted-foreground").children("Comments"),
              h.ul.class("flex flex-col gap-2 text-sm").children(
                detail.comments.map((comment, index) =>
                  h.li
                    .key(String(index))
                    .class("flex flex-col")
                    .children(
                      h.span
                        .class("text-xs text-muted-foreground")
                        .children(`${nameOf(agents, comment.by)} · ${formatTime(comment.at)}`),
                      h.span.class("whitespace-pre-wrap").children(comment.text),
                    ),
                ),
              ),
            ),

          h.section.class("flex flex-col gap-1").children(
            h.h4.class("text-xs font-medium text-muted-foreground").children("History"),
            h.ul.class("flex flex-col gap-0.5 text-xs text-muted-foreground").children(
              detail.events
                .slice()
                .reverse()
                .map((event, index) =>
                  h.li
                    .key(String(index))
                    .children(
                      `${formatTime(event.at)} · ${nameOf(agents, event.by)}: ` +
                        [
                          event.status && STATUS_LABELS[event.status].toLowerCase(),
                          event.owner !== undefined && `to ${nameOf(agents, event.owner)}`,
                          event.note,
                        ]
                          .filter(Boolean)
                          .join(" · "),
                    ),
                ),
            ),
          ),

          h.textarea
            .attrs({
              placeholder: "A comment, or a note for the buttons below",
              "aria-label": "Comment or note",
            })
            .class(textareaClass, "min-h-16")
            .value(model.text)
            .on("input", ({ value }) => TaskItemMessage.UpdatedText({ value })),
          ErrorText(h, model.error),
          h.div.class("flex flex-wrap items-center justify-end gap-2").children(
            !finished(task.status) &&
              h.select
                .class(selectClass, "mr-auto")
                .attr("aria-label", "Owner")
                .disabled(busy)
                .on("change", ({ value }) =>
                  TaskItemMessage.ChangedOwner({ ownerId: Number(value) }),
                )
                .children(
                  agents.map((agent) =>
                    Option(h, String(agent.id), agent.name, agent.id === task.owner),
                  ),
                ),
            Button(h, "outline", "sm")
              .disabled(busy || model.text.trim() === "")
              .on("click", TaskItemMessage.ClickedComment())
              .children(Icon(h, MessageSquare), "Comment"),
            task.status === "review" && statusButton("in_progress", "Send back", Undo2),
            task.status === "review" && statusButton("done", "Accept", Check, "default"),
            task.status === "blocked" && statusButton("in_progress", "Unblock", RotateCcw),
            finished(task.status)
              ? statusButton("in_progress", "Reopen", RotateCcw)
              : statusButton("cancelled", "Cancel", Ban, "destructive"),
          ),
        ];
      },
    });
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Adding a task

const NewTaskMessage = UiSchema.TaggedEnum({
  UpdatedTitle: { value: Schema.String },
  UpdatedBrief: { value: Schema.String },
  ChangedOwner: { ownerId: Schema.Number },
  ToggledReview: { review: Schema.Boolean },
  SubmittedForm: {},
  SucceededCreateTask: {},
  FailedCreateTask: { error: Schema.String },
  ClickedCancel: {},
});

const NewTaskEvents = UiSchema.TaggedEnum({ Added: {}, Cancelled: {} });

class CreateTask extends Command.Service<CreateTask>()("tasks/CreateTask", {
  args: {
    title: Schema.String,
    brief: Schema.String,
    ownerId: Schema.Number,
    review: Schema.Boolean,
  },
  success: NewTaskMessage,
  invalidates: () => [TasksTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) => (draft) =>
        api.createTask(draft).pipe(
          Effect.match({
            onSuccess: () => NewTaskMessage.SucceededCreateTask(),
            onFailure: (error) => NewTaskMessage.FailedCreateTask({ error: error.message }),
          }),
        ),
    ),
  );
}

const NewTask = Html.component({
  name: "NewTask",
  props: Schema.Struct({ agents: Schema.Array(AgentSummary) }),
  model: Schema.Struct({
    title: Schema.String,
    brief: Schema.String,
    ownerId: Schema.NullOr(Schema.Number),
    review: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: NewTaskMessage,
  events: NewTaskEvents,
}).make({
  init: () => ({ title: "", brief: "", ownerId: null, review: true, error: null }),
  update: {
    UpdatedTitle: ($, { value }) => $.evolve({ title: value }),
    UpdatedBrief: ($, { value }) => $.evolve({ brief: value }),
    ChangedOwner: ($, { ownerId }) => $.evolve({ ownerId }),
    ToggledReview: ($, { review }) => $.evolve({ review }),
    SubmittedForm: ($) => {
      const { title, brief, review } = $.model;
      const ownerId = $.model.ownerId ?? $.props.agents[0]?.id;
      return ownerId === undefined || title.trim() === "" || brief.trim() === ""
        ? $.model
        : $.evolve({ error: null }).run(CreateTask.make({ title, brief, ownerId, review }));
    },
    SucceededCreateTask: ($) => $.emit(NewTaskEvents.Added()),
    FailedCreateTask: ($, { error }) => $.evolve({ error }),
    ClickedCancel: ($) => $.emit(NewTaskEvents.Cancelled()),
  },
  view: (h, model) => {
    const { agents } = h.props;
    const ownerId = model.ownerId ?? agents[0]?.id;
    return h.form
      .class("flex flex-col gap-3 rounded-md border border-dashed p-3")
      .on("submit", NewTaskMessage.SubmittedForm())
      .children(
        h.div
          .class("flex items-center gap-2 text-sm font-medium")
          .children(Icon(h, ClipboardList, "size-4"), "New task"),
        h.label.class("flex flex-col gap-1.5 text-sm").children(
          "Title",
          h.input
            .attrs({ maxlength: "120", placeholder: "Draft whitening ads", required: "" })
            .class(inputClass)
            .value(model.title)
            .on("input", ({ value }) => NewTaskMessage.UpdatedTitle({ value })),
        ),
        h.label.class("flex flex-col gap-1.5 text-sm").children(
          "Brief",
          h.textarea
            .attrs({
              placeholder: "The goal, the context it needs, and what to hand back.",
              required: "",
            })
            .class(textareaClass, "min-h-24")
            .value(model.brief)
            .on("input", ({ value }) => NewTaskMessage.UpdatedBrief({ value })),
        ),
        h.div.class("flex flex-wrap items-center gap-2 text-sm").children(
          "For",
          h.select
            .class(selectClass)
            .attr("aria-label", "Owner")
            .on("change", ({ value }) => NewTaskMessage.ChangedOwner({ ownerId: Number(value) }))
            .children(
              agents.map((agent) => Option(h, String(agent.id), agent.name, agent.id === ownerId)),
            ),
          h.div.class("ml-auto flex gap-1").children(
            Button(h, model.review ? "secondary" : "ghost", "sm")
              .on("click", NewTaskMessage.ToggledReview({ review: true }))
              .children("I review it"),
            Button(h, model.review ? "ghost" : "secondary", "sm")
              .on("click", NewTaskMessage.ToggledReview({ review: false }))
              .children("No review"),
          ),
        ),
        ErrorText(h, model.error),
        h.div
          .class("flex justify-end gap-2")
          .children(
            Button(h, "ghost").on("click", NewTaskMessage.ClickedCancel()).children("Cancel"),
            h.button
              .attr("type", "submit")
              .class(buttonClass())
              .disabled(h.isRunning(CreateTask))
              .children("Hand it out"),
          ),
      );
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// The panel

const TasksPanelMessage = UiSchema.TaggedEnum({
  Ticked: {},
  ClickedNewTask: {},
  AddedTask: {},
  CancelledNewTask: {},
  ClickedShowFinished: {},
  RequestedCloseSheet: {},
  SettledSheet: {},
});

export const TasksPanelEvents = UiSchema.TaggedEnum({ RequestedClose: {}, Settled: {} });

/** Fetches the tasks again, so agents' progress shows up without reopening the panel. */
class RefreshTasks extends Command.Service<RefreshTasks>()("tasks/RefreshTasks", {
  invalidates: () => [TasksTag],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

/** How many finished tasks show before "Show all". */
const FINISHED_SHOWN = 10;

/**
 * The team's work: tasks with an owner, a status, and results kept as artifacts. Those waiting on the person come
 * first: tasks they handed out that are ready for review, and blocked tasks.
 */
export const TasksPanelNoDeps = Html.component({
  name: "TasksPanel",
  props: Schema.Struct({ agents: Schema.Array(AgentSummary), open: Schema.Boolean }),
  model: Schema.Struct({ adding: Schema.Boolean, allFinished: Schema.Boolean }),
  message: TasksPanelMessage,
  events: TasksPanelEvents,
  queries: { tasks: { query: ListTasks, args: () => ({}) } },
  restore: false,
}).make({
  init: () => ({ adding: false, allFinished: false }),
  update: {
    Ticked: ($) => $.run(RefreshTasks.make()),
    ClickedNewTask: ($) => $.evolve({ adding: true }),
    AddedTask: ($) => $.evolve({ adding: false }),
    CancelledNewTask: ($) => $.evolve({ adding: false }),
    ClickedShowFinished: ($) => $.evolve({ allFinished: true }),
    RequestedCloseSheet: ($) => $.emit(TasksPanelEvents.RequestedClose()),
    SettledSheet: ($) => $.emit(TasksPanelEvents.Settled()),
  },
  subscriptions: () => [
    Subscription.make("refresh", null, () =>
      Stream.tick("5 seconds").pipe(
        Stream.drop(1),
        Stream.map(() => TasksPanelMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { agents } = h.props;
    const result = h.queries.tasks;
    const tasks = AsyncResult.isSuccess(result) ? result.value : undefined;
    const needsYou = (task: TaskSummary) =>
      task.status === "blocked" || (task.status === "review" && task.createdBy === "person");
    const newest = (a: TaskSummary, b: TaskSummary) => b.updatedAt.localeCompare(a.updatedAt);
    const waiting = (tasks ?? []).filter(needsYou).sort(newest);
    const active = (tasks ?? [])
      .filter((task) => !finished(task.status) && !needsYou(task))
      .sort(newest);
    const done = (tasks ?? []).filter((task) => finished(task.status)).sort(newest);
    const shownDone = model.allFinished ? done : done.slice(0, FINISHED_SHOWN);
    const group = (title: string, description: string, items: ReadonlyArray<TaskSummary>) =>
      h.section.class("flex flex-col gap-2").children(
        h.div
          .class("flex flex-col gap-0.5")
          .children(
            h.h3.class("text-sm font-medium").children(`${title} · ${items.length}`),
            h.p.class("text-xs text-muted-foreground").children(description),
          ),
        items.map((task) => TaskItem(h, { key: task.id, props: { task, agents } })),
      );
    return Sheet(h, {
      title: ["Tasks"],
      description:
        "Work your team is doing. Agents hand tasks to each other and hear back when they are blocked, ready for review, or done.",
      open: h.props.open,
      onClose: TasksPanelMessage.RequestedCloseSheet(),
      onClosed: TasksPanelMessage.SettledSheet(),
      children: [
        h.div.class("flex flex-col gap-6").children(
          AsyncResult.isFailure(result) && ErrorText(h, "Tasks couldn't be loaded."),
          model.adding
            ? NewTask(h, {
                props: { agents },
                onEmit: {
                  Added: () => TasksPanelMessage.AddedTask(),
                  Cancelled: () => TasksPanelMessage.CancelledNewTask(),
                },
              })
            : Button(h, "outline")
                .class("self-start")
                .on("click", TasksPanelMessage.ClickedNewTask())
                .children(Icon(h, Plus), "New task"),
          tasks?.length === 0 &&
            DashedNote(
              h,
              "No tasks yet. Hand one out here, or ask your Chief of Staff to plan the work.",
            ),
          waiting.length > 0 &&
            group(
              "Needs you",
              "Tasks you handed out that are ready for review, and tasks that are blocked.",
              waiting,
            ),
          active.length > 0 && group("In progress", "Open and running work.", active),
          done.length > 0 &&
            h.div
              .class("flex flex-col gap-2")
              .children(
                group("Finished", "Done and cancelled, newest first.", shownDone),
                shownDone.length < done.length &&
                  Button(h, "ghost", "sm")
                    .class("self-start")
                    .on("click", TasksPanelMessage.ClickedShowFinished())
                    .children(`Show all ${done.length}`),
              ),
        ),
      ],
    });
  },
});

export const TasksPanel = TasksPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ChangeTask.layer,
      CreateTask.layer,
      RefreshTasks.layer,
      ListTasks.layer,
      GetTask.layer,
    ).pipe(Layer.provide(Api.layer)),
  ),
);
