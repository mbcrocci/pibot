import { AgentIcon } from "#domain/Api";
import { ArtifactRef, knownArtifacts, resolveArtifact } from "#domain/ArtifactRef";
import {
  type AssistantTurn,
  hasRunningStep,
  type Step,
  type ThinkingStep,
  type ToolStep,
  Transcript,
  type Turn,
} from "#domain/Transcript";
import { Mount, UiSchema, UiStruct } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { ArrowDown, ArrowUp, Brain, ChevronRight, CircleAlert, Square, Wrench } from "lucide";
import { AGENT_ICON_NODES } from "./agentIcons.ts";
import { CopyButton } from "./CopyButton.ts";
import { Disclosure } from "./Disclosure.ts";
import { Markdown } from "./Markdown.ts";
import { FollowEnd } from "./mounts.ts";
import { Button, buttonClass, Empty, Icon, Spinner, textareaClass } from "./ui.ts";

export const ChatMessage = UiSchema.TaggedEnum({
  UpdatedDraft: { value: Schema.String },
  PressedDraftKey: { key: Schema.String, shift: Schema.Boolean, composing: Schema.Boolean },
  SubmittedDraft: {},
  ClickedSuggestion: { text: Schema.String },
  ClickedStop: {},
  ToggledStep: { id: Schema.String, open: Schema.Boolean },
  ChangedAtEnd: { atEnd: Schema.Boolean },
  ClickedArtifact: { artifact: ArtifactRef },
});

export const ChatEvents = UiSchema.TaggedEnum({
  RequestedSend: { text: Schema.String },
  RequestedStop: {},
  RequestedOpenArtifact: { artifact: ArtifactRef },
});

const ChatDef = Html.component({
  name: "Chat",
  props: Schema.Struct({
    transcript: Transcript,
    /** A message sent but not yet in the transcript. */
    pending: Schema.NullOr(Schema.String),
    /** The conversation hasn't arrived yet, so an empty transcript means nothing yet. */
    loading: Schema.Boolean,
    /** The agent's icon, for the empty state. */
    icon: AgentIcon,
    /** What the empty state says before the first message. */
    empty: Schema.Struct({ title: Schema.String, description: Schema.String }),
    /** One-click first messages. */
    suggestions: Schema.Array(Schema.String),
    placeholder: Schema.String,
    /** The team's artifacts, so replies that name one in inline code link to it. */
    artifacts: Schema.Array(ArtifactRef),
  }),
  model: Schema.Struct({
    draft: Schema.String,
    /** Trace rows the person opened or closed; the rest follow their default. */
    open: Schema.Record(Schema.String, Schema.Boolean),
    atEnd: Schema.Boolean,
  }),
  message: ChatMessage,
  events: ChatEvents,
  // Controls beside the send button, such as the model selector.
  slots: ["composer"],
  restore: (model) => UiStruct.evolve(model, { atEnd: true }),
});

const busyOf = (props: { transcript: Transcript; pending: string | null }) =>
  props.transcript.busy || props.pending !== null;

const send = ChatDef.update(($) => {
  const text = $.model.draft.trim();
  if (text.length === 0 || busyOf($.props)) return $.model;
  return $.evolve({ draft: "" }).emit(ChatEvents.RequestedSend({ text }));
});

const toolVerb: Record<ToolStep["status"], string> = {
  pending: "Waiting to call",
  running: "Calling",
  done: "Called",
  error: "Failed to call",
};

// Suggestions cascade in with shrinking gaps, so the group reads as one entrance rather than a queue.
const STAGGER_MS = [0, 45, 80, 105];

const servers: Record<string, string> = { meta_ads: "Meta Ads" };

/** `mcp__meta_ads__get_insights` reads as `get_insights · Meta Ads`. */
const toolLabel = (name: string) => {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  if (match === null) return name;
  const [, server = "", tool = ""] = match;
  return `${tool} · ${servers[server] ?? server}`;
};

const traceLineClass =
  "flex w-fit max-w-full min-w-0 items-center gap-2 text-sm text-muted-foreground transition-colors data-[status=error]:text-destructive data-[status=pending]:opacity-60 data-[status=running]:*:data-[slot=trace-title]:shimmer";

const traceTriggerClass =
  "group/trace-trigger flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md text-left text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 has-[[data-status=error]]:text-destructive";

const tracePanelClass =
  "mt-2 mb-1 ml-[calc(--spacing(2)-1px)] min-w-0 border-l border-border pr-1 pl-4 leading-relaxed wrap-break-word text-muted-foreground";

const TraceLine = <M>(
  h: Html.H<M>,
  status: "running" | "error" | "pending" | undefined,
  icon: ReturnType<typeof Icon<M>>,
  title: string,
) =>
  h.span
    .attr("data-slot", "trace-line")
    .attr("data-status", status)
    .class(traceLineClass)
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(
          "flex size-4 shrink-0 items-center justify-center [&_svg:not([class*='size-'])]:size-4",
        )
        .children(icon),
      h.span
        .attr("data-slot", "trace-title")
        .class("min-w-0 truncate motion-reduce:shimmer-none")
        .children(title),
    );

const chevron = <M>(h: Html.H<M>) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      "flex size-4 shrink-0 items-center justify-center transition-transform group-aria-expanded/trace-trigger:rotate-90",
    )
    .children(Icon(h, ChevronRight, "size-4"));

const ReasoningRow = ChatDef.fragment((h, step: ThinkingStep, open: boolean | undefined) => {
  const line = TraceLine(
    h,
    step.running ? "running" : undefined,
    step.running ? Spinner(h) : Icon(h, Brain),
    step.running ? "Thinking" : "Thought",
  );
  // A plain line until the first text arrives, so there is nothing empty to expand.
  if (step.text.trim().length === 0) return h.div.key(step.id).children(line);
  return Disclosure(h, {
    key: step.id,
    open: open ?? step.running,
    onToggle: (open) => ChatMessage.ToggledStep({ id: step.id, open }),
    class: "flex w-full min-w-0 flex-col",
    triggerClass: traceTriggerClass,
    panelClass: `${tracePanelClass} whitespace-pre-wrap`,
    trigger: [line, chevron(h)],
    panel: () => [step.text],
  });
});

const ToolRow = ChatDef.fragment((h, step: ToolStep, open: boolean | undefined) => {
  const status =
    step.status === "error" ? "error" : step.status === "done" ? undefined : step.status;
  const details = [
    `// input\n${JSON.stringify(step.args, null, 2)}`,
    ...(step.output ? [`// output\n${step.output}`] : []),
  ].join("\n\n");
  return Disclosure(h, {
    key: step.id,
    open: open ?? step.status === "error",
    onToggle: (open) => ChatMessage.ToggledStep({ id: step.id, open }),
    class: "flex w-full min-w-0 flex-col",
    triggerClass: traceTriggerClass,
    panelClass: tracePanelClass,
    trigger: [
      TraceLine(
        h,
        status,
        step.status === "running" ? Spinner(h) : Icon(h, Wrench),
        `${toolVerb[step.status]} ${toolLabel(step.name)}`,
      ),
      chevron(h),
    ],
    panel: () => [
      h.div
        .class(
          "flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-sidebar/60 text-xs text-foreground",
        )
        .children(
          h.pre
            .class(
              "max-h-64 min-w-0 scrollbar-thin overflow-auto px-2.5 py-2.5 font-mono leading-relaxed whitespace-pre-wrap wrap-break-word",
            )
            .children(details),
        ),
    ],
  });
});

const StepRow = ChatDef.fragment((h, step: Step, open: boolean | undefined) =>
  step.kind === "thinking" ? ReasoningRow(h, step, open) : ToolRow(h, step, open),
);

const AssistantMessage = ChatDef.fragment(
  (
    h,
    turn: AssistantTurn,
    open: Readonly<Record<string, boolean>>,
    artifacts: ReadonlyArray<ArtifactRef>,
  ) => {
    const reply = turn.parts
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n\n");
    const lastPart = turn.parts.at(-1);
    return h.div.class("flex w-full min-w-0 gap-2 text-sm").children(
      h.div.class("flex w-full min-w-0 flex-col gap-3 wrap-break-word").children(
        turn.parts.map((part, index) =>
          part.type === "steps"
            ? h.div
                .key(`steps:${index}`)
                .class("flex w-full min-w-0 flex-col gap-2")
                .children(part.steps.map((step) => StepRow(h, step, open[step.id])))
            : h.div.key(`text:${index}`).children(
                Markdown(h, part.text, {
                  id: `${turn.id}:${index}`,
                  streaming: turn.streaming && part === lastPart,
                  onCode: (code) => {
                    const artifact = resolveArtifact(code, part.text, artifacts);
                    return artifact && ChatMessage.ClickedArtifact({ artifact });
                  },
                }),
              ),
        ),
        turn.streaming &&
          lastPart?.type !== "text" &&
          !hasRunningStep(turn) &&
          h.div.key("working").children(TraceLine(h, "running", Spinner(h), "Working")),
        turn.error !== undefined &&
          Disclosure(h, {
            key: `${turn.id}:error`,
            open: open[`${turn.id}:error`] ?? true,
            onToggle: (next) => ChatMessage.ToggledStep({ id: `${turn.id}:error`, open: next }),
            class: "flex w-full min-w-0 flex-col",
            triggerClass: traceTriggerClass,
            panelClass: `${tracePanelClass} whitespace-pre-wrap`,
            trigger: [
              TraceLine(h, "error", Icon(h, CircleAlert), "Failed to finish the reply"),
              chevron(h),
            ],
            panel: () => [turn.error ?? ""],
          }),
        !turn.streaming &&
          reply.length > 0 &&
          h.div
            .key("footer")
            .class("flex items-center text-xs font-medium text-muted-foreground")
            .children(CopyButton(h, { key: `${turn.id}:reply`, props: { value: reply } })),
      ),
    );
  },
);

// A message the person just sent rises into place, confirming the send. Only the pending copy animates: the
// transcript's own copy replaces it without motion, and switching agents doesn't replay it on every turn.
const enterClass =
  "transition-[opacity,translate] duration-200 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:starting:translate-y-0";

const UserMessage = ChatDef.fragment((h, turn: Extract<Turn, { role: "user" }>) =>
  h.div
    .class(
      "flex w-full min-w-0 flex-row-reverse gap-2 text-sm",
      turn.id === "pending" && enterClass,
    )
    .children(
      h.div
        .class("flex w-full min-w-0 flex-col items-end gap-2.5 wrap-break-word")
        .children(
          turn.from !== undefined &&
            h.span.class("label-mono text-muted-foreground/70").children(`From ${turn.from.name}`),
          h.div
            .class(
              "w-fit max-w-[80%] min-w-0 overflow-hidden rounded-2xl rounded-br-md border border-border bg-muted px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap wrap-break-word",
            )
            .children(turn.text),
        ),
    ),
);

export const Chat = ChatDef.make({
  init: () => ({ draft: "", open: {}, atEnd: true }),
  update: {
    UpdatedDraft: ($, { value }) => $.evolve({ draft: value }),
    PressedDraftKey: ($, { key, shift, composing }) =>
      key === "Enter" && !shift && !composing ? $.combine(send) : $.model,
    SubmittedDraft: send,
    ClickedSuggestion: ($, { text }) =>
      busyOf($.props) ? $.model : $.emit(ChatEvents.RequestedSend({ text })),
    ClickedStop: ($) => $.emit(ChatEvents.RequestedStop()),
    ToggledStep: ($, { id, open }) => $.evolve({ open: (all) => ({ ...all, [id]: open }) }),
    ChangedAtEnd: ($, { atEnd }) => $.evolve({ atEnd }),
    ClickedArtifact: ($, { artifact }) => $.emit(ChatEvents.RequestedOpenArtifact({ artifact })),
  },
  view: (h, model) => {
    const { transcript, pending } = h.props;
    const busy = busyOf(h.props);
    const canSend = model.draft.trim().length > 0 && !busy;
    const turns: ReadonlyArray<Turn> =
      pending === null
        ? transcript.turns
        : [
            ...transcript.turns,
            { role: "user", id: "pending", text: pending },
            { role: "assistant", id: "pending-reply", parts: [], streaming: true },
          ];
    const artifacts = knownArtifacts(transcript.turns, h.props.artifacts);

    return h.div.class("flex min-h-0 w-full min-w-0 flex-1 flex-col").children(
      h.div.class("min-h-0 flex-1").children(
        turns.length === 0 && h.props.loading
          ? // Shown only when the conversation is slow to arrive, so a quick switch doesn't flash a spinner.
            h.div
              .attr("aria-busy", "true")
              .class(
                "flex h-full items-center justify-center text-muted-foreground transition-opacity delay-300 duration-200 ease-out starting:opacity-0",
              )
              .children(Spinner(h, "size-5"))
          : turns.length === 0
            ? Empty(h, {
                icon: [Icon(h, AGENT_ICON_NODES[h.props.icon])],
                title: h.props.empty.title,
                description: h.props.empty.description,
              })
            : h.div
                .class("relative flex size-full min-h-0 flex-col overflow-hidden")
                .onMount(
                  FollowEnd().pipe(Mount.map((atEnd) => ChatMessage.ChangedAtEnd({ atEnd }))),
                )
                .children(
                  h.div
                    .attr("data-scroll-viewport", "")
                    .class(
                      "size-full min-h-0 min-w-0 scroll-fade-b scrollbar-thin scrollbar-gutter-stable overflow-y-auto overscroll-contain",
                    )
                    .children(
                      h.div
                        .attr("aria-busy", busy ? "true" : "false")
                        .class(
                          "mx-auto flex h-max min-h-full w-full max-w-3xl flex-col gap-6 px-6 py-6",
                        )
                        .children(
                          turns.map((turn) =>
                            h.div
                              .key(turn.id)
                              .class("min-w-0 shrink-0")
                              .children(
                                turn.role === "user"
                                  ? UserMessage(h, turn)
                                  : AssistantMessage(h, turn, model.open, artifacts),
                              ),
                          ),
                        ),
                    ),
                  h.button
                    .attrs({
                      type: "button",
                      "data-scroll-to-end": "",
                      "data-active": model.atEnd ? "false" : "true",
                    })
                    .class(
                      buttonClass("secondary", "icon-sm"),
                      "absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border-border bg-popover text-foreground shadow-lg shadow-black/20 transition-[translate,scale,opacity] duration-200 ease-out hover:bg-accent data-[active=false]:pointer-events-none data-[active=false]:translate-y-full data-[active=false]:scale-95 data-[active=false]:opacity-0",
                    )
                    .children(
                      Icon(h, ArrowDown),
                      h.span.class("sr-only").children("Scroll to end"),
                    ),
                ),
      ),

      h.div
        .class("mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 pb-4 sm:px-6 sm:pb-6")
        .children(
          transcript.retry !== undefined &&
            h.p
              .class("text-xs text-muted-foreground")
              .children(`Retrying after an error: ${transcript.retry.error}`),
          turns.length === 0 &&
            !h.props.loading &&
            h.props.suggestions.length > 0 &&
            h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-2").children(
              h.props.suggestions.map((suggestion, index) =>
                h.button
                  .key(suggestion)
                  .attr("type", "button")
                  .style({ animationDelay: `${STAGGER_MS[index] ?? 120}ms` })
                  .class(
                    "group/suggestion flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-card/50 px-3 py-2.5 text-left text-[0.8125rem] text-muted-foreground transition-[color,background-color,border-color,scale] duration-150 ease-out outline-none animate-in duration-200 ease-out fade-in-0 slide-in-from-bottom-1 fill-mode-both hover:border-foreground/15 hover:bg-card hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40 active:scale-[0.98] motion-reduce:animate-none",
                  )
                  .on("click", ChatMessage.ClickedSuggestion({ text: suggestion }))
                  .children(
                    h.span
                      .attr("aria-hidden", "true")
                      .class(
                        "font-mono text-[0.6875rem] text-muted-foreground/50 transition-colors duration-150 group-hover/suggestion:text-signal",
                      )
                      .children(String(index + 1).padStart(2, "0")),
                    h.span.class("truncate").children(suggestion),
                  ),
              ),
            ),
          h.form.on("submit", ChatMessage.SubmittedDraft()).children(
            h.div
              .attr("role", "group")
              .class(
                "relative flex h-auto w-full min-w-0 flex-col rounded-xl border border-input bg-card shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_8px_24px_-12px_rgb(0_0_0/0.45)] transition-[border-color,box-shadow] duration-200 ease-out has-[textarea:focus-visible]:border-signal/40 has-[textarea:focus-visible]:shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_0_0_3px_color-mix(in_oklch,var(--signal)_10%,transparent),0_8px_32px_-12px_color-mix(in_oklch,var(--signal)_25%,transparent)]",
              )
              .children(
                h.textarea
                  .attrs({ placeholder: h.props.placeholder, "aria-label": "Message", rows: "1" })
                  .class(
                    textareaClass,
                    "max-h-64 min-h-14 flex-1 resize-none rounded-none border-0 bg-transparent px-3.5 pt-3 pb-2 shadow-none ring-0 focus-visible:ring-0 dark:bg-transparent",
                  )
                  .value(model.draft)
                  .on("input", ({ value }) => ChatMessage.UpdatedDraft({ value }))
                  .on(
                    "keydown",
                    ({ key, shift, composing }) =>
                      key === "Enter" && !shift && !composing
                        ? ChatMessage.PressedDraftKey({ key, shift, composing })
                        : undefined,
                    { preventDefault: true },
                  ),
                h.div
                  .class(
                    "flex h-auto w-full items-center justify-start gap-2 px-2 pt-1 pb-2 text-sm font-medium text-muted-foreground",
                  )
                  .children(
                    h.slots.composer,
                    transcript.busy && pending === null
                      ? Button(h, "default", "icon-sm")
                          .class("ml-auto size-8 rounded-lg")
                          .on("click", ChatMessage.ClickedStop())
                          .children(
                            Icon(h, Square, "fill-current"),
                            h.span.class("sr-only").children("Stop"),
                          )
                      : h.button
                          .attr("type", "submit")
                          .class(
                            buttonClass("default", "icon-sm"),
                            "ml-auto size-8 rounded-lg disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none",
                          )
                          .disabled(!canSend)
                          .children(
                            busy ? Spinner(h) : Icon(h, ArrowUp),
                            h.span.class("sr-only").children("Send"),
                          ),
                  ),
              ),
          ),
        ),
    );
  },
});
