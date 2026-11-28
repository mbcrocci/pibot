import { Markdown as MarkdownDoc, MarkdownParser } from "@effect/ui/html";
import type { Html } from "@effect/ui/html";
import { Option } from "effect";
import { CopyButton } from "./CopyButton.ts";
import { HighlightCode } from "./mounts.ts";

const MAX_REPAIRS = 50;

// GFM task lists are outside the parser's vocabulary: show their boxes as text.
const taskItem = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](?=\s)/gm;

// Characters that start raw HTML, links, images, directives and autolinks.
const escapeLine = (line: string) => line.replace(/([<>[\]!:])/g, "\\$1");

const cache = new Map<string, MarkdownDoc.Document | null>();

/**
 * Parses chat Markdown. The parser rejects what it can't render, such as raw HTML or footnotes, with the line, so
 * that line is escaped and parsing tries again; text that still fails renders as plain text (`null`). Parses are
 * cached, as a reply re-renders on every streamed token.
 */
export const parse = (source: string): MarkdownDoc.Document | null => {
  const cached = cache.get(source);
  if (cached !== undefined || cache.has(source)) return cached ?? null;
  let text = source.replace(
    taskItem,
    (_, marker: string, mark: string) => `${marker}${mark === " " ? "☐" : "☑"}`,
  );
  let document: MarkdownDoc.Document | null = null;
  for (let attempt = 0; attempt < MAX_REPAIRS; attempt++) {
    try {
      document = MarkdownParser.parseMarkdown(text);
      break;
    } catch (error) {
      if (!(error instanceof MarkdownParser.ParseError)) break;
      const lines = text.split("\n");
      const index = error.line - 1;
      const line = lines[index];
      if (line === undefined || line === escapeLine(line)) break;
      lines[index] = escapeLine(line);
      text = lines.join("\n");
    }
  }
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  cache.set(source, document);
  return document;
};

const headingClass: Record<MarkdownDoc.HeadingLevel, string> = {
  1: "text-2xl font-semibold",
  2: "text-xl font-semibold",
  3: "text-lg font-semibold",
  4: "text-base font-semibold",
  5: "text-sm font-semibold",
  6: "text-sm font-semibold text-muted-foreground",
};

const countCodeBlocks = (blocks: ReadonlyArray<MarkdownDoc.Block>): number =>
  blocks.reduce(
    (count, block) =>
      count +
      (block._tag === "CodeBlock"
        ? 1
        : block._tag === "List"
          ? block.items.reduce((sum, item) => sum + countCodeBlocks(item.blocks), 0)
          : block._tag === "Blockquote"
            ? countCodeBlocks(block.blocks)
            : 0),
    0,
  );

/** A code block with its language, a copy button, and its lines highlighted by `HighlightCode`. */
export const CodeBlock = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly code: string;
    readonly language: string;
    readonly incomplete: boolean;
  },
) =>
  h.div
    .attr("data-slot", "code-block")
    .class(
      "group/code-block relative flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-input text-sm text-foreground dark:bg-input/30",
    )
    .children(
      h.div
        .class("flex min-w-0 shrink-0 items-center gap-2 px-3 pt-3 text-muted-foreground")
        .children(
          h.div
            .class("min-w-0 truncate font-sans text-sm font-medium text-foreground")
            .children(options.language || "text"),
          h.div.class("-my-1 ms-auto -me-1.5 flex shrink-0 items-center gap-1").children(
            CopyButton(h, {
              key: options.key,
              props: { value: options.code, disabled: options.incomplete, size: "icon-xs" },
            }),
          ),
        ),
      h.pre
        .attr("dir", "ltr")
        .attr("tabindex", "0")
        .class(
          "min-h-0 min-w-0 scrollbar-thin overflow-auto px-3 pt-2 pb-3 text-start font-mono leading-relaxed outline-none",
        )
        .children(
          h.code
            .class("grid min-h-lh min-w-max content-start")
            .onMount(HighlightCode({ code: options.code, language: options.language })),
        ),
    );

/**
 * Renders chat Markdown. `id` keys the copy buttons of its code blocks among the parent's; while `streaming`, the
 * last code block may still be missing its closing fence, so it can't be copied yet. Inline code that `onCode` maps
 * to a message, such as an artifact's name, becomes a button that sends it.
 */
export const Markdown = <M>(
  h: Html.H<M>,
  text: string,
  options: {
    readonly id: string;
    readonly streaming?: boolean;
    readonly onCode?: (code: string) => M | undefined;
  },
) => {
  const document = parse(text);
  if (document === null) return h.div.class("whitespace-pre-wrap leading-relaxed").children(text);
  const codeBlocks = countCodeBlocks(document.blocks);
  return MarkdownDoc.view(h, document, {
    views: {
      Heading: (h, heading, content) =>
        h[`h${heading.level}`].class(headingClass[heading.level]).children(content),
      Paragraph: (h, _paragraph, content) => h.p.class("leading-relaxed").children(content),
      Link: (h, link, content) =>
        h.a
          .attr("href", link.url)
          .attr("target", "_blank")
          .attr("rel", "noreferrer")
          .attr("title", Option.getOrUndefined(link.title))
          .class("font-medium text-primary underline underline-offset-4")
          .children(content),
      InlineCode: (h, { value }) => {
        const message = options.onCode?.(value);
        return message === undefined
          ? h.code.class("rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.9em]").children(value)
          : h.button
              .attr("type", "button")
              .attr("data-slot", "code-link")
              .class(
                "inline cursor-pointer rounded-sm bg-primary/10 px-1 py-0.5 font-mono text-[0.9em] text-primary underline decoration-primary/40 underline-offset-2 transition-colors outline-none hover:bg-primary/15 hover:decoration-primary focus-visible:ring-3 focus-visible:ring-ring/50",
              )
              .on("click", message)
              .children(value);
      },
      List: (h, list, items) =>
        list.isOrdered
          ? h.ol
              .class("list-decimal space-y-1 pl-6")
              .attr("start", Option.getOrUndefined(Option.map(list.startNumber, String)))
              .children(items)
          : h.ul.class("list-disc space-y-1 pl-6").children(items),
      ListItem: (h, _item, blocks) => h.li.class("leading-relaxed [&>p]:inline").children(blocks),
      Blockquote: (h, _quote, blocks) =>
        h.blockquote
          .class("flex flex-col gap-3 border-l-2 pl-4 text-muted-foreground italic")
          .children(blocks),
      ThematicBreak: (h) => h.hr.class("border-border"),
      Table: (h, _table, header, rows) =>
        h.div
          .class("w-full overflow-x-auto rounded-md border")
          .children(
            h.table
              .class("w-full border-collapse text-sm")
              .children(h.thead.class("bg-muted/50").children(header), h.tbody.children(rows)),
          ),
      TableRow: (h, _row, cells) => h.tr.class("border-b last:border-b-0").children(cells),
      TableCell: (h, _cell, content, alignment, isHeader) =>
        (isHeader ? h.th.class("font-medium") : h.td)
          .class("px-3 py-2 text-left")
          .style({ textAlign: alignment === "None" ? undefined : alignment.toLowerCase() })
          .children(content),
      Image: (h, image) =>
        h.img.attr("src", image.url).attr("alt", image.alt).class("max-w-full rounded-md"),
      CodeBlock: (h, block, index) =>
        CodeBlock(h, {
          key: `${options.id}:${index}`,
          code: block.value,
          language: Option.getOrElse(block.language, () => ""),
          incomplete: options.streaming === true && index === codeBlocks - 1,
        }),
    },
  }).class("flex min-w-0 flex-col gap-4 text-sm wrap-break-word");
};
