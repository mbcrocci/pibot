import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { LoaderCircle, PanelLeft, type IconNode } from "lucide";

/** A lucide icon as inline SVG. Sized 1em by default; a parent's `[&_svg]` classes or `className` resize it. */
export const Icon = <M>(h: Html.H<M>, icon: IconNode, className?: string) => {
  const tags = h as unknown as Record<
    string,
    { attrs(attrs: Readonly<Record<string, string | number | undefined>>): View.Node<M, never> }
  >;
  return h.svg
    .attrs({
      xmlns: "http://www.w3.org/2000/svg",
      width: "24",
      height: "24",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .class("lucide", className)
    .children(icon.map(([tag, attrs]) => tags[tag]!.attrs(attrs as Record<string, string>)));
};

export const Spinner = <M>(h: Html.H<M>, className?: string) =>
  Icon(h, LoaderCircle, `animate-spin ${className ?? ""}`);

export type ButtonVariant = "default" | "outline" | "secondary" | "ghost" | "destructive" | "link";
export type ButtonSize =
  | "default"
  | "xs"
  | "sm"
  | "lg"
  | "icon"
  | "icon-xs"
  | "icon-sm"
  | "icon-lg";

const buttonBase =
  "group/button inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[scale,background-color,color,border-color,box-shadow] duration-150 ease-out outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

const buttonVariants: Record<ButtonVariant, string> = {
  default:
    "bg-primary text-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.3)] hover:bg-primary/88",
  outline:
    "border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/15 dark:hover:bg-input/35",
  secondary:
    "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
  ghost:
    "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
  destructive:
    "bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
  link: "text-primary underline-offset-4 hover:underline",
};

const buttonSizes: Record<ButtonSize, string> = {
  default: "h-8 gap-1.5 px-2.5",
  xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs [&_svg:not([class*='size-'])]:size-3",
  sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] [&_svg:not([class*='size-'])]:size-3.5",
  lg: "h-9 gap-1.5 px-2.5",
  icon: "size-8",
  "icon-xs": "size-6 rounded-[min(var(--radius-md),10px)] [&_svg:not([class*='size-'])]:size-3",
  "icon-sm": "size-7 rounded-[min(var(--radius-md),12px)]",
  "icon-lg": "size-9",
};

export const buttonClass = (variant: ButtonVariant = "default", size: ButtonSize = "default") =>
  `${buttonBase} ${buttonVariants[variant]} ${buttonSizes[size]}`;

/** A `type="button"` button; chain `.attr("type", "submit")` for a form's submit button. */
export const Button = <M>(
  h: Html.H<M>,
  variant: ButtonVariant = "default",
  size: ButtonSize = "default",
) => h.button.attr("type", "button").class(buttonClass(variant, size));

export const inputClass =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80";

export const textareaClass =
  "flex field-sizing-content min-h-16 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80";

export const selectClass =
  "h-8 rounded-md border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 dark:bg-input/30";

/** A popup menu's panel and its items, shared by the account menu and the model menus. */
export const menuPopupClass =
  "z-50 max-h-(--available-height) min-w-32 overflow-x-hidden overflow-y-auto rounded-xl bg-popover p-1 text-popover-foreground shadow-xl shadow-black/25 ring-1 ring-foreground/10 outline-none origin-(--transform-origin) transition-[opacity,scale] duration-150 ease-out data-ending-style:duration-100 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0";

export const menuItemClass =
  "relative flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

export const menuLabelClass = "px-1.5 py-1 text-xs font-medium text-muted-foreground";

/** The empty state: an icon, a title and a description, centred. */
export const Empty = <M, C extends View.Children<M>>(
  h: Html.H<M>,
  options: { readonly icon: C; readonly title: string; readonly description: string },
) =>
  h.div
    .class(
      "relative isolate flex h-full w-full min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-xl p-6 text-center text-balance",
    )
    .children(
      h.div
        .attr("aria-hidden", "true")
        .class("pointer-events-none absolute inset-0 -z-20 bg-field"),
      h.div
        .class("relative isolate flex max-w-sm flex-col items-center gap-2")
        .children(
          h.div
            .class(
              "relative mb-3 flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] [&_svg:not([class*='size-'])]:size-5",
            )
            .children(
              h.span
                .attr("aria-hidden", "true")
                .class(
                  "absolute -inset-6 -z-10 rounded-full bg-signal/10 blur-2xl dark:bg-signal/8",
                ),
              options.icon,
            ),
          h.div.class("text-lg font-medium tracking-tight text-foreground").children(options.title),
          h.div.class("text-sm/relaxed text-muted-foreground").children(options.description),
        ),
    );

export const ErrorText = <M>(h: Html.H<M>, error: string | null | undefined, className = "") =>
  error
    ? h.p.attr("role", "alert").class("text-sm text-destructive", className).children(error)
    : null;

export const DashedNote = <M>(h: Html.H<M>, text: string) =>
  h.p.class("rounded-md border border-dashed p-3 text-sm text-muted-foreground").children(text);

/** A page's top bar: the sidebar toggle, then whatever the caller adds, such as a title and actions. */
export const TopBar = <M>(h: Html.H<M>, onToggleSidebar: M) =>
  h.header
    .class("flex h-14 shrink-0 items-center gap-2.5 border-b px-3")
    .children(
      Button(h, "ghost", "icon-sm")
        .attr("title", "Toggle sidebar (Ctrl+B)")
        .on("click", onToggleSidebar)
        .children(Icon(h, PanelLeft), h.span.class("sr-only").children("Toggle sidebar")),
      h.span.class("h-4 w-px shrink-0 bg-border"),
    );

/** A row in a page's list column; `aria-current="page"` marks the one shown beside it. */
export const listRowClass =
  "relative flex w-full cursor-pointer flex-col gap-1 rounded-lg px-3 py-2.5 text-left outline-hidden ring-ring/50 transition-colors duration-150 ease-out before:absolute before:top-3 before:left-0 before:h-4 before:w-[3px] before:rounded-r-full before:bg-signal before:opacity-0 before:transition-opacity hover:bg-muted/60 focus-visible:ring-3 aria-[current=page]:bg-muted aria-[current=page]:before:opacity-100";

/** A small heading over a group of rows or a section of a detail pane. */
export const SectionLabel = <M>(h: Html.H<M>, text: string) =>
  h.h3.class("label-mono text-[0.6875rem] text-muted-foreground").children(text);
