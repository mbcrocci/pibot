import type { View } from "@effect/ui";
import { Collapsible } from "@effect/ui-kit";
import type { Html } from "@effect/ui/html";

// The kit keeps the panel through its exit and publishes its content's height, so it grows from and shrinks to
// nothing. Reduced motion keeps only the fade.
const panelClass =
  "h-(--collapsible-panel-height) min-w-0 overflow-hidden transition-[height,opacity] duration-200 ease-out data-ending-style:duration-150 data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0 motion-reduce:transition-opacity";

/**
 * A button that shows and hides a panel, on the kit's `Collapsible`. The open state is the caller's: `onToggle` is
 * what the caller's `update` hears. The panel is built only while it shows, its exit included.
 */
export const Disclosure = <M, T extends View.Children<M>, C extends View.Children<M>>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly open: boolean;
    readonly onToggle: (open: boolean) => M;
    readonly class?: string;
    readonly triggerClass: string;
    readonly panelClass?: string;
    readonly trigger: T;
    readonly panel: () => C;
  },
) =>
  Collapsible(h, {
    key: options.key,
    props: { open: options.open },
    onEmit: {
      Toggled: ({ open }) => options.onToggle(open),
      Settled: () => undefined,
    },
    view: (collapsible) => {
      const panel = collapsible.panel(h.div.class(panelClass));
      return collapsible
        .root(h.div.class(options.class ?? ""))
        .children(
          collapsible
            .trigger(h.button.attr("type", "button").class(options.triggerClass))
            .children(options.trigger),
          panel?.children(h.div.class(options.panelClass ?? "").children(options.panel())) ?? null,
        );
    },
  });
