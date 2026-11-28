import type { View } from "@effect/ui";
import { Dialog } from "@effect/ui-kit";
import type { Html } from "@effect/ui/html";
import { X } from "lucide";
import { Button, Icon } from "./ui.ts";

const backdropClass =
  "fixed inset-0 z-50 bg-black/45 transition-opacity duration-200 ease-out data-ending-style:duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 supports-backdrop-filter:backdrop-blur-xs";

const sheetClass =
  "fixed inset-y-0 right-0 z-50 flex h-full w-3/4 flex-col gap-4 border-l bg-popover bg-clip-padding text-sm text-popover-foreground shadow-2xl shadow-black/40 outline-none transition-[translate] duration-300 ease-drawer data-ending-style:duration-200 data-ending-style:ease-out data-starting-style:translate-x-[calc(100%+1rem)] data-ending-style:translate-x-[calc(100%+1rem)] sm:inset-y-2 sm:right-2 sm:h-auto sm:max-w-2xl sm:rounded-xl sm:border";

const dialogClass =
  "fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-xl bg-popover p-5 text-sm text-popover-foreground shadow-2xl shadow-black/40 ring-1 ring-foreground/10 outline-none transition-[opacity,scale] duration-200 ease-out data-ending-style:duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 sm:max-w-lg";

/** What a sheet or modal needs from its parent, which owns whether it is open. */
type Presence<M> = {
  readonly open: boolean;
  /** Escape, a press outside or the close button asks to close. */
  readonly onClose: M;
  /** It finished closing, exit transition included, so the parent can stop rendering it. */
  readonly onClosed: M;
};

const presence = <M>(options: Presence<M>) => ({
  props: { open: options.open },
  onEmit: {
    RequestedOpen: () => undefined,
    RequestedClose: () => options.onClose,
    Settled: ({ open }: { readonly open: boolean }) => (open ? undefined : options.onClosed),
  },
});

/** A panel that slides in from the right, over a backdrop. */
export const Sheet = <M, T extends View.Children<M>, C extends View.Children<M>>(
  h: Html.H<M>,
  options: Presence<M> & {
    /** The title, and anything beside it such as a copy button. */
    readonly title: T;
    readonly description: string;
    readonly children: C;
  },
) =>
  Dialog(h, {
    ...presence(options),
    view: (dialog) =>
      h.div
        .class("contents")
        .children(
          dialog
            .portal(h.dialog)
            ?.children(
              dialog.backdrop(h.div.class(backdropClass)),
              dialog
                .popup(h.div.class(sheetClass))
                .children(
                  h.div
                    .class("flex flex-col gap-1 border-b px-5 pt-4 pb-4 pr-12")
                    .children(
                      dialog
                        .title(h.h2)
                        .class(
                          "flex items-center gap-1 text-base font-medium tracking-tight text-foreground",
                        )
                        .children(options.title),
                      dialog
                        .description(h.p)
                        .class("text-sm text-muted-foreground")
                        .children(options.description),
                    ),
                  h.div
                    .class("flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pb-5")
                    .children(options.children),
                  dialog
                    .close(Button(h, "ghost", "icon-sm").class("absolute top-3 right-3"))
                    .children(Icon(h, X), h.span.class("sr-only").children("Close")),
                ),
            ),
        ),
  });

/** A centred modal dialog. */
export const Modal = <M, C extends View.Children<M>>(
  h: Html.H<M>,
  options: Presence<M> & {
    readonly title: string;
    readonly description: string;
    readonly children: C;
  },
) =>
  Dialog(h, {
    ...presence(options),
    view: (dialog) =>
      h.div
        .class("contents")
        .children(
          dialog
            .portal(h.dialog)
            ?.children(
              dialog.backdrop(h.div.class(backdropClass)),
              dialog
                .popup(h.div.class(dialogClass))
                .children(
                  h.div
                    .class("flex flex-col gap-2")
                    .children(
                      dialog
                        .title(h.h2)
                        .class("text-base leading-none font-medium tracking-tight")
                        .children(options.title),
                      dialog
                        .description(h.p)
                        .class("text-sm text-muted-foreground")
                        .children(options.description),
                    ),
                  options.children,
                  dialog
                    .close(Button(h, "ghost", "icon-sm").class("absolute top-2 right-2"))
                    .children(Icon(h, X), h.span.class("sr-only").children("Close")),
                ),
            ),
        ),
  });
