import { Browser } from "#services/Browser";
import { Command, Component, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema, Stream } from "effect";
import { Check, Copy } from "lucide";
import { Button, type ButtonSize, type ButtonVariant, Icon } from "./ui.ts";

const CopyButtonMessage = UiSchema.TaggedEnum({
  ClickedCopy: {},
  CompletedCopyText: {},
  ElapsedCopiedNotice: {},
});

class CopyText extends Command.Service<CopyText>()("pibot/CopyText", {
  args: { text: Schema.String },
  success: CopyButtonMessage,
}) {
  static readonly layer = this.toLayer(
    Browser.useSync(
      (browser) =>
        ({ text }) =>
          Effect.as(browser.copy(text), CopyButtonMessage.CompletedCopyText()),
    ),
  );
}

// The two icons sit on top of each other and cross-fade; the blur blends them so it reads as one icon changing.
const iconClass = (shown: boolean) =>
  `col-start-1 row-start-1 transition-[opacity,scale,filter] duration-150 ease-out ${
    shown ? "scale-100 opacity-100 blur-none" : "scale-90 opacity-0 blur-[2px]"
  }`;

/** A button that copies `value` and shows a check for two seconds. */
export const CopyButton = Html.component({
  name: "CopyButton",
  props: Schema.Struct({
    value: Schema.String,
    disabled: Schema.optional(Schema.Boolean),
    variant: Schema.optional(Schema.Literals(["ghost", "outline"])),
    size: Schema.optional(Schema.Literals(["icon-xs", "icon-sm", "sm"])),
  }),
  model: Schema.Struct({ copied: Schema.Boolean }),
  message: CopyButtonMessage,
  restore: false,
})
  .make({
    init: () => ({ copied: false }),
    update: {
      ClickedCopy: ($) => $.run(CopyText.make({ text: $.props.value })),
      CompletedCopyText: ($) => $.evolve({ copied: true }),
      ElapsedCopiedNotice: ($) => $.evolve({ copied: false }),
    },
    subscriptions: ({ model }) => [
      model.copied &&
        Subscription.make("copied", true, () =>
          Stream.fromEffect(
            Effect.as(Effect.sleep("2 seconds"), CopyButtonMessage.ElapsedCopiedNotice()),
          ),
        ),
    ],
    view: (h, model) => {
      const label = model.copied ? "Copied" : "Copy";
      return h.span.class("contents").children(
        Button(
          h,
          (h.props.variant ?? "ghost") as ButtonVariant,
          (h.props.size ?? "icon-sm") as ButtonSize,
        )
          .attr("aria-label", label)
          .attr("title", label)
          .disabled(h.props.disabled === true)
          .on("click", CopyButtonMessage.ClickedCopy())
          .children(
            h.span
              .class("grid place-items-center")
              .children(
                Icon(h, Copy, iconClass(!model.copied)),
                Icon(h, Check, iconClass(model.copied)),
              ),
          ),
        h.span
          .attr("aria-live", "polite")
          .class("sr-only")
          .children(model.copied ? "Copied" : ""),
      );
    },
  })
  .pipe(Component.provide(CopyText.layer.pipe(Layer.provide(Browser.layer))));
