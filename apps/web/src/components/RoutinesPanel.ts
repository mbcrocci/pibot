import { AgentSummary, Routine, type RoutineRun, RoutinesTag } from "#domain/Api";
import { ListRoutines } from "#queries/ListRoutines";
import { Api } from "#services/Api";
import { Command, Component, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { AlarmClock, Pause, Play, Plus, Trash2, Zap } from "lucide";
import { Disclosure } from "./Disclosure.ts";
import { Sheet } from "./Sheet.ts";
import { Chevron } from "./SystemPromptPanel.ts";
import {
  Button,
  buttonClass,
  DashedNote,
  ErrorText,
  Icon,
  inputClass,
  textareaClass,
} from "./ui.ts";

export const SCHEDULES = [
  { label: "Weekdays at 9:00", schedule: "0 9 * * 1-5" },
  { label: "Every day at 9:00", schedule: "0 9 * * *" },
  { label: "Mondays at 9:00", schedule: "0 9 * * 1" },
  { label: "Every hour", schedule: "0 * * * *" },
] as const;

const STATUS_LABELS: Record<RoutineRun["status"], string> = {
  firing: "Starting",
  queued: "Running",
  done: "Answered",
  unanswered: "Not answered",
  skipped: "Skipped",
};

const formatTime = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));

const describeSchedule = (schedule: string) =>
  SCHEDULES.find((item) => item.schedule === schedule)?.label ?? schedule;

// ---------------------------------------------------------------------------------------------------------------------
// One routine

const RoutineItemMessage = UiSchema.TaggedEnum({
  ToggledRoutine: { open: Schema.Boolean },
  ClickedRunNow: {},
  ClickedPause: {},
  ClickedResume: {},
  ClickedRemove: {},
  FailedChangeRoutine: { error: Schema.String },
});

const RoutineItemEvents = UiSchema.TaggedEnum({ Failed: { error: Schema.String } });

const ChangeKind = Schema.Literals(["run", "pause", "resume", "remove"]);

/** Runs a routine now, pauses or resumes it, or removes it. */
class ChangeRoutine extends Command.Service<ChangeRoutine>()("routines/ChangeRoutine", {
  args: { id: Schema.String, change: ChangeKind },
  success: Schema.Union([RoutineItemMessage, Component.Noop]),
  invalidates: () => [RoutinesTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id, change }) =>
          (change === "run"
            ? api.runRoutine(id)
            : change === "remove"
              ? api.removeRoutine(id)
              : api.updateRoutine(id, { enabled: change === "resume" })
          ).pipe(
            Effect.match({
              onSuccess: () => Component.noop,
              onFailure: (error) =>
                RoutineItemMessage.FailedChangeRoutine({ error: error.message }),
            }),
          ),
    ),
  );
}

const RoutineItem = Html.component({
  name: "RoutineItem",
  props: Schema.Struct({ routine: Routine, setBy: Schema.String }),
  model: Schema.Struct({ open: Schema.Boolean, confirm: Schema.Boolean }),
  message: RoutineItemMessage,
  events: RoutineItemEvents,
}).make({
  init: () => ({ open: false, confirm: false }),
  update: {
    ToggledRoutine: ($, { open }) => $.evolve({ open }),
    ClickedRunNow: ($) => $.run(ChangeRoutine.make({ id: $.props.routine.id, change: "run" })),
    ClickedPause: ($) => $.run(ChangeRoutine.make({ id: $.props.routine.id, change: "pause" })),
    ClickedResume: ($) => $.run(ChangeRoutine.make({ id: $.props.routine.id, change: "resume" })),
    ClickedRemove: ($) =>
      $.model.confirm
        ? $.run(ChangeRoutine.make({ id: $.props.routine.id, change: "remove" }))
        : $.evolve({ confirm: true }),
    FailedChangeRoutine: ($, { error }) => $.emit(RoutineItemEvents.Failed({ error })),
  },
  view: (h, model) => {
    const { routine, setBy } = h.props;
    const busy = h.isRunning(ChangeRoutine);
    const running = routine.runs.some((run) => run.status === "firing" || run.status === "queued");
    return Disclosure(h, {
      key: routine.id,
      open: model.open,
      onToggle: (open) => RoutineItemMessage.ToggledRoutine({ open }),
      class: "rounded-md border",
      triggerClass:
        "flex w-full cursor-pointer items-start gap-2 p-3 text-left [&[aria-expanded=true]_.chevron]:rotate-90",
      panelClass: "flex flex-col gap-3 border-t px-4 py-3",
      trigger: [
        h.span.class("mt-0.5").children(Chevron(h)),
        h.span
          .class("flex min-w-0 flex-col gap-0.5")
          .children(
            h.span.class("text-sm font-medium").children(routine.name),
            h.span
              .class("text-sm text-muted-foreground")
              .children(`${describeSchedule(routine.schedule)} · ${routine.timeZone}`),
          ),
        h.span
          .class("ml-auto shrink-0 text-right text-xs text-muted-foreground")
          .children(
            running
              ? "Running"
              : routine.enabled
                ? routine.nextRunAt
                  ? `Next ${formatTime(routine.nextRunAt, routine.timeZone)}`
                  : ""
                : "Paused",
          ),
      ],
      panel: () => [
        h.p.class("text-sm whitespace-pre-wrap").children(routine.prompt),
        h.p
          .class("text-xs text-muted-foreground")
          .children(h.span.class("font-mono").children(routine.schedule), ` · Set up by ${setBy}`),
        h.section.class("flex flex-col gap-1").children(
          h.h4.class("text-xs font-medium text-muted-foreground").children("Latest runs"),
          routine.runs.length === 0
            ? h.p.class("text-sm text-muted-foreground").children("Not run yet.")
            : h.ul.class("flex flex-col gap-1 text-sm").children(
                routine.runs
                  .slice()
                  .reverse()
                  .map((run) =>
                    h.li
                      .key(`${run.trigger}:${run.scheduledFor}`)
                      .class("flex gap-2")
                      .children(
                        h.span
                          .class("w-36 shrink-0 text-muted-foreground")
                          .children(formatTime(run.scheduledFor, routine.timeZone)),
                        h.span
                          .class(
                            run.status === "unanswered" ? "text-destructive" : "text-foreground",
                          )
                          .children(
                            STATUS_LABELS[run.status],
                            run.trigger === "manual" ? " · started by hand" : "",
                            run.missed ? ` · ${run.missed} earlier missed while offline` : "",
                            run.reason ? ` · ${run.reason}` : "",
                          ),
                      ),
                  ),
              ),
        ),
        h.div.class("flex flex-wrap justify-end gap-2").children(
          Button(h, "outline", "sm")
            .disabled(busy || running)
            .on("click", RoutineItemMessage.ClickedRunNow())
            .children(Icon(h, Zap), "Run now"),
          Button(h, "outline", "sm")
            .disabled(busy)
            .on(
              "click",
              routine.enabled
                ? RoutineItemMessage.ClickedPause()
                : RoutineItemMessage.ClickedResume(),
            )
            .children(
              Icon(h, routine.enabled ? Pause : Play),
              routine.enabled ? "Pause" : "Resume",
            ),
          Button(h, "destructive", "sm")
            .disabled(busy)
            .on("click", RoutineItemMessage.ClickedRemove())
            .children(Icon(h, Trash2), model.confirm ? `Remove ${routine.name}?` : "Remove"),
        ),
      ],
    });
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Adding a routine

const RoutineField = Schema.Literals(["name", "prompt", "schedule", "timeZone"]);

const AddRoutineMessage = UiSchema.TaggedEnum({
  UpdatedField: { field: RoutineField, value: Schema.String },
  ClickedSchedule: { schedule: Schema.String },
  SubmittedForm: {},
  SucceededCreateRoutine: {},
  FailedCreateRoutine: { error: Schema.String },
  ClickedCancel: {},
});

const AddRoutineEvents = UiSchema.TaggedEnum({ Added: {}, Cancelled: {} });

const AddRoutineModel = Schema.Struct({
  name: Schema.String,
  prompt: Schema.String,
  schedule: Schema.String,
  timeZone: Schema.String,
  error: Schema.NullOr(Schema.String),
});

class CreateRoutine extends Command.Service<CreateRoutine>()("routines/CreateRoutine", {
  args: {
    agentId: Schema.Number,
    draft: Schema.Struct({
      name: Schema.String,
      prompt: Schema.String,
      schedule: Schema.String,
      timeZone: Schema.String,
    }),
  },
  success: AddRoutineMessage,
  invalidates: () => [RoutinesTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ agentId, draft }) =>
          api.createRoutine(agentId, draft).pipe(
            Effect.match({
              onSuccess: () => AddRoutineMessage.SucceededCreateRoutine(),
              onFailure: (error) => AddRoutineMessage.FailedCreateRoutine({ error: error.message }),
            }),
          ),
    ),
  );
}

const AddRoutine = Html.component({
  name: "AddRoutine",
  props: Schema.Struct({ agent: AgentSummary, initialTimeZone: Schema.String }),
  model: AddRoutineModel,
  message: AddRoutineMessage,
  events: AddRoutineEvents,
}).make({
  init: ($) => ({
    name: "",
    prompt: "",
    schedule: SCHEDULES[0].schedule,
    timeZone: $.props.initialTimeZone,
    error: null,
  }),
  update: {
    UpdatedField: ($, { field, value }) =>
      field === "name"
        ? $.evolve({ name: value })
        : field === "prompt"
          ? $.evolve({ prompt: value })
          : field === "schedule"
            ? $.evolve({ schedule: value })
            : $.evolve({ timeZone: value }),
    ClickedSchedule: ($, { schedule }) => $.evolve({ schedule }),
    SubmittedForm: ($) => {
      const { name, prompt, schedule, timeZone } = $.model;
      return [name, prompt, schedule, timeZone].some((value) => value.trim() === "")
        ? $.model
        : $.evolve({ error: null }).run(
            CreateRoutine.make({
              agentId: $.props.agent.id,
              draft: { name, prompt, schedule, timeZone },
            }),
          );
    },
    SucceededCreateRoutine: ($) => $.emit(AddRoutineEvents.Added()),
    FailedCreateRoutine: ($, { error }) => $.evolve({ error }),
    ClickedCancel: ($) => $.emit(AddRoutineEvents.Cancelled()),
  },
  view: (h, model) => {
    const update =
      (field: typeof RoutineField.Type) =>
      ({ value }: { readonly value: string }) =>
        AddRoutineMessage.UpdatedField({ field, value });
    return h.form
      .class("flex flex-col gap-3 rounded-md border border-dashed p-3")
      .on("submit", AddRoutineMessage.SubmittedForm())
      .children(
        h.div
          .class("flex items-center gap-2 text-sm font-medium")
          .children(Icon(h, AlarmClock, "size-4"), `New routine for ${h.props.agent.name}`),
        h.label
          .class("flex flex-col gap-1.5 text-sm")
          .children(
            "Name",
            h.input
              .attrs({ maxlength: "60", placeholder: "Morning briefing", required: "" })
              .class(inputClass)
              .value(model.name)
              .on("input", update("name")),
          ),
        h.label.class("flex flex-col gap-1.5 text-sm").children(
          "Prompt",
          h.textarea
            .attrs({
              placeholder: "What it should do each time, with everything it needs to know.",
              required: "",
            })
            .class(textareaClass, "min-h-24")
            .value(model.prompt)
            .on("input", update("prompt")),
        ),
        h.div.class("flex flex-col gap-1.5 text-sm").children(
          "Schedule",
          h.div.class("flex flex-wrap gap-1").children(
            SCHEDULES.map((item) =>
              Button(h, model.schedule === item.schedule ? "secondary" : "ghost", "sm")
                .key(item.schedule)
                .on("click", AddRoutineMessage.ClickedSchedule({ schedule: item.schedule }))
                .children(item.label),
            ),
          ),
          h.div
            .class("flex gap-1")
            .children(
              h.input
                .attrs({ "aria-label": "Cron schedule", required: "" })
                .class(inputClass, "font-mono")
                .value(model.schedule)
                .on("input", update("schedule")),
              h.input
                .attrs({ "aria-label": "Time zone", required: "" })
                .class(inputClass, "w-56")
                .value(model.timeZone)
                .on("input", update("timeZone")),
            ),
          h.span
            .class("text-xs text-muted-foreground")
            .children(
              "Cron fields: minute, hour, day of month, month, day of week. At least 5 minutes apart.",
            ),
        ),
        ErrorText(h, model.error),
        h.div
          .class("flex justify-end gap-2")
          .children(
            Button(h, "ghost").on("click", AddRoutineMessage.ClickedCancel()).children("Cancel"),
            h.button
              .attr("type", "submit")
              .class(buttonClass())
              .disabled(h.isRunning(CreateRoutine))
              .children("Add"),
          ),
      );
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// The panel

const RoutinesPanelMessage = UiSchema.TaggedEnum({
  Ticked: {},
  ClickedNewRoutine: {},
  AddedRoutine: {},
  CancelledAddRoutine: {},
  FailedRoutineItem: { error: Schema.String },
  RequestedCloseSheet: {},
  SettledSheet: {},
});

export const RoutinesPanelEvents = UiSchema.TaggedEnum({ RequestedClose: {}, Settled: {} });

/** Fetches the routines again, so run results show up without reopening the panel. */
class RefreshRoutines extends Command.Service<RefreshRoutines>()("routines/RefreshRoutines", {
  invalidates: () => [RoutinesTag],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

/**
 * An agent's routines: prompts it receives on a schedule, read in a time zone, with the results of their latest runs.
 * Agents can set routines up too; the panel shows who did.
 */
export const RoutinesPanelNoDeps = Html.component({
  name: "RoutinesPanel",
  props: Schema.Struct({
    agent: AgentSummary,
    agents: Schema.Array(AgentSummary),
    open: Schema.Boolean,
  }),
  model: Schema.Struct({ adding: Schema.Boolean, error: Schema.NullOr(Schema.String) }),
  message: RoutinesPanelMessage,
  events: RoutinesPanelEvents,
  queries: { routines: { query: ListRoutines, args: () => ({}) } },
  restore: false,
}).make({
  init: () => ({ adding: false, error: null }),
  update: {
    Ticked: ($) => $.run(RefreshRoutines.make()),
    ClickedNewRoutine: ($) => $.evolve({ adding: true }),
    AddedRoutine: ($) => $.evolve({ adding: false }),
    CancelledAddRoutine: ($) => $.evolve({ adding: false }),
    FailedRoutineItem: ($, { error }) => $.evolve({ error }),
    RequestedCloseSheet: ($) => $.emit(RoutinesPanelEvents.RequestedClose()),
    SettledSheet: ($) => $.emit(RoutinesPanelEvents.Settled()),
  },
  // The open panel refreshes at once, since the workspace's copy can predate a routine an agent just set up, and then
  // every few seconds, so run results show up without reopening it.
  subscriptions: () => [
    Subscription.make("refresh", null, () =>
      Stream.tick("5 seconds").pipe(Stream.map(() => RoutinesPanelMessage.Ticked())),
    ),
  ],
  view: (h, model) => {
    const { agent, agents } = h.props;
    const result = h.queries.routines;
    const own = AsyncResult.isSuccess(result)
      ? result.value.filter((routine) => routine.agentId === agent.id)
      : undefined;
    const nameOf = (by: "person" | number) =>
      by === "person" ? "you" : (agents.find((item) => item.id === by)?.name ?? "a removed agent");
    return Sheet(h, {
      title: ["Routines"],
      description: `Prompts ${agent.name} receives on a schedule. Answers appear in its conversation. A routine set up by an agent cannot take actions with outside effects without your confirmation.`,
      open: h.props.open,
      onClose: RoutinesPanelMessage.RequestedCloseSheet(),
      onClosed: RoutinesPanelMessage.SettledSheet(),
      children: [
        h.div.class("flex flex-col gap-3").children(
          ErrorText(
            h,
            model.error ?? (AsyncResult.isFailure(result) ? "Routines couldn't be loaded." : null),
          ),
          own?.length === 0 &&
            !model.adding &&
            DashedNote(h, "No routines yet. Add one here, or ask an agent to set one up."),
          (own ?? []).map((routine) =>
            RoutineItem(h, {
              key: routine.id,
              props: { routine, setBy: nameOf(routine.createdBy) },
              onEmit: { Failed: ({ error }) => RoutinesPanelMessage.FailedRoutineItem({ error }) },
            }),
          ),
          model.adding
            ? AddRoutine(h, {
                props: { agent, initialTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
                onEmit: {
                  Added: () => RoutinesPanelMessage.AddedRoutine(),
                  Cancelled: () => RoutinesPanelMessage.CancelledAddRoutine(),
                },
              })
            : Button(h, "outline")
                .class("self-start")
                .on("click", RoutinesPanelMessage.ClickedNewRoutine())
                .children(Icon(h, Plus), "New routine"),
        ),
      ],
    });
  },
});

export const RoutinesPanel = RoutinesPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ChangeRoutine.layer,
      CreateRoutine.layer,
      RefreshRoutines.layer,
      ListRoutines.layer,
    ).pipe(Layer.provide(Api.layer)),
  ),
);
