import {
  type Actor,
  AgentSummary,
  type Fact,
  MemoryTag,
  type MemoryTrigger,
  PageInfo,
} from "#domain/Api";
import { GetPage } from "#queries/GetPage";
import { ListMemory } from "#queries/ListMemory";
import { Api } from "#services/Api";
import { Command, Component, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { ArchiveRestore, Pencil, Plus, RotateCcw, Trash2, X } from "lucide";
import { Disclosure } from "./Disclosure.ts";
import { Markdown } from "./Markdown.ts";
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

const formatTime = (iso: string) =>
  new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));

const nameOf = (agents: ReadonlyArray<AgentSummary>, by: Actor) =>
  by === "person" ? "you" : (agents.find((agent) => agent.id === by)?.name ?? "a removed agent");

const Unverified = <M>(h: Html.H<M>, trigger: MemoryTrigger) =>
  trigger === "outside" &&
  h.span
    .class("rounded bg-amber-500/15 px-1.5 py-0.5 text-xs text-amber-700 dark:text-amber-400")
    .attr("title", "Made while an agent handled a message from an outside source")
    .children("unverified");

const FIELD_LABELS: Record<string, string> = {
  created: "created",
  deleted: "deleted",
  restored: "restored",
  path: "moved",
  title: "title",
  summary: "summary",
  body: "content",
};

// ---------------------------------------------------------------------------------------------------------------------
// One page

const DraftField = Schema.Literals(["title", "summary", "body"]);

const PageItemMessage = UiSchema.TaggedEnum({
  ToggledPage: { open: Schema.Boolean },
  ClickedEdit: {
    title: Schema.String,
    summary: Schema.String,
    body: Schema.String,
    revision: Schema.Number,
  },
  UpdatedDraft: { field: DraftField, value: Schema.String },
  SubmittedEdit: {},
  ClickedCancelEdit: {},
  SucceededSavePage: {},
  FailedSavePage: { error: Schema.String },
  ClickedDelete: {},
  ClickedRevert: { revision: Schema.Number },
  FailedChangePage: { error: Schema.String },
});

const PageItemEvents = UiSchema.TaggedEnum({ Failed: { error: Schema.String } });

/** Saves an edit made on top of `revision`; a page someone changed since is refused. */
class SavePage extends Command.Service<SavePage>()("memory/SavePage", {
  args: {
    id: Schema.String,
    revision: Schema.Number,
    title: Schema.String,
    summary: Schema.String,
    body: Schema.String,
  },
  success: PageItemMessage,
  invalidates: () => [MemoryTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id, ...changes }) =>
          api.updatePage(id, changes).pipe(
            Effect.match({
              onSuccess: () => PageItemMessage.SucceededSavePage(),
              onFailure: (error) => PageItemMessage.FailedSavePage({ error: error.message }),
            }),
          ),
    ),
  );
}

/** Moves a page to the trash, or puts it back as it was at an earlier revision. */
class ChangePage extends Command.Service<ChangePage>()("memory/ChangePage", {
  args: { id: Schema.String, revert: Schema.NullOr(Schema.Number) },
  success: Schema.Union([PageItemMessage, Component.Noop]),
  invalidates: () => [MemoryTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id, revert }) =>
          (revert === null ? api.removePage(id, false) : api.revertPage(id, revert)).pipe(
            Effect.match({
              onSuccess: () => Component.noop,
              onFailure: (error) => PageItemMessage.FailedChangePage({ error: error.message }),
            }),
          ),
    ),
  );
}

const PageItem = Html.component({
  name: "PageItem",
  props: Schema.Struct({ info: PageInfo, agents: Schema.Array(AgentSummary) }),
  model: Schema.Struct({
    open: Schema.Boolean,
    editing: Schema.Boolean,
    revision: Schema.Number,
    title: Schema.String,
    summary: Schema.String,
    body: Schema.String,
    confirm: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: PageItemMessage,
  events: PageItemEvents,
  queries: {
    full: {
      query: GetPage,
      args: ({ model, props }) => (model.open ? { id: props.info.id } : undefined),
    },
  },
}).make({
  init: () => ({
    open: false,
    editing: false,
    revision: 0,
    title: "",
    summary: "",
    body: "",
    confirm: false,
    error: null,
  }),
  update: {
    ToggledPage: ($, { open }) => $.evolve({ open, confirm: false }),
    ClickedEdit: ($, { title, summary, body, revision }) =>
      $.evolve({ editing: true, title, summary, body, revision, error: null }),
    UpdatedDraft: ($, { field, value }) =>
      field === "title"
        ? $.evolve({ title: value })
        : field === "summary"
          ? $.evolve({ summary: value })
          : $.evolve({ body: value }),
    SubmittedEdit: ($) =>
      $.evolve({ error: null }).run(
        SavePage.make({
          id: $.props.info.id,
          revision: $.model.revision,
          title: $.model.title,
          summary: $.model.summary,
          body: $.model.body,
        }),
      ),
    ClickedCancelEdit: ($) => $.evolve({ editing: false, error: null }),
    SucceededSavePage: ($) => $.evolve({ editing: false }),
    FailedSavePage: ($, { error }) => $.evolve({ error }),
    ClickedDelete: ($) =>
      $.model.confirm
        ? $.run(ChangePage.make({ id: $.props.info.id, revert: null }))
        : $.evolve({ confirm: true }),
    ClickedRevert: ($, { revision }) =>
      $.run(ChangePage.make({ id: $.props.info.id, revert: revision })),
    FailedChangePage: ($, { error }) => $.emit(PageItemEvents.Failed({ error })),
  },
  view: (h, model) => {
    const { info, agents } = h.props;
    const full = h.queries.full;
    const busy = h.isRunning(SavePage) || h.isRunning(ChangePage);
    const update =
      (field: typeof DraftField.Type) =>
      ({ value }: { readonly value: string }) =>
        PageItemMessage.UpdatedDraft({ field, value });
    return Disclosure(h, {
      key: info.id,
      open: model.open,
      onToggle: (open) => PageItemMessage.ToggledPage({ open }),
      class: "rounded-md border",
      triggerClass:
        "flex w-full cursor-pointer items-start gap-2 p-3 text-left [&[aria-expanded=true]_.chevron]:rotate-90",
      panelClass: "flex flex-col gap-3 border-t px-4 py-3",
      trigger: [
        h.span.class("mt-0.5").children(Chevron(h)),
        h.span
          .class("flex min-w-0 flex-col gap-0.5")
          .children(
            h.span
              .class("flex flex-wrap items-baseline gap-x-2")
              .children(
                h.span.class("text-sm font-medium").children(info.title),
                h.span.class("font-mono text-xs text-muted-foreground").children(info.path),
              ),
            h.span.class("text-sm text-muted-foreground").children(info.summary),
          ),
        h.span
          .class(
            "ml-auto flex shrink-0 flex-col items-end gap-1 text-right text-xs text-muted-foreground",
          )
          .children(
            `${nameOf(agents, info.updatedBy)} · ${formatTime(info.updatedAt)}`,
            Unverified(h, info.trigger),
          ),
      ],
      panel: () => {
        if (!AsyncResult.isSuccess(full)) {
          return [
            AsyncResult.isFailure(full)
              ? ErrorText(h, "This page couldn't be loaded.")
              : h.p.class("text-sm text-muted-foreground").children("Loading…"),
          ];
        }
        const page = full.value;
        if (model.editing) {
          return [
            h.form
              .class("flex flex-col gap-3")
              .on("submit", PageItemMessage.SubmittedEdit())
              .children(
                h.label
                  .class("flex flex-col gap-1.5 text-sm")
                  .children(
                    "Title",
                    h.input
                      .attrs({ maxlength: "100", required: "" })
                      .class(inputClass)
                      .value(model.title)
                      .on("input", update("title")),
                  ),
                h.label
                  .class("flex flex-col gap-1.5 text-sm")
                  .children(
                    "Summary",
                    h.input
                      .attrs({ maxlength: "200", required: "" })
                      .class(inputClass)
                      .value(model.summary)
                      .on("input", update("summary")),
                  ),
                h.label
                  .class("flex flex-col gap-1.5 text-sm")
                  .children(
                    "Content",
                    h.textarea
                      .class(textareaClass, "min-h-64 font-mono text-xs")
                      .value(model.body)
                      .on("input", update("body")),
                  ),
                ErrorText(h, model.error),
                h.div
                  .class("flex justify-end gap-2")
                  .children(
                    Button(h, "ghost")
                      .on("click", PageItemMessage.ClickedCancelEdit())
                      .children("Cancel"),
                    h.button
                      .attr("type", "submit")
                      .class(buttonClass())
                      .disabled(busy)
                      .children("Save"),
                  ),
              ),
          ];
        }
        const versions = new Set(page.versions.map((version) => version.revision));
        return [
          page.body === ""
            ? h.p.class("text-sm text-muted-foreground").children("This page is empty.")
            : Markdown(h, page.body, { id: `page:${page.id}` }),
          page.backlinks.length > 0 &&
            h.p
              .class("text-xs text-muted-foreground")
              .children("Linked from ", page.backlinks.map((link) => link.path).join(", ")),
          h.section.class("flex flex-col gap-1").children(
            h.h4
              .class("text-xs font-medium text-muted-foreground")
              .children(`History · revision ${page.revision}`),
            h.ul.class("flex flex-col gap-1 text-sm").children(
              page.changes
                .slice()
                .reverse()
                .map((change) =>
                  h.li
                    .key(String(change.revision))
                    .class("flex items-start gap-2")
                    .children(
                      h.span
                        .class("w-28 shrink-0 text-muted-foreground")
                        .children(formatTime(change.at)),
                      h.span
                        .class("min-w-0 flex-1")
                        .children(
                          `${nameOf(agents, change.by)}: ${change.fields.map((field) => FIELD_LABELS[field] ?? field).join(", ")}`,
                          change.reason
                            ? h.span.class("text-muted-foreground").children(` · ${change.reason}`)
                            : null,
                          " ",
                          Unverified(h, change.trigger),
                        ),
                      // Each version is the page as it was before the next change.
                      versions.has(change.revision) && change.revision !== page.revision
                        ? Button(h, "ghost", "xs")
                            .disabled(busy)
                            .attr(
                              "title",
                              `Put the page back as it was at revision ${change.revision}`,
                            )
                            .on(
                              "click",
                              PageItemMessage.ClickedRevert({ revision: change.revision }),
                            )
                            .children(Icon(h, RotateCcw), "Restore")
                        : null,
                    ),
                ),
            ),
          ),
          h.div.class("flex flex-wrap justify-end gap-2").children(
            Button(h, "outline", "sm")
              .on(
                "click",
                PageItemMessage.ClickedEdit({
                  title: page.title,
                  summary: page.summary,
                  body: page.body,
                  revision: page.revision,
                }),
              )
              .children(Icon(h, Pencil), "Edit"),
            Button(h, "destructive", "sm")
              .disabled(busy)
              .on("click", PageItemMessage.ClickedDelete())
              .children(Icon(h, Trash2), model.confirm ? "Move to trash?" : "Delete"),
          ),
        ];
      },
    });
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Adding a page

const NewPageField = Schema.Literals(["path", "title", "summary", "body"]);

const NewPageMessage = UiSchema.TaggedEnum({
  UpdatedField: { field: NewPageField, value: Schema.String },
  SubmittedForm: {},
  SucceededCreatePage: {},
  FailedCreatePage: { error: Schema.String },
  ClickedCancel: {},
});

const NewPageEvents = UiSchema.TaggedEnum({ Added: {}, Cancelled: {} });

class CreatePage extends Command.Service<CreatePage>()("memory/CreatePage", {
  args: { path: Schema.String, title: Schema.String, summary: Schema.String, body: Schema.String },
  success: NewPageMessage,
  invalidates: () => [MemoryTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) => (draft) =>
        api.createPage(draft).pipe(
          Effect.match({
            onSuccess: () => NewPageMessage.SucceededCreatePage(),
            onFailure: (error) => NewPageMessage.FailedCreatePage({ error: error.message }),
          }),
        ),
    ),
  );
}

const NewPage = Html.component({
  name: "NewPage",
  model: Schema.Struct({
    path: Schema.String,
    title: Schema.String,
    summary: Schema.String,
    body: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: NewPageMessage,
  events: NewPageEvents,
}).make({
  init: () => ({ path: "", title: "", summary: "", body: "", error: null }),
  update: {
    UpdatedField: ($, { field, value }) =>
      field === "path"
        ? $.evolve({ path: value })
        : field === "title"
          ? $.evolve({ title: value })
          : field === "summary"
            ? $.evolve({ summary: value })
            : $.evolve({ body: value }),
    SubmittedForm: ($) => {
      const { path, title, summary, body } = $.model;
      return [path, title, summary].some((value) => value.trim() === "")
        ? $.model
        : $.evolve({ error: null }).run(CreatePage.make({ path, title, summary, body }));
    },
    SucceededCreatePage: ($) => $.emit(NewPageEvents.Added()),
    FailedCreatePage: ($, { error }) => $.evolve({ error }),
    ClickedCancel: ($) => $.emit(NewPageEvents.Cancelled()),
  },
  view: (h, model) => {
    const update =
      (field: typeof NewPageField.Type) =>
      ({ value }: { readonly value: string }) =>
        NewPageMessage.UpdatedField({ field, value });
    return h.form
      .class("flex flex-col gap-3 rounded-md border border-dashed p-3")
      .on("submit", NewPageMessage.SubmittedForm())
      .children(
        h.div
          .class("grid gap-3 sm:grid-cols-2")
          .children(
            h.label
              .class("flex flex-col gap-1.5 text-sm")
              .children(
                "Path",
                h.input
                  .attrs({ maxlength: "120", placeholder: "business/profile", required: "" })
                  .class(inputClass, "font-mono")
                  .value(model.path)
                  .on("input", update("path")),
              ),
            h.label
              .class("flex flex-col gap-1.5 text-sm")
              .children(
                "Title",
                h.input
                  .attrs({ maxlength: "100", placeholder: "Business profile", required: "" })
                  .class(inputClass)
                  .value(model.title)
                  .on("input", update("title")),
              ),
          ),
        h.label.class("flex flex-col gap-1.5 text-sm").children(
          "Summary",
          h.input
            .attrs({
              maxlength: "200",
              placeholder: "One line, so agents know when to read it",
              required: "",
            })
            .class(inputClass)
            .value(model.summary)
            .on("input", update("summary")),
        ),
        h.label
          .class("flex flex-col gap-1.5 text-sm")
          .children(
            "Content",
            h.textarea
              .attrs({ placeholder: "Markdown. Link other pages with [[path]]." })
              .class(textareaClass, "min-h-40 font-mono text-xs")
              .value(model.body)
              .on("input", update("body")),
          ),
        ErrorText(h, model.error),
        h.div
          .class("flex justify-end gap-2")
          .children(
            Button(h, "ghost").on("click", NewPageMessage.ClickedCancel()).children("Cancel"),
            h.button
              .attr("type", "submit")
              .class(buttonClass())
              .disabled(h.isRunning(CreatePage))
              .children("Add page"),
          ),
      );
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// The panel

const MemoryPanelMessage = UiSchema.TaggedEnum({
  Ticked: {},
  UpdatedFact: { value: Schema.String },
  SubmittedFact: {},
  SucceededAddFact: {},
  ClickedRemoveFact: { id: Schema.String },
  ClickedRestorePage: { id: Schema.String },
  ClickedPurgePage: { id: Schema.String },
  FailedChangeMemory: { error: Schema.String },
  ClickedNewPage: {},
  AddedPage: {},
  CancelledNewPage: {},
  FailedPageItem: { error: Schema.String },
  RequestedCloseSheet: {},
  SettledSheet: {},
});

export const MemoryPanelEvents = UiSchema.TaggedEnum({ RequestedClose: {}, Settled: {} });

class AddFact extends Command.Service<AddFact>()("memory/AddFact", {
  args: { text: Schema.String },
  success: MemoryPanelMessage,
  invalidates: () => [MemoryTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ text }) =>
          api.addFact(text).pipe(
            Effect.match({
              onSuccess: () => MemoryPanelMessage.SucceededAddFact(),
              onFailure: (error) => MemoryPanelMessage.FailedChangeMemory({ error: error.message }),
            }),
          ),
    ),
  );
}

const MemoryChange = Schema.Literals(["removeFact", "restorePage", "purgePage"]);

/** Forgets a fact, restores a page from the trash, or removes one for good. */
class ChangeMemory extends Command.Service<ChangeMemory>()("memory/ChangeMemory", {
  args: { id: Schema.String, change: MemoryChange },
  success: Schema.Union([MemoryPanelMessage, Component.Noop]),
  invalidates: () => [MemoryTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id, change }) =>
          (change === "removeFact"
            ? api.removeFact(id)
            : change === "restorePage"
              ? api.restorePage(id)
              : api.removePage(id, true)
          ).pipe(
            Effect.match({
              onSuccess: () => Component.noop,
              onFailure: (error) => MemoryPanelMessage.FailedChangeMemory({ error: error.message }),
            }),
          ),
    ),
  );
}

/** Fetches memory again, so what agents learn shows up without reopening the panel. */
class RefreshMemory extends Command.Service<RefreshMemory>()("memory/RefreshMemory", {
  invalidates: () => [MemoryTag],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

const FactList = <M>(
  h: Html.H<M>,
  facts: ReadonlyArray<Fact>,
  agents: ReadonlyArray<AgentSummary>,
  remove: (id: string) => M,
) =>
  h.ul.class("flex flex-col divide-y rounded-md border").children(
    facts.map((fact) =>
      h.li
        .key(fact.id)
        .class("group flex items-start gap-2 px-3 py-2 text-sm")
        .children(
          h.span
            .class("min-w-0 flex-1")
            .children(
              fact.text,
              h.span
                .class("block text-xs text-muted-foreground")
                .children(
                  fact.owner === "team" ? "" : `Only ${nameOf(agents, fact.owner)} · `,
                  `${nameOf(agents, fact.by)} · ${formatTime(fact.at)} `,
                  Unverified(h, fact.trigger),
                ),
            ),
          Button(h, "ghost", "icon-xs")
            .attr("aria-label", `Forget: ${fact.text}`)
            .class("opacity-60 group-hover:opacity-100")
            .on("click", remove(fact.id))
            .children(Icon(h, X)),
        ),
    ),
  );

/**
 * What the team has learned: facts every agent's prompt carries, pages agents read and build on, and deleted pages
 * waiting in the trash. Agents change memory on their own; the person sees who changed what, and why.
 */
export const MemoryPanelNoDeps = Html.component({
  name: "MemoryPanel",
  props: Schema.Struct({ agents: Schema.Array(AgentSummary), open: Schema.Boolean }),
  model: Schema.Struct({
    fact: Schema.String,
    adding: Schema.Boolean,
    confirmPurge: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: MemoryPanelMessage,
  events: MemoryPanelEvents,
  queries: { memory: { query: ListMemory, args: () => ({}) } },
  restore: false,
}).make({
  init: () => ({ fact: "", adding: false, confirmPurge: null, error: null }),
  update: {
    Ticked: ($) => $.run(RefreshMemory.make()),
    UpdatedFact: ($, { value }) => $.evolve({ fact: value }),
    SubmittedFact: ($) =>
      $.model.fact.trim() === ""
        ? $.model
        : $.evolve({ error: null }).run(AddFact.make({ text: $.model.fact })),
    SucceededAddFact: ($) => $.evolve({ fact: "" }),
    ClickedRemoveFact: ($, { id }) => $.run(ChangeMemory.make({ id, change: "removeFact" })),
    ClickedRestorePage: ($, { id }) => $.run(ChangeMemory.make({ id, change: "restorePage" })),
    ClickedPurgePage: ($, { id }) =>
      $.model.confirmPurge === id
        ? $.evolve({ confirmPurge: null }).run(ChangeMemory.make({ id, change: "purgePage" }))
        : $.evolve({ confirmPurge: id }),
    FailedChangeMemory: ($, { error }) => $.evolve({ error }),
    ClickedNewPage: ($) => $.evolve({ adding: true }),
    AddedPage: ($) => $.evolve({ adding: false }),
    CancelledNewPage: ($) => $.evolve({ adding: false }),
    FailedPageItem: ($, { error }) => $.evolve({ error }),
    RequestedCloseSheet: ($) => $.emit(MemoryPanelEvents.RequestedClose()),
    SettledSheet: ($) => $.emit(MemoryPanelEvents.Settled()),
  },
  subscriptions: () => [
    Subscription.make("refresh", null, () =>
      Stream.tick("5 seconds").pipe(
        Stream.drop(1),
        Stream.map(() => MemoryPanelMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { agents } = h.props;
    const result = h.queries.memory;
    const memory = AsyncResult.isSuccess(result) ? result.value : undefined;
    const teamFacts = memory?.facts.filter((fact) => fact.owner === "team") ?? [];
    const agentFacts = memory?.facts.filter((fact) => fact.owner !== "team") ?? [];
    const heading = (title: string, description: string) =>
      h.div
        .class("flex flex-col gap-0.5")
        .children(
          h.h3.class("text-sm font-medium").children(title),
          h.p.class("text-xs text-muted-foreground").children(description),
        );
    return Sheet(h, {
      title: ["Memory"],
      description:
        "What your team has learned. Agents add to it and build on each other's work as they go; you can correct anything here.",
      open: h.props.open,
      onClose: MemoryPanelMessage.RequestedCloseSheet(),
      onClosed: MemoryPanelMessage.SettledSheet(),
      children: [
        h.div.class("flex flex-col gap-6").children(
          ErrorText(
            h,
            model.error ?? (AsyncResult.isFailure(result) ? "Memory couldn't be loaded." : null),
          ),
          h.section.class("flex flex-col gap-2").children(
            heading(
              "Facts",
              "Short things every agent keeps in mind, such as preferences, decisions, and names.",
            ),
            memory !== undefined &&
              teamFacts.length === 0 &&
              DashedNote(h, "No facts yet. Agents save them as they learn, or add one here."),
            teamFacts.length > 0 &&
              FactList(h, teamFacts, agents, (id) => MemoryPanelMessage.ClickedRemoveFact({ id })),
            h.form
              .class("flex gap-2")
              .on("submit", MemoryPanelMessage.SubmittedFact())
              .children(
                h.input
                  .attrs({ maxlength: "500", placeholder: "Invoices are due in 30 days" })
                  .class(inputClass)
                  .value(model.fact)
                  .on("input", ({ value }) => MemoryPanelMessage.UpdatedFact({ value })),
                h.button
                  .attr("type", "submit")
                  .class(buttonClass("outline"))
                  .disabled(h.isRunning(AddFact))
                  .children(Icon(h, Plus), "Add"),
              ),
            agentFacts.length > 0 &&
              h.div.class("flex flex-col gap-2 pt-2").children(
                h.h4
                  .class("text-xs font-medium text-muted-foreground")
                  .children("Kept by one agent for itself"),
                FactList(h, agentFacts, agents, (id) =>
                  MemoryPanelMessage.ClickedRemoveFact({ id }),
                ),
              ),
          ),
          h.section.class("flex flex-col gap-2").children(
            heading(
              "Pages",
              "Documents the team builds on, such as a business profile, customer avatars, or templates. Each keeps its history, so any change can be undone.",
            ),
            memory?.pages.length === 0 &&
              !model.adding &&
              DashedNote(h, "No pages yet. Ask an agent to write one down, or add one here."),
            (memory?.pages ?? []).map((info) =>
              PageItem(h, {
                key: info.id,
                props: { info, agents },
                onEmit: { Failed: ({ error }) => MemoryPanelMessage.FailedPageItem({ error }) },
              }),
            ),
            model.adding
              ? NewPage(h, {
                  onEmit: {
                    Added: () => MemoryPanelMessage.AddedPage(),
                    Cancelled: () => MemoryPanelMessage.CancelledNewPage(),
                  },
                })
              : Button(h, "outline")
                  .class("self-start")
                  .on("click", MemoryPanelMessage.ClickedNewPage())
                  .children(Icon(h, Plus), "New page"),
          ),
          (memory?.trash.length ?? 0) > 0 &&
            h.section.class("flex flex-col gap-2").children(
              heading("Trash", "Deleted pages. Restore one, or remove it for good."),
              h.ul.class("flex flex-col divide-y rounded-md border").children(
                (memory?.trash ?? []).map((info) =>
                  h.li
                    .key(info.id)
                    .class("flex items-center gap-2 px-3 py-2 text-sm")
                    .children(
                      h.span
                        .class("min-w-0 flex-1")
                        .children(
                          h.span.class("font-medium").children(info.title),
                          h.span
                            .class("ml-2 font-mono text-xs text-muted-foreground")
                            .children(info.path),
                          h.span
                            .class("block text-xs text-muted-foreground")
                            .children(
                              `Deleted by ${nameOf(agents, info.deletedBy ?? "person")}` +
                                (info.deletedAt ? ` · ${formatTime(info.deletedAt)}` : ""),
                            ),
                        ),
                      Button(h, "outline", "sm")
                        .on("click", MemoryPanelMessage.ClickedRestorePage({ id: info.id }))
                        .children(Icon(h, ArchiveRestore), "Restore"),
                      Button(h, "destructive", "sm")
                        .on("click", MemoryPanelMessage.ClickedPurgePage({ id: info.id }))
                        .children(
                          Icon(h, Trash2),
                          model.confirmPurge === info.id ? "Remove for good?" : "Remove",
                        ),
                    ),
                ),
              ),
            ),
        ),
      ],
    });
  },
});

export const MemoryPanel = MemoryPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      AddFact.layer,
      ChangeMemory.layer,
      RefreshMemory.layer,
      CreatePage.layer,
      SavePage.layer,
      ChangePage.layer,
      ListMemory.layer,
      GetPage.layer,
    ).pipe(Layer.provide(Api.layer)),
  ),
);
