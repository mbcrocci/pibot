import { AgentSummary } from "#domain/Api";
import { ArtifactRef } from "#domain/ArtifactRef";
import { GetTask } from "#queries/GetTask";
import { Api } from "#services/Api";
import { Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { CopyButton } from "./CopyButton.ts";
import { Markdown } from "./Markdown.ts";
import { Sheet } from "./Sheet.ts";
import { ErrorText } from "./ui.ts";

const ArtifactPanelMessage = UiSchema.TaggedEnum({
  RequestedCloseSheet: {},
  SettledSheet: {},
});

export const ArtifactPanelEvents = UiSchema.TaggedEnum({ RequestedClose: {}, Settled: {} });

const formatTime = (iso: string) =>
  new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));

/** One task's artifact, opened from where chat names it. */
export const ArtifactPanelNoDeps = Html.component({
  name: "ArtifactPanel",
  props: Schema.Struct({
    artifact: ArtifactRef,
    agents: Schema.Array(AgentSummary),
    open: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: ArtifactPanelMessage,
  events: ArtifactPanelEvents,
  queries: { task: { query: GetTask, args: ({ props }) => ({ id: props.artifact.taskId }) } },
  restore: false,
}).make({
  init: () => ({}),
  update: {
    RequestedCloseSheet: ($) => $.emit(ArtifactPanelEvents.RequestedClose()),
    SettledSheet: ($) => $.emit(ArtifactPanelEvents.Settled()),
  },
  view: (h) => {
    const { artifact: ref, agents } = h.props;
    const result = h.queries.task;
    const task = AsyncResult.isSuccess(result) ? result.value : undefined;
    const artifact = task?.artifacts.find((item) => item.name === ref.name);
    const by =
      artifact === undefined
        ? ""
        : artifact.by === "person"
          ? "you"
          : (agents.find((agent) => agent.id === artifact.by)?.name ?? "a removed agent");
    return Sheet(h, {
      title: [
        artifact?.title ?? ref.name,
        artifact !== undefined &&
          CopyButton(h, { key: "artifact", props: { value: artifact.content } }),
      ],
      description:
        task === undefined
          ? `${ref.taskId}/${ref.name}`
          : `From ${task.id} · ${task.title}` +
            (artifact === undefined
              ? ""
              : ` · revision ${artifact.revision} by ${by}, ${formatTime(artifact.at)}` +
                (artifact.promotedTo ? ` · kept in memory as ${artifact.promotedTo}` : "")),
      open: h.props.open,
      onClose: ArtifactPanelMessage.RequestedCloseSheet(),
      onClosed: ArtifactPanelMessage.SettledSheet(),
      children: [
        AsyncResult.isFailure(result)
          ? ErrorText(h, `${ref.taskId} couldn't be loaded.`)
          : task === undefined
            ? h.p.class("text-sm text-muted-foreground").children("Loading…")
            : artifact === undefined
              ? ErrorText(h, `${task.id} has no artifact ${ref.name}.`)
              : Markdown(h, artifact.content, { id: `artifact:${task.id}:${artifact.name}` }),
      ],
    });
  },
});

export const ArtifactPanel = ArtifactPanelNoDeps.pipe(
  Component.provide(GetTask.layer.pipe(Layer.provide(Api.layer))),
);
