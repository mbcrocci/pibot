import { Component, Mount } from "@effect/ui";
import { Effect, Queue, Schema, Stream } from "effect";
import { type Highlighter, loadHighlighter, type Token } from "./highlighter.ts";

const lineClass =
  "relative -mx-3 block min-h-lh px-3 group-data-[size=sm]/code-block:-mx-2.5 group-data-[size=sm]/code-block:px-2.5";

const lineNode = (tokens: ReadonlyArray<Token> | string) => {
  const line = document.createElement("span");
  line.className = lineClass;
  const content = document.createElement("span");
  content.className = "min-w-0";
  if (typeof tokens === "string") {
    content.textContent = tokens;
  } else {
    for (const token of tokens) {
      const span = document.createElement("span");
      span.className = "text-(--shiki-light) dark:text-(--shiki-dark)";
      for (const [name, value] of Object.entries(token.style)) span.style.setProperty(name, value);
      span.textContent = token.content;
      content.append(span);
    }
  }
  // An empty line holds a newline so copying a selection keeps blank lines.
  if (content.textContent === "") content.textContent = "\n";
  line.append(content);
  return line;
};

/**
 * Writes a code block's lines into its `<code>`, highlighted once the language's grammar loads. While the code
 * streams in, only the new complete lines are tokenized, from the grammar state of the last one; the last line is
 * still being written, so it is tokenized on every change. The view draws the `<code>` empty and leaves its children
 * to this mount.
 */
export const HighlightCode = Mount.make(
  "HighlightCode",
  { args: { code: Schema.String, language: Schema.String } },
  (node: HTMLElement, args, changes) =>
    Effect.gen(function* () {
      const highlighter: Highlighter | null = yield* Effect.promise(() =>
        loadHighlighter(args.language).catch(() => null),
      );
      // The complete lines drawn so far, and the grammar state after them.
      let done = {
        text: "",
        lines: 0,
        state: undefined as ReturnType<Highlighter["highlight"]>["state"],
      };

      const render = ({ code: value }: { readonly code: string }) => {
        // A trailing newline would render as an extra empty line.
        const code = value.endsWith("\n") ? value.slice(0, -1) : value;
        if (highlighter === null) {
          node.replaceChildren(...code.split("\n").map(lineNode));
          return;
        }
        if (!code.startsWith(done.text)) {
          node.replaceChildren();
          done = { text: "", lines: 0, state: undefined };
        }
        // Drop the unfinished last line drawn before.
        while (node.childNodes.length > done.lines) node.lastChild?.remove();
        const end = code.lastIndexOf("\n") + 1;
        if (end > done.text.length) {
          const result = highlighter.highlight(code.slice(done.text.length, end - 1), done.state);
          node.append(...result.lines.map(lineNode));
          done = {
            text: code.slice(0, end),
            lines: done.lines + result.lines.length,
            state: result.state,
          };
        }
        const tail = highlighter.highlight(code.slice(end), done.state).lines[0] ?? [];
        node.append(lineNode(tail));
      };

      yield* Stream.runForEach(changes, (next) => Effect.sync(() => render(next)));
      return Component.noop;
    }),
);

/**
 * Keeps a chat's scroll container at its end while the person is there, as replies stream in, and reports whether
 * they are at the end. Put it on the element around the `[data-scroll-viewport]` container; a
 * `[data-scroll-to-end]` button inside it scrolls back to the end.
 */
export const FollowEnd = Mount.makeStream("FollowEnd", {}, (node: HTMLElement) =>
  Stream.callback<boolean>(
    Effect.fnUntraced(function* (queue) {
      const viewport = node.querySelector<HTMLElement>("[data-scroll-viewport]");
      if (viewport === null) return;
      const threshold = 48;
      const isAtEnd = () =>
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= threshold;
      let following = true;
      let reported: boolean | undefined;
      const report = (atEnd: boolean) => {
        if (atEnd === reported) return;
        reported = atEnd;
        Queue.offerUnsafe(queue, atEnd);
      };
      const toEnd = (behavior: ScrollBehavior) => {
        following = true;
        viewport.scrollTo({ top: viewport.scrollHeight, behavior });
      };

      const onScroll = () => {
        following = isAtEnd();
        report(following);
      };
      const onClick = (event: MouseEvent) => {
        if ((event.target as Element | null)?.closest("[data-scroll-to-end]")) toEnd("smooth");
      };
      // Content that grows, as a reply streams in or a turn opens, keeps the end in view while following.
      const resize = new ResizeObserver(() => {
        if (following) viewport.scrollTop = viewport.scrollHeight;
        report(isAtEnd());
      });
      const observeContent = () => {
        resize.disconnect();
        resize.observe(viewport);
        for (const child of Array.from(viewport.children)) resize.observe(child);
      };
      const mutations = new MutationObserver(observeContent);

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          viewport.addEventListener("scroll", onScroll, { passive: true });
          node.addEventListener("click", onClick);
          mutations.observe(viewport, { childList: true });
          observeContent();
          toEnd("instant");
          report(true);
        }),
        () =>
          Effect.sync(() => {
            viewport.removeEventListener("scroll", onScroll);
            node.removeEventListener("click", onClick);
            mutations.disconnect();
            resize.disconnect();
          }),
      );
    }),
  ),
);

/** Focuses its element once it mounts, such as a dialog's first field. */
export const Focus = Mount.make("Focus", {}, (node: HTMLElement) =>
  Effect.sync(() => {
    node.focus();
    return Component.noop;
  }),
);
