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
import { Command, Component, Router, Subscription, UiSchema, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  ArrowLeft,
  Ban,
  Check,
  ClipboardList,
  FileText,
  MessageSquare,
  Plus,
  RotateCcw,
  Search,
  Undo2,
} from "lucide";
import { AppRoute, tasksRoute } from "../routes.ts";
import { Markdown } from "./Markdown.ts";
import {
  Button,
  buttonClass,
  DashedNote,
  Empty,
  ErrorText,
  Icon,
  inputClass,
  listRowClass,
  SectionLabel,
  selectClass,
  textareaClass,
  TopBar,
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

/** A task ID that opens the task. */
const TaskLink = <M>(h: Html.H<M>, id: string) =>
  h.a
    .key(id)
    .attr("href", AppRoute.print(tasksRoute(id)))
    .class("font-mono text-xs text-foreground underline-offset-4 hover:underline")
    .children(id);

/** One labelled line of the detail rail. */
const Fact = <M, C extends View.Children<M>>(h: Html.H<M>, label: string, children: C) =>
  h.div
    .class("flex flex-col gap-1")
    .children(
      h.dt.class("text-xs text-muted-foreground").children(label),
      h.dd.class("flex flex-wrap items-center gap-x-2 gap-y-1 text-sm").children(children),
    );

// ---------------------------------------------------------------------------------------------------------------------
// One task

const PromoteField = Schema.Literals(["path", "title", "summary"]);

const TaskDetailMessage = UiSchema.TaggedEnum({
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
  success: TaskDetailMessage,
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
              onSuccess: () => TaskDetailMessage.SucceededChangeTask(),
              onFailure: (error) => TaskDetailMessage.FailedChangeTask({ error: error.message }),
            }),
          ),
    ),
  );
}

/** A task in full: its brief and artifacts, the conversation about it, and its details and history beside them. */
const TaskDetail = Html.component({
  name: "TaskDetail",
  props: Schema.Struct({ task: TaskSummary, agents: Schema.Array(AgentSummary) }),
  model: Schema.Struct({
    artifact: Schema.NullOr(Schema.String),
    text: Schema.String,
    promoting: Schema.Boolean,
    path: Schema.String,
    title: Schema.String,
    summary: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: TaskDetailMessage,
  queries: { full: { query: GetTask, args: ({ props }) => ({ id: props.task.id }) } },
}).make({
  init: () => ({
    artifact: null,
    text: "",
    promoting: false,
    path: "",
    title: "",
    summary: "",
    error: null,
  }),
  update: {
    ClickedArtifact: ($, { name }) => $.evolve({ artifact: name, promoting: false }),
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
      const { path, title, summary } = $.model;
      const full = $.queries.full;
      const artifact =
        $.model.artifact ?? (AsyncResult.isSuccess(full) ? full.value.artifacts[0]?.name : null);
      return artifact == null || [path, title, summary].some((value) => value.trim() === "")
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
    const detail = AsyncResult.isSuccess(full) ? full.value : undefined;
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
        .on("click", TaskDetailMessage.ClickedStatus({ status }))
        .children(Icon(h, icon), label);
    const promoteInput = (field: typeof PromoteField.Type, placeholder: string, value: string) =>
      h.input
        .attrs({ placeholder, required: "", "aria-label": field })
        .class(inputClass, field === "path" && "font-mono")
        .value(value)
        .on("input", ({ value }) => TaskDetailMessage.UpdatedPromoteField({ field, value }));
    const artifacts = detail?.artifacts ?? [];
    const selected =
      artifacts.find((item) => item.name === model.artifact) ??
      (model.artifact === null ? artifacts[0] : undefined);

    const main =
      detail === undefined
        ? [
            AsyncResult.isFailure(full)
              ? ErrorText(h, "This task couldn't be loaded.")
              : h.p.class("text-sm text-muted-foreground").children("Loading…"),
          ]
        : [
            h.section
              .class("flex flex-col gap-2")
              .children(
                SectionLabel(h, "Brief"),
                Markdown(h, detail.brief, { id: `task:${task.id}` }),
              ),

            artifacts.length > 0 &&
              selected !== undefined &&
              h.section.class("flex flex-col gap-3").children(
                SectionLabel(h, `Artifacts · ${artifacts.length}`),
                artifacts.length > 1 &&
                  h.div.class("flex flex-wrap gap-1").children(
                    artifacts.map((item) =>
                      Button(h, item.name === selected.name ? "secondary" : "ghost", "sm")
                        .key(item.name)
                        .attr("aria-pressed", item.name === selected.name ? "true" : "false")
                        .on("click", TaskDetailMessage.ClickedArtifact({ name: item.name }))
                        .children(Icon(h, FileText), item.title),
                    ),
                  ),
                h.div.class("flex flex-col overflow-hidden rounded-xl border bg-card").children(
                  h.div
                    .class(
                      "flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted/30 px-4 py-2.5",
                    )
                    .children(
                      h.span
                        .class("flex items-center gap-1.5 text-sm font-medium")
                        .children(
                          Icon(h, FileText, "size-4 text-muted-foreground"),
                          selected.title,
                        ),
                      h.span
                        .class("text-xs text-muted-foreground")
                        .children(
                          `Revision ${selected.revision} by ${nameOf(agents, selected.by)} · ${formatTime(selected.at)}`,
                          selected.promotedTo ? ` · kept in memory as ${selected.promotedTo}` : "",
                        ),
                      task.status === "done" &&
                        !model.promoting &&
                        Button(h, "outline", "xs")
                          .class("ml-auto")
                          .on("click", TaskDetailMessage.ClickedPromote({ title: selected.title }))
                          .children(Icon(h, Plus), "Keep in memory"),
                    ),
                  model.promoting &&
                    h.form
                      .class("flex flex-col gap-2 border-b bg-muted/20 px-4 py-3")
                      .on("submit", TaskDetailMessage.SubmittedPromote())
                      .children(
                        h.p
                          .class("text-xs text-muted-foreground")
                          .children(
                            "Save this artifact as a memory page agents can read and build on.",
                          ),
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
                              .on("click", TaskDetailMessage.ClickedCancelPromote())
                              .children("Cancel"),
                            h.button
                              .attr("type", "submit")
                              .class(buttonClass("default", "sm"))
                              .disabled(busy)
                              .children("Keep in memory"),
                          ),
                      ),
                  h.div
                    .class("px-4 py-3")
                    .children(
                      Markdown(h, selected.content, { id: `artifact:${task.id}:${selected.name}` }),
                    ),
                ),
              ),

            h.section.class("flex flex-col gap-3").children(
              SectionLabel(h, `Conversation · ${detail.comments.length}`),
              detail.comments.length === 0
                ? h.p.class("text-sm text-muted-foreground").children("No comments yet.")
                : h.ul.class("flex flex-col gap-3").children(
                    detail.comments.map((comment, index) =>
                      h.li
                        .key(String(index))
                        .class("flex flex-col gap-1 rounded-lg border bg-card/50 px-3 py-2 text-sm")
                        .children(
                          h.span
                            .class("text-xs text-muted-foreground")
                            .children(
                              h.span
                                .class("font-medium text-foreground")
                                .children(nameOf(agents, comment.by)),
                              ` · ${formatTime(comment.at)}`,
                            ),
                          h.span.class("whitespace-pre-wrap").children(comment.text),
                        ),
                    ),
                  ),
              h.div.class("flex flex-col gap-2 rounded-xl border bg-card/40 p-2").children(
                h.textarea
                  .attrs({
                    placeholder: "Write a comment, or a note to go with the buttons below",
                    "aria-label": "Comment or note",
                  })
                  .class(
                    textareaClass,
                    "min-h-16 border-0 bg-transparent shadow-none dark:bg-transparent",
                  )
                  .value(model.text)
                  .on("input", ({ value }) => TaskDetailMessage.UpdatedText({ value })),
                ErrorText(h, model.error, "px-1"),
                h.div.class("flex flex-wrap items-center justify-end gap-2").children(
                  Button(h, "outline", "sm")
                    .class("mr-auto")
                    .disabled(busy || model.text.trim() === "")
                    .on("click", TaskDetailMessage.ClickedComment())
                    .children(Icon(h, MessageSquare), "Comment"),
                  task.status === "review" && statusButton("in_progress", "Send back", Undo2),
                  task.status === "review" && statusButton("done", "Accept", Check, "default"),
                  task.status === "blocked" && statusButton("in_progress", "Unblock", RotateCcw),
                  finished(task.status)
                    ? statusButton("in_progress", "Reopen", RotateCcw)
                    : statusButton("cancelled", "Cancel task", Ban, "destructive"),
                ),
              ),
            ),
          ];

    const rail = h.aside
      .class("flex flex-col gap-6 @5xl:sticky @5xl:top-6 @5xl:self-start")
      .children(
        h.dl.class("flex flex-col gap-4 rounded-xl border bg-card/40 p-4").children(
          Fact(h, "Owner", [
            finished(task.status)
              ? nameOf(agents, task.owner)
              : h.select
                  .class(selectClass, "w-full")
                  .attr("aria-label", "Owner")
                  .disabled(busy)
                  .on("change", ({ value }) =>
                    TaskDetailMessage.ChangedOwner({ ownerId: Number(value) }),
                  )
                  .children(
                    agents.map((agent) =>
                      Option(h, String(agent.id), agent.name, agent.id === task.owner),
                    ),
                  ),
          ]),
          Fact(h, "Handed out by", [nameOf(agents, task.createdBy)]),
          Fact(h, "Review", [task.review ? "Its creator reviews it" : "No review"]),
          task.parent !== undefined && Fact(h, "Part of", [TaskLink(h, task.parent)]),
          task.dependsOn.length > 0 &&
            Fact(
              h,
              "Depends on",
              task.dependsOn.map((id) => TaskLink(h, id)),
            ),
          task.pages.length > 0 &&
            Fact(
              h,
              "Pages",
              task.pages.map((path) => h.span.key(path).class("font-mono text-xs").children(path)),
            ),
          Fact(h, "Created", [formatTime(task.createdAt)]),
        ),
        detail !== undefined &&
          h.section.class("flex flex-col gap-3").children(
            SectionLabel(h, "History"),
            h.ol.class("flex flex-col gap-3 border-l pl-4 text-xs").children(
              detail.events
                .slice()
                .reverse()
                .map((event, index) =>
                  h.li
                    .key(String(index))
                    .class(
                      "relative flex flex-col gap-0.5 before:absolute before:top-1 before:-left-[1.3rem] before:size-2 before:rounded-full before:border before:bg-background",
                    )
                    .children(
                      h.span
                        .class("text-foreground")
                        .children(
                          `${nameOf(agents, event.by)}` +
                            [
                              event.status && ` → ${STATUS_LABELS[event.status].toLowerCase()}`,
                              event.owner !== undefined && ` → ${nameOf(agents, event.owner)}`,
                            ]
                              .filter(Boolean)
                              .join(""),
                        ),
                      event.note !== undefined &&
                        h.span.class("text-muted-foreground").children(event.note),
                      h.span.class("text-muted-foreground/70").children(formatTime(event.at)),
                    ),
                ),
            ),
          ),
      );

    return h.article
      .class("mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-6")
      .children(
        h.header
          .class("flex flex-col gap-2")
          .children(
            h.a
              .attr("href", AppRoute.print(tasksRoute()))
              .class(buttonClass("ghost", "sm"), "-ml-2 self-start @3xl:hidden")
              .children(Icon(h, ArrowLeft), "All tasks"),
            h.div
              .class("flex flex-wrap items-center gap-2")
              .children(
                h.span.class("font-mono text-xs text-muted-foreground").children(task.id),
                StatusBadge(h, task),
                task.quiet === true &&
                  h.span.class("text-xs text-muted-foreground").children("quiet"),
              ),
            h.h1.class("text-xl font-semibold tracking-tight text-balance").children(task.title),
            h.p
              .class("text-sm text-muted-foreground")
              .children(
                `${nameOf(agents, task.owner)} · updated ${formatTime(task.updatedAt)} by ${nameOf(agents, task.updatedBy)}`,
                !task.delivered && !finished(task.status)
                  ? ` · waits on ${task.dependsOn.join(", ")}`
                  : "",
              ),
            task.note !== undefined &&
              h.p
                .class("rounded-lg border-l-2 border-signal/60 bg-muted/40 px-3 py-2 text-sm")
                .children(task.note),
          ),
        h.div
          .class("grid gap-8 @5xl:grid-cols-[minmax(0,1fr)_16rem]")
          .children(h.div.class("flex min-w-0 flex-col gap-8").children(main), rail),
      );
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
  SucceededCreateTask: { id: Schema.String },
  FailedCreateTask: { error: Schema.String },
  ClickedCancel: {},
});

const NewTaskEvents = UiSchema.TaggedEnum({ Added: { id: Schema.String }, Cancelled: {} });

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
            onSuccess: (task) => NewTaskMessage.SucceededCreateTask({ id: task.id }),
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
    SucceededCreateTask: ($, { id }) => $.emit(NewTaskEvents.Added({ id })),
    FailedCreateTask: ($, { error }) => $.evolve({ error }),
    ClickedCancel: ($) => $.emit(NewTaskEvents.Cancelled()),
  },
  view: (h, model) => {
    const { agents } = h.props;
    const ownerId = model.ownerId ?? agents[0]?.id;
    return h.form
      .class("mx-auto flex w-full max-w-2xl flex-col gap-5 px-6 py-6")
      .on("submit", NewTaskMessage.SubmittedForm())
      .children(
        h.a
          .attr("href", AppRoute.print(tasksRoute()))
          .class(buttonClass("ghost", "sm"), "-ml-2 self-start @3xl:hidden")
          .on("click", NewTaskMessage.ClickedCancel())
          .children(Icon(h, ArrowLeft), "All tasks"),
        h.div
          .class("flex flex-col gap-1")
          .children(
            h.h1.class("text-xl font-semibold tracking-tight").children("New task"),
            h.p
              .class("text-sm text-muted-foreground")
              .children(
                "Hand work to an agent. It hears back from you when it's blocked or ready for review.",
              ),
          ),
        h.label.class("flex flex-col gap-1.5 text-sm font-medium").children(
          "Title",
          h.input
            .attrs({ maxlength: "120", placeholder: "Draft whitening ads", required: "" })
            .class(inputClass, "font-normal")
            .value(model.title)
            .on("input", ({ value }) => NewTaskMessage.UpdatedTitle({ value })),
        ),
        h.label.class("flex flex-col gap-1.5 text-sm font-medium").children(
          "Brief",
          h.textarea
            .attrs({
              placeholder: "The goal, the context it needs, and what to hand back.",
              required: "",
            })
            .class(textareaClass, "min-h-48 font-normal")
            .value(model.brief)
            .on("input", ({ value }) => NewTaskMessage.UpdatedBrief({ value })),
        ),
        h.div.class("grid gap-4 sm:grid-cols-2").children(
          h.label.class("flex flex-col gap-1.5 text-sm font-medium").children(
            "For",
            h.select
              .class(selectClass, "w-full font-normal")
              .attr("aria-label", "Owner")
              .on("change", ({ value }) => NewTaskMessage.ChangedOwner({ ownerId: Number(value) }))
              .children(
                agents.map((agent) =>
                  Option(h, String(agent.id), agent.name, agent.id === ownerId),
                ),
              ),
          ),
          h.div.class("flex flex-col gap-1.5 text-sm font-medium").children(
            "When it's done",
            h.div.class("flex gap-1").children(
              Button(h, model.review ? "secondary" : "ghost", "sm")
                .attr("aria-pressed", model.review ? "true" : "false")
                .on("click", NewTaskMessage.ToggledReview({ review: true }))
                .children("I review it"),
              Button(h, model.review ? "ghost" : "secondary", "sm")
                .attr("aria-pressed", model.review ? "false" : "true")
                .on("click", NewTaskMessage.ToggledReview({ review: false }))
                .children("No review"),
            ),
          ),
        ),
        ErrorText(h, model.error),
        h.div
          .class("flex justify-end gap-2 border-t pt-4")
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
// The page

const TasksPageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  ClickedSidebarToggle: {},
  ClickedNewTask: {},
  ClickedTask: {},
  AddedNewTask: { id: Schema.String },
  CancelledNewTask: {},
  ClickedShowFinished: {},
  UpdatedFilter: { value: Schema.String },
});

export const TasksPageEvents = UiSchema.TaggedEnum({ RequestedToggleSidebar: {} });

/** Fetches the tasks again, so agents' progress shows up while the page is open. */
class RefreshTasks extends Command.Service<RefreshTasks>()("tasks/RefreshTasks", {
  invalidates: () => [TasksTag],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

/** How many finished tasks show before "Show all". */
const FINISHED_SHOWN = 10;

const needsYou = (task: TaskSummary) =>
  task.status === "blocked" || (task.status === "review" && task.createdBy === "person");

const newest = (a: TaskSummary, b: TaskSummary) => b.updatedAt.localeCompare(a.updatedAt);

/**
 * The team's work: the tasks in a list, those waiting on the person first, and the one the route picks beside them.
 * A narrow page shows one at a time.
 */
export const TasksPageNoDeps = Html.component({
  name: "TasksPage",
  props: Schema.Struct({ agents: Schema.Array(AgentSummary), task: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({
    adding: Schema.Boolean,
    allFinished: Schema.Boolean,
    filter: Schema.String,
  }),
  message: TasksPageMessage,
  events: TasksPageEvents,
  queries: { tasks: { query: ListTasks, args: () => ({}) } },
}).make({
  init: () => ({ adding: false, allFinished: false, filter: "" }),
  update: {
    Ticked: ($) => $.run(RefreshTasks.make()),
    ClickedSidebarToggle: ($) => $.emit(TasksPageEvents.RequestedToggleSidebar()),
    ClickedNewTask: ($) => $.evolve({ adding: true }),
    ClickedTask: ($) => $.evolve({ adding: false }),
    AddedNewTask: ($, { id }) =>
      $.evolve({ adding: false }).run(Router.push(AppRoute, tasksRoute(id)).pipe(Command.asNoop)),
    CancelledNewTask: ($) => $.evolve({ adding: false }),
    ClickedShowFinished: ($) => $.evolve({ allFinished: true }),
    UpdatedFilter: ($, { value }) => $.evolve({ filter: value }),
  },
  subscriptions: () => [
    Subscription.make("refresh", null, () =>
      Stream.tick("5 seconds").pipe(
        Stream.drop(1),
        Stream.map(() => TasksPageMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { agents } = h.props;
    const result = h.queries.tasks;
    const tasks = AsyncResult.isSuccess(result) ? result.value : undefined;
    const query = model.filter.trim().toLowerCase();
    const matching = (tasks ?? []).filter(
      (task) =>
        query === "" ||
        task.title.toLowerCase().includes(query) ||
        task.id.toLowerCase().includes(query),
    );
    const waiting = matching.filter(needsYou).sort(newest);
    const active = matching
      .filter((task) => !finished(task.status) && !needsYou(task))
      .sort(newest);
    const done = matching.filter((task) => finished(task.status)).sort(newest);
    const shownDone = model.allFinished || query !== "" ? done : done.slice(0, FINISHED_SHOWN);
    const openCount = (tasks ?? []).filter((task) => !finished(task.status)).length;
    const current = tasks?.find((task) => task.id === h.props.task);
    // A narrow page shows the detail instead of the list while there is one.
    const showingDetail = model.adding || h.props.task !== null;

    const row = (task: TaskSummary) =>
      h.li.key(task.id).children(
        h.a
          .attrs({
            href: AppRoute.print(tasksRoute(task.id)),
            "aria-current": !model.adding && task.id === h.props.task ? "page" : undefined,
          })
          .class(listRowClass)
          .on("click", TasksPageMessage.ClickedTask())
          .children(
            h.span
              .class("flex items-start gap-2")
              .children(
                h.span.class("min-w-0 flex-1 text-sm font-medium text-pretty").children(task.title),
                StatusBadge(h, task),
              ),
            h.span
              .class("flex items-center gap-1.5 text-xs text-muted-foreground")
              .children(
                h.span.class("font-mono").children(task.id),
                "·",
                h.span.class("truncate").children(nameOf(agents, task.owner)),
                task.comments > 0 &&
                  h.span
                    .class("ml-auto flex shrink-0 items-center gap-1 tabular-nums")
                    .children(Icon(h, MessageSquare, "size-3"), String(task.comments)),
              ),
          ),
      );
    const group = (title: string, items: ReadonlyArray<TaskSummary>) =>
      h.section
        .key(title)
        .class("flex flex-col gap-1")
        .children(
          h.div
            .class("flex items-center gap-2 px-3 pt-2")
            .children(
              SectionLabel(h, title),
              h.span
                .class("font-mono text-[0.6875rem] text-muted-foreground/70 tabular-nums")
                .children(String(items.length)),
            ),
          h.ul.class("flex flex-col gap-0.5").children(items.map(row)),
        );

    const list = h.div.class("flex flex-col gap-3 p-2").children(
      h.label.class("relative mx-1 mt-1 flex items-center").children(
        Icon(h, Search, "pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"),
        h.input
          .attrs({ type: "search", placeholder: "Filter tasks", "aria-label": "Filter tasks" })
          .class(inputClass, "pl-8")
          .value(model.filter)
          .on("input", ({ value }) => TasksPageMessage.UpdatedFilter({ value })),
      ),
      AsyncResult.isFailure(result) && ErrorText(h, "Tasks couldn't be loaded.", "px-3"),
      tasks === undefined &&
        !AsyncResult.isFailure(result) &&
        h.p.class("px-3 text-sm text-muted-foreground").children("Loading…"),
      tasks !== undefined &&
        tasks.length > 0 &&
        matching.length === 0 &&
        h.p.class("px-3 text-sm text-muted-foreground").children("No tasks match."),
      tasks?.length === 0 &&
        h.div
          .class("px-1")
          .children(
            DashedNote(
              h,
              "No tasks yet. Hand one out, or ask your Chief of Staff to plan the work.",
            ),
          ),
      waiting.length > 0 && group("Needs you", waiting),
      active.length > 0 && group("In progress", active),
      done.length > 0 && group("Finished", shownDone),
      shownDone.length < done.length &&
        Button(h, "ghost", "sm")
          .class("mx-1 self-start")
          .on("click", TasksPageMessage.ClickedShowFinished())
          .children(`Show all ${done.length} finished`),
    );

    const detail = model.adding
      ? NewTask(h, {
          props: { agents },
          onEmit: {
            Added: ({ id }) => TasksPageMessage.AddedNewTask({ id }),
            Cancelled: () => TasksPageMessage.CancelledNewTask(),
          },
        })
      : current !== undefined
        ? TaskDetail(h, { key: current.id, props: { task: current, agents } })
        : h.props.task !== null && tasks !== undefined
          ? Empty(h, {
              icon: [Icon(h, ClipboardList)],
              title: "No such task",
              description: `There is no task ${h.props.task}. It may have been removed.`,
            })
          : h.props.task !== null
            ? h.p.class("p-6 text-sm text-muted-foreground").children("Loading…")
            : Empty(h, {
                icon: [Icon(h, ClipboardList)],
                title: waiting.length > 0 ? `${waiting.length} waiting on you` : "Pick a task",
                description:
                  waiting.length > 0
                    ? "Tasks ready for your review and blocked tasks are at the top of the list."
                    : "Agents hand tasks to each other and hear back when they're blocked, ready for review, or done.",
              });

    return h.div.class("@container flex min-h-0 flex-1 flex-col").children(
      TopBar(h, TasksPageMessage.ClickedSidebarToggle()).children(
        h.span
          .class("flex shrink-0 text-muted-foreground")
          .children(Icon(h, ClipboardList, "size-4")),
        h.h1.class("text-sm font-medium").children("Tasks"),
        tasks !== undefined &&
          h.span
            .class("font-mono text-[0.6875rem] text-muted-foreground tabular-nums")
            .children(`${openCount} open`),
        Button(h, model.adding ? "secondary" : "outline", "sm")
          .class("ml-auto")
          .disabled(model.adding)
          .on("click", TasksPageMessage.ClickedNewTask())
          .children(Icon(h, Plus), "New task"),
      ),
      h.div.class("flex min-h-0 flex-1").children(
        h.nav
          .attr("aria-label", "Tasks")
          .class(
            "min-h-0 w-full overflow-y-auto @3xl:block @3xl:w-80 @3xl:shrink-0 @3xl:border-r",
            showingDetail ? "hidden" : "block",
          )
          .children(list),
        h.section
          .class(
            "min-h-0 min-w-0 flex-1 flex-col overflow-y-auto @3xl:flex",
            showingDetail ? "flex" : "hidden",
          )
          .children(detail),
      ),
    );
  },
});

export const TasksPage = TasksPageNoDeps.pipe(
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
