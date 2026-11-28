import { SystemPrompt } from "#domain/Transcript";
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { ChevronRight } from "lucide";
import { CopyButton } from "./CopyButton.ts";
import { Disclosure } from "./Disclosure.ts";
import { Sheet } from "./Sheet.ts";
import { Icon } from "./ui.ts";

const SystemPromptPanelMessage = UiSchema.TaggedEnum({
  ToggledSection: { name: Schema.String, open: Schema.Boolean },
  RequestedCloseSheet: {},
  SettledSheet: {},
});

export const SystemPromptPanelEvents = UiSchema.TaggedEnum({ RequestedClose: {}, Settled: {} });

export const sectionTriggerClass =
  "group flex w-full cursor-pointer items-center gap-2 p-3 text-left [&[aria-expanded=true]_.chevron]:rotate-90";

export const Chevron = <M>(h: Html.H<M>) =>
  Icon(h, ChevronRight, "chevron size-4 shrink-0 text-muted-foreground transition-transform");

/** The agent's current system prompt, section by section, and its tools. */
export const SystemPromptPanel = Html.component({
  name: "SystemPromptPanel",
  props: Schema.Struct({ prompt: SystemPrompt, open: Schema.Boolean }),
  model: Schema.Struct({ open: Schema.Record(Schema.String, Schema.Boolean) }),
  message: SystemPromptPanelMessage,
  events: SystemPromptPanelEvents,
  restore: false,
}).make({
  init: () => ({ open: {} }),
  update: {
    ToggledSection: ($, { name, open }) => $.evolve({ open: (all) => ({ ...all, [name]: open }) }),
    RequestedCloseSheet: ($) => $.emit(SystemPromptPanelEvents.RequestedClose()),
    SettledSheet: ($) => $.emit(SystemPromptPanelEvents.Settled()),
  },
  view: (h, model) => {
    const { prompt } = h.props;
    return Sheet(h, {
      title: ["System prompt", CopyButton(h, { key: "prompt", props: { value: prompt.text } })],
      description: `What this agent's model receives, as of its latest request: ${prompt.text.length.toLocaleString()} characters in ${prompt.sections.length} sections, and ${prompt.tools.length} tools.`,
      open: h.props.open,
      onClose: SystemPromptPanelMessage.RequestedCloseSheet(),
      onClosed: SystemPromptPanelMessage.SettledSheet(),
      children: [
        h.div.class("flex flex-col gap-2").children(
          prompt.sections.map((item) =>
            Disclosure(h, {
              key: item.name,
              open: model.open[item.name] ?? false,
              onToggle: (open) =>
                SystemPromptPanelMessage.ToggledSection({ name: item.name, open }),
              class: "rounded-md border",
              triggerClass: sectionTriggerClass,
              panelClass: "border-t",
              trigger: [
                Chevron(h),
                h.span.class("font-mono font-medium").children(item.name),
                h.span
                  .class("ml-auto text-muted-foreground")
                  .children(`${item.text.length.toLocaleString()} chars`),
              ],
              panel: () => [
                h.pre
                  .class("overflow-x-auto px-4 py-3 font-mono text-xs whitespace-pre-wrap")
                  .children(item.text),
              ],
            }),
          ),
          prompt.tools.length > 0 &&
            Disclosure(h, {
              key: "~tools",
              open: model.open["~tools"] ?? false,
              onToggle: (open) => SystemPromptPanelMessage.ToggledSection({ name: "~tools", open }),
              class: "rounded-md border",
              triggerClass: sectionTriggerClass,
              panelClass: "flex flex-col gap-3 border-t px-4 py-3",
              trigger: [
                Chevron(h),
                h.span.class("font-medium").children("Tools"),
                h.span.class("ml-auto text-muted-foreground").children(String(prompt.tools.length)),
              ],
              panel: () =>
                prompt.tools.map((tool) =>
                  h.div
                    .key(tool.name)
                    .class("flex flex-col gap-0.5")
                    .children(
                      h.span.class("font-mono text-xs font-medium").children(tool.name),
                      h.span
                        .class("text-xs whitespace-pre-wrap text-muted-foreground")
                        .children(tool.description),
                    ),
                ),
            }),
        ),
      ],
    });
  },
});
