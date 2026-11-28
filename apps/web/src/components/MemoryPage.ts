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
import { Command, Component, Router, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  ArchiveRestore,
  ArrowLeft,
  Brain,
  FileText,
  Lightbulb,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide";
import { AppRoute, memoryRoute, MemoryView } from "../routes.ts";
import { Markdown } from "./Markdown.ts";
import {
  Button,
  buttonClass,
  DashedNote,
  Empty,
  ErrorText,
  Icon,
  inputClass,
  listRowClass,
  SectionLabel,
  textareaClass,
  TopBar,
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

/** On a narrow page, the way back from a detail to the list. */
const BackLink = <M>(h: Html.H<M>) =>
  h.a
    .attr("href", AppRoute.print(memoryRoute()))
    .class(buttonClass("ghost", "sm"), "-ml-2 self-start @3xl:hidden")
    .children(Icon(h, ArrowLeft), "Memory");

const DetailHeader = <M>(h: Html.H<M>, title: string, description: string) =>
  h.header
    .class("flex flex-col gap-1")
    .children(
      BackLink(h),
      h.h1.class("text-xl font-semibold tracking-tight").children(title),
      h.p.class("text-sm text-muted-foreground text-pretty").children(description),
    );

const PageLink = <M>(h: Html.H<M>, id: string, path: string) =>
  h.a
    .key(id)
    .attr("href", AppRoute.print(memoryRoute({ page: id })))
    .class("font-mono text-xs text-foreground underline-offset-4 hover:underline")
    .children(path);

// ---------------------------------------------------------------------------------------------------------------------
// One page

const DraftField = Schema.Literals(["title", "summary", "body"]);

const PageDetailMessage = UiSchema.TaggedEnum({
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
  SucceededRemovePage: {},
  FailedChangePage: { error: Schema.String },
});

const PageDetailEvents = UiSchema.TaggedEnum({ Removed: {} });

/** Saves an edit made on top of `revision`; a page someone changed since is refused. */
class SavePage extends Command.Service<SavePage>()("memory/SavePage", {
  args: {
    id: Schema.String,
    revision: Schema.Number,
    title: Schema.String,
    summary: Schema.String,
    body: Schema.String,
  },
  success: PageDetailMessage,
  invalidates: () => [MemoryTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id, ...changes }) =>
          api.updatePage(id, changes).pipe(
            Effect.match({
              onSuccess: () => PageDetailMessage.SucceededSavePage(),
              onFailure: (error) => PageDetailMessage.FailedSavePage({ error: error.message }),
            }),
          ),
    ),
  );
}

/** Moves a page to the trash, or puts it back as it was at an earlier revision. */
class ChangePage extends Command.Service<ChangePage>()("memory/ChangePage", {
  args: { id: Schema.String, revert: Schema.NullOr(Schema.Number) },
  success: Schema.Union([PageDetailMessage, Component.Noop]),
  invalidates: () => [MemoryTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id, revert }) =>
          revert === null
            ? api.removePage(id, false).pipe(
                Effect.match({
                  onSuccess: () => PageDetailMessage.SucceededRemovePage(),
                  onFailure: (error) =>
                    PageDetailMessage.FailedChangePage({ error: error.message }),
                }),
              )
            : api.revertPage(id, revert).pipe(
                Effect.match({
                  onSuccess: () => Component.noop,
                  onFailure: (error) =>
                    PageDetailMessage.FailedChangePage({ error: error.message }),
                }),
              ),
    ),
  );
}

/** A memory page in full: its content, or the form that edits it, with its links and history beside it. */
const PageDetail = Html.component({
  name: "PageDetail",
  props: Schema.Struct({
    info: PageInfo,
    pages: Schema.Array(PageInfo),
    agents: Schema.Array(AgentSummary),
  }),
  model: Schema.Struct({
    editing: Schema.Boolean,
    revision: Schema.Number,
    title: Schema.String,
    summary: Schema.String,
    body: Schema.String,
    confirm: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: PageDetailMessage,
  events: PageDetailEvents,
  queries: { full: { query: GetPage, args: ({ props }) => ({ id: props.info.id }) } },
}).make({
  init: () => ({
    editing: false,
    revision: 0,
    title: "",
    summary: "",
    body: "",
    confirm: false,
    error: null,
  }),
  update: {
    ClickedEdit: ($, { title, summary, body, revision }) =>
      $.evolve({ editing: true, title, summary, body, revision, confirm: false, error: null }),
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
        ? $.evolve({ error: null }).run(ChangePage.make({ id: $.props.info.id, revert: null }))
        : $.evolve({ confirm: true }),
    ClickedRevert: ($, { revision }) =>
      $.evolve({ error: null }).run(ChangePage.make({ id: $.props.info.id, revert: revision })),
    SucceededRemovePage: ($) => $.emit(PageDetailEvents.Removed()),
    FailedChangePage: ($, { error }) => $.evolve({ confirm: false, error }),
  },
  view: (h, model) => {
    const { info, pages, agents } = h.props;
    const full = h.queries.full;
    const page = AsyncResult.isSuccess(full) ? full.value : undefined;
    const busy = h.isRunning(SavePage) || h.isRunning(ChangePage);
    const update =
      (field: typeof DraftField.Type) =>
      ({ value }: { readonly value: string }) =>
        PageDetailMessage.UpdatedDraft({ field, value });
    const linked = info.links.flatMap((path) => {
      const target = pages.find((item) => item.path === path);
      return target === undefined ? [] : [target];
    });

    const header = h.header.class("flex flex-col gap-2").children(
      BackLink(h),
      h.div.class("flex flex-wrap items-start gap-3").children(
        h.div
          .class("flex min-w-0 flex-1 flex-col gap-1")
          .children(
            h.span.class("font-mono text-xs text-muted-foreground").children(info.path),
            h.h1.class("text-xl font-semibold tracking-tight text-balance").children(info.title),
            h.p.class("text-sm text-muted-foreground text-pretty").children(info.summary),
          ),
        page !== undefined &&
          !model.editing &&
          h.div.class("flex shrink-0 gap-2").children(
            Button(h, "outline", "sm")
              .on(
                "click",
                PageDetailMessage.ClickedEdit({
                  title: page.title,
                  summary: page.summary,
                  body: page.body,
                  revision: page.revision,
                }),
              )
              .children(Icon(h, Pencil), "Edit"),
            Button(h, "destructive", "sm")
              .disabled(busy)
              .on("click", PageDetailMessage.ClickedDelete())
              .children(Icon(h, Trash2), model.confirm ? "Move to trash?" : "Delete"),
          ),
      ),
      ErrorText(h, model.error),
    );

    const body =
      page === undefined
        ? AsyncResult.isFailure(full)
          ? ErrorText(h, "This page couldn't be loaded.")
          : h.p.class("text-sm text-muted-foreground").children("Loading…")
        : model.editing
          ? h.form
              .class("flex flex-col gap-4")
              .on("submit", PageDetailMessage.SubmittedEdit())
              .children(
                h.div
                  .class("grid gap-4 sm:grid-cols-2")
                  .children(
                    h.label
                      .class("flex flex-col gap-1.5 text-sm font-medium")
                      .children(
                        "Title",
                        h.input
                          .attrs({ maxlength: "100", required: "" })
                          .class(inputClass, "font-normal")
                          .value(model.title)
                          .on("input", update("title")),
                      ),
                    h.label
                      .class("flex flex-col gap-1.5 text-sm font-medium")
                      .children(
                        "Summary",
                        h.input
                          .attrs({ maxlength: "200", required: "" })
                          .class(inputClass, "font-normal")
                          .value(model.summary)
                          .on("input", update("summary")),
                      ),
                  ),
                h.label
                  .class("flex flex-col gap-1.5 text-sm font-medium")
                  .children(
                    "Content",
                    h.textarea
                      .attrs({ placeholder: "Markdown. Link other pages with [[path]]." })
                      .class(textareaClass, "min-h-[60svh] font-mono text-xs font-normal")
                      .value(model.body)
                      .on("input", update("body")),
                  ),
                h.div
                  .class("flex justify-end gap-2")
                  .children(
                    Button(h, "ghost")
                      .on("click", PageDetailMessage.ClickedCancelEdit())
                      .children("Cancel"),
                    h.button
                      .attr("type", "submit")
                      .class(buttonClass())
                      .disabled(busy)
                      .children("Save"),
                  ),
              )
          : page.body === ""
            ? DashedNote(h, "This page is empty.")
            : h.div
                .class("rounded-xl border bg-card/40 px-6 py-5")
                .children(Markdown(h, page.body, { id: `page:${page.id}` }));

    const versions = new Set(page?.versions.map((version) => version.revision) ?? []);
    const rail = h.aside
      .class("flex flex-col gap-6 @5xl:sticky @5xl:top-6 @5xl:self-start")
      .children(
        h.dl
          .class("flex flex-col gap-4 rounded-xl border bg-card/40 p-4 text-sm")
          .children(
            h.div
              .class("flex flex-col gap-1")
              .children(
                h.dt.class("text-xs text-muted-foreground").children("Last changed"),
                h.dd
                  .class("flex flex-wrap items-center gap-2")
                  .children(
                    `${nameOf(agents, info.updatedBy)} · ${formatTime(info.updatedAt)}`,
                    Unverified(h, info.trigger),
                  ),
              ),
            h.div
              .class("flex flex-col gap-1")
              .children(
                h.dt.class("text-xs text-muted-foreground").children("Revision"),
                h.dd.class("font-mono text-xs").children(String(info.revision)),
              ),
            linked.length > 0 &&
              h.div
                .class("flex flex-col gap-1")
                .children(
                  h.dt.class("text-xs text-muted-foreground").children("Links to"),
                  h.dd
                    .class("flex flex-col items-start gap-1")
                    .children(linked.map((target) => PageLink(h, target.id, target.path))),
                ),
            page !== undefined &&
              page.backlinks.length > 0 &&
              h.div
                .class("flex flex-col gap-1")
                .children(
                  h.dt.class("text-xs text-muted-foreground").children("Linked from"),
                  h.dd
                    .class("flex flex-col items-start gap-1")
                    .children(page.backlinks.map((link) => PageLink(h, link.id, link.path))),
                ),
          ),
        page !== undefined &&
          h.section.class("flex flex-col gap-3").children(
            SectionLabel(h, "History"),
            h.ol.class("flex flex-col gap-3 border-l pl-4 text-xs").children(
              page.changes
                .slice()
                .reverse()
                .map((change) =>
                  h.li
                    .key(String(change.revision))
                    .class(
                      "relative flex flex-col gap-0.5 before:absolute before:top-1 before:-left-[1.3rem] before:size-2 before:rounded-full before:border before:bg-background",
                    )
                    .children(
                      h.span
                        .class("flex flex-wrap items-center gap-1.5 text-foreground")
                        .children(
                          `${nameOf(agents, change.by)}: ${change.fields.map((field) => FIELD_LABELS[field] ?? field).join(", ")}`,
                          Unverified(h, change.trigger),
                        ),
                      change.reason !== undefined &&
                        h.span.class("text-muted-foreground").children(change.reason),
                      h.span.class("flex items-center gap-2 text-muted-foreground/70").children(
                        `r${change.revision} · ${formatTime(change.at)}`,
                        // Each version is the page as it was before the next change.
                        versions.has(change.revision) &&
                          change.revision !== page.revision &&
                          Button(h, "ghost", "xs")
                            .class("-my-1 ml-auto")
                            .disabled(busy)
                            .attr(
                              "title",
                              `Put the page back as it was at revision ${change.revision}`,
                            )
                            .on(
                              "click",
                              PageDetailMessage.ClickedRevert({ revision: change.revision }),
                            )
                            .children(Icon(h, RotateCcw), "Restore"),
                      ),
                    ),
                ),
            ),
          ),
      );

    return h.article
      .class("mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-6")
      .children(
        header,
        h.div
          .class("grid gap-8 @5xl:grid-cols-[minmax(0,1fr)_16rem]")
          .children(h.div.class("flex min-w-0 flex-col gap-4").children(body), rail),
      );
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Adding a page

const NewPageField = Schema.Literals(["path", "title", "summary", "body"]);

const NewPageMessage = UiSchema.TaggedEnum({
  UpdatedField: { field: NewPageField, value: Schema.String },
  SubmittedForm: {},
  SucceededCreatePage: { id: Schema.String },
  FailedCreatePage: { error: Schema.String },
  ClickedCancel: {},
});

const NewPageEvents = UiSchema.TaggedEnum({ Added: { id: Schema.String }, Cancelled: {} });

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
            onSuccess: (page) => NewPageMessage.SucceededCreatePage({ id: page.id }),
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
    SucceededCreatePage: ($, { id }) => $.emit(NewPageEvents.Added({ id })),
    FailedCreatePage: ($, { error }) => $.evolve({ error }),
    ClickedCancel: ($) => $.emit(NewPageEvents.Cancelled()),
  },
  view: (h, model) => {
    const update =
      (field: typeof NewPageField.Type) =>
      ({ value }: { readonly value: string }) =>
        NewPageMessage.UpdatedField({ field, value });
    return h.form
      .class("mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-6")
      .on("submit", NewPageMessage.SubmittedForm())
      .children(
        h.a
          .attr("href", AppRoute.print(memoryRoute()))
          .class(buttonClass("ghost", "sm"), "-ml-2 self-start @3xl:hidden")
          .on("click", NewPageMessage.ClickedCancel())
          .children(Icon(h, ArrowLeft), "Memory"),
        h.div
          .class("flex flex-col gap-1")
          .children(
            h.h1.class("text-xl font-semibold tracking-tight").children("New page"),
            h.p
              .class("text-sm text-muted-foreground")
              .children("A document the team builds on. The summary tells agents when to read it."),
          ),
        h.div
          .class("grid gap-4 sm:grid-cols-2")
          .children(
            h.label
              .class("flex flex-col gap-1.5 text-sm font-medium")
              .children(
                "Path",
                h.input
                  .attrs({ maxlength: "120", placeholder: "business/profile", required: "" })
                  .class(inputClass, "font-mono font-normal")
                  .value(model.path)
                  .on("input", update("path")),
              ),
            h.label
              .class("flex flex-col gap-1.5 text-sm font-medium")
              .children(
                "Title",
                h.input
                  .attrs({ maxlength: "100", placeholder: "Business profile", required: "" })
                  .class(inputClass, "font-normal")
                  .value(model.title)
                  .on("input", update("title")),
              ),
          ),
        h.label.class("flex flex-col gap-1.5 text-sm font-medium").children(
          "Summary",
          h.input
            .attrs({
              maxlength: "200",
              placeholder: "One line, so agents know when to read it",
              required: "",
            })
            .class(inputClass, "font-normal")
            .value(model.summary)
            .on("input", update("summary")),
        ),
        h.label
          .class("flex flex-col gap-1.5 text-sm font-medium")
          .children(
            "Content",
            h.textarea
              .attrs({ placeholder: "Markdown. Link other pages with [[path]]." })
              .class(textareaClass, "min-h-80 font-mono text-xs font-normal")
              .value(model.body)
              .on("input", update("body")),
          ),
        ErrorText(h, model.error),
        h.div
          .class("flex justify-end gap-2 border-t pt-4")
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
// The page

const MemoryPageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  ClickedSidebarToggle: {},
  UpdatedFilter: { value: Schema.String },
  UpdatedFact: { value: Schema.String },
  SubmittedFact: {},
  SucceededAddFact: {},
  ClickedRemoveFact: { id: Schema.String },
  ClickedRestorePage: { id: Schema.String },
  SucceededRestorePage: { id: Schema.String },
  ClickedPurgePage: { id: Schema.String },
  FailedChangeMemory: { error: Schema.String },
  ClickedListItem: {},
  ClickedNewPage: {},
  AddedNewPage: { id: Schema.String },
  CancelledNewPage: {},
  RemovedPageDetail: {},
});

export const MemoryPageEvents = UiSchema.TaggedEnum({ RequestedToggleSidebar: {} });

class AddFact extends Command.Service<AddFact>()("memory/AddFact", {
  args: { text: Schema.String },
  success: MemoryPageMessage,
  invalidates: () => [MemoryTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ text }) =>
          api.addFact(text).pipe(
            Effect.match({
              onSuccess: () => MemoryPageMessage.SucceededAddFact(),
              onFailure: (error) => MemoryPageMessage.FailedChangeMemory({ error: error.message }),
            }),
          ),
    ),
  );
}

const MemoryChange = Schema.Literals(["removeFact", "restorePage", "purgePage"]);

/** Forgets a fact, restores a page from the trash, or removes one for good. */
class ChangeMemory extends Command.Service<ChangeMemory>()("memory/ChangeMemory", {
  args: { id: Schema.String, change: MemoryChange },
  success: Schema.Union([MemoryPageMessage, Component.Noop]),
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
              onSuccess: () =>
                change === "restorePage"
                  ? MemoryPageMessage.SucceededRestorePage({ id })
                  : Component.noop,
              onFailure: (error) => MemoryPageMessage.FailedChangeMemory({ error: error.message }),
            }),
          ),
    ),
  );
}

/** Fetches memory again, so what agents learn shows up while the page is open. */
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
  h.ul.class("flex flex-col divide-y rounded-xl border bg-card/40").children(
    facts.map((fact) =>
      h.li
        .key(fact.id)
        .class("group flex items-start gap-3 px-4 py-3 text-sm")
        .children(
          h.span
            .class("min-w-0 flex-1")
            .children(
              fact.text,
              h.span
                .class("mt-0.5 block text-xs text-muted-foreground")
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
 * waiting in the trash, in a list with the one the route picks beside it. Agents change memory on their own; the
 * person sees who changed what, and why. A narrow page shows one at a time.
 */
export const MemoryPageNoDeps = Html.component({
  name: "MemoryPage",
  props: Schema.Struct({
    agents: Schema.Array(AgentSummary),
    page: Schema.NullOr(Schema.String),
    view: Schema.NullOr(MemoryView),
  }),
  model: Schema.Struct({
    filter: Schema.String,
    fact: Schema.String,
    adding: Schema.Boolean,
    confirmPurge: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: MemoryPageMessage,
  events: MemoryPageEvents,
  queries: { memory: { query: ListMemory, args: () => ({}) } },
}).make({
  init: () => ({ filter: "", fact: "", adding: false, confirmPurge: null, error: null }),
  update: {
    Ticked: ($) => $.run(RefreshMemory.make()),
    ClickedSidebarToggle: ($) => $.emit(MemoryPageEvents.RequestedToggleSidebar()),
    UpdatedFilter: ($, { value }) => $.evolve({ filter: value }),
    UpdatedFact: ($, { value }) => $.evolve({ fact: value }),
    SubmittedFact: ($) =>
      $.model.fact.trim() === ""
        ? $.model
        : $.evolve({ error: null }).run(AddFact.make({ text: $.model.fact })),
    SucceededAddFact: ($) => $.evolve({ fact: "" }),
    ClickedRemoveFact: ($, { id }) =>
      $.evolve({ error: null }).run(ChangeMemory.make({ id, change: "removeFact" })),
    ClickedRestorePage: ($, { id }) =>
      $.evolve({ error: null }).run(ChangeMemory.make({ id, change: "restorePage" })),
    SucceededRestorePage: ($, { id }) =>
      $.run(Router.push(AppRoute, memoryRoute({ page: id })).pipe(Command.asNoop)),
    ClickedPurgePage: ($, { id }) =>
      $.model.confirmPurge === id
        ? $.evolve({ confirmPurge: null, error: null }).run(
            ChangeMemory.make({ id, change: "purgePage" }),
          )
        : $.evolve({ confirmPurge: id }),
    FailedChangeMemory: ($, { error }) => $.evolve({ error }),
    ClickedListItem: ($) => $.evolve({ adding: false, error: null }),
    ClickedNewPage: ($) => $.evolve({ adding: true, error: null }),
    AddedNewPage: ($, { id }) =>
      $.evolve({ adding: false }).run(
        Router.push(AppRoute, memoryRoute({ page: id })).pipe(Command.asNoop),
      ),
    CancelledNewPage: ($) => $.evolve({ adding: false }),
    RemovedPageDetail: ($) => $.run(Router.replace(AppRoute, memoryRoute()).pipe(Command.asNoop)),
  },
  subscriptions: () => [
    Subscription.make("refresh", null, () =>
      Stream.tick("5 seconds").pipe(
        Stream.drop(1),
        Stream.map(() => MemoryPageMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { agents, page: pageId, view } = h.props;
    const result = h.queries.memory;
    const memory = AsyncResult.isSuccess(result) ? result.value : undefined;
    const pages = memory?.pages ?? [];
    const trash = memory?.trash ?? [];
    const teamFacts = memory?.facts.filter((fact) => fact.owner === "team") ?? [];
    const agentFacts = memory?.facts.filter((fact) => fact.owner !== "team") ?? [];
    const query = model.filter.trim().toLowerCase();
    const matching = pages
      .filter(
        (info) =>
          query === "" ||
          info.title.toLowerCase().includes(query) ||
          info.path.toLowerCase().includes(query) ||
          info.summary.toLowerCase().includes(query),
      )
      .slice()
      .sort((a, b) => a.path.localeCompare(b.path));
    const current = pages.find((info) => info.id === pageId);
    // Without a pick, a wide page shows the facts; a narrow one shows the list.
    const shown: "new" | "page" | "trash" | "facts" = model.adding
      ? "new"
      : pageId !== null
        ? "page"
        : view === "trash"
          ? "trash"
          : "facts";
    const showingDetail = model.adding || pageId !== null || view !== null;
    const currentIf = (which: typeof shown) => (shown === which ? "page" : undefined);

    const navItem = (which: "facts" | "trash", icon: typeof Brain, label: string, count: number) =>
      h.a
        .attrs({
          href: AppRoute.print(memoryRoute({ view: which })),
          "aria-current": currentIf(which),
        })
        .class(listRowClass, "flex-row items-center gap-2.5 py-2 text-sm")
        .on("click", MemoryPageMessage.ClickedListItem())
        .children(
          Icon(h, icon, "size-4 text-muted-foreground"),
          h.span.class("flex-1").children(label),
          h.span
            .class("font-mono text-[0.6875rem] text-muted-foreground tabular-nums")
            .children(String(count)),
        );

    const list = h.div.class("flex flex-col gap-3 p-2").children(
      h.div
        .class("flex flex-col gap-0.5")
        .children(
          navItem("facts", Lightbulb, "Facts", memory?.facts.length ?? 0),
          trash.length > 0 && navItem("trash", Trash2, "Trash", trash.length),
        ),
      h.section.class("flex flex-col gap-1").children(
        h.div
          .class("flex items-center gap-2 px-3 pt-2")
          .children(
            SectionLabel(h, "Pages"),
            h.span
              .class("font-mono text-[0.6875rem] text-muted-foreground/70 tabular-nums")
              .children(String(pages.length)),
          ),
        pages.length > 4 &&
          h.label.class("relative mx-1 my-1 flex items-center").children(
            Icon(h, Search, "pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"),
            h.input
              .attrs({
                type: "search",
                placeholder: "Filter pages",
                "aria-label": "Filter pages",
              })
              .class(inputClass, "pl-8")
              .value(model.filter)
              .on("input", ({ value }) => MemoryPageMessage.UpdatedFilter({ value })),
          ),
        AsyncResult.isFailure(result) && ErrorText(h, "Memory couldn't be loaded.", "px-3"),
        memory === undefined &&
          !AsyncResult.isFailure(result) &&
          h.p.class("px-3 text-sm text-muted-foreground").children("Loading…"),
        memory !== undefined &&
          pages.length === 0 &&
          h.p
            .class("px-3 text-sm text-muted-foreground")
            .children("No pages yet. Ask an agent to write one down, or add one."),
        pages.length > 0 &&
          matching.length === 0 &&
          h.p.class("px-3 text-sm text-muted-foreground").children("No pages match."),
        h.ul.class("flex flex-col gap-0.5").children(
          matching.map((info) =>
            h.li.key(info.id).children(
              h.a
                .attrs({
                  href: AppRoute.print(memoryRoute({ page: info.id })),
                  "aria-current": shown === "page" && info.id === pageId ? "page" : undefined,
                })
                .class(listRowClass)
                .on("click", MemoryPageMessage.ClickedListItem())
                .children(
                  h.span
                    .class("flex items-center gap-2")
                    .children(
                      Icon(h, FileText, "size-3.5 shrink-0 text-muted-foreground"),
                      h.span
                        .class("min-w-0 flex-1 truncate text-sm font-medium")
                        .children(info.title),
                      Unverified(h, info.trigger),
                    ),
                  h.span
                    .class("truncate pl-5.5 font-mono text-[0.6875rem] text-muted-foreground")
                    .children(info.path),
                  h.span
                    .class("line-clamp-2 pl-5.5 text-xs text-muted-foreground")
                    .children(info.summary),
                ),
            ),
          ),
        ),
      ),
    );

    const factsView = h.div
      .class("mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6")
      .children(
        DetailHeader(
          h,
          "Facts",
          "Short things every agent keeps in mind, such as preferences, decisions, and names. Agents save them as they learn; you can correct or forget any of them.",
        ),
        ErrorText(h, model.error),
        h.form
          .class("flex gap-2")
          .on("submit", MemoryPageMessage.SubmittedFact())
          .children(
            h.input
              .attrs({
                maxlength: "500",
                placeholder: "Invoices are due in 30 days",
                "aria-label": "New fact",
              })
              .class(inputClass)
              .value(model.fact)
              .on("input", ({ value }) => MemoryPageMessage.UpdatedFact({ value })),
            h.button
              .attr("type", "submit")
              .class(buttonClass("outline"))
              .disabled(h.isRunning(AddFact) || model.fact.trim() === "")
              .children(Icon(h, Plus), "Add"),
          ),
        h.section
          .class("flex flex-col gap-2")
          .children(
            SectionLabel(h, `For the whole team · ${teamFacts.length}`),
            memory !== undefined && teamFacts.length === 0
              ? DashedNote(h, "No facts yet. Agents save them as they learn, or add one above.")
              : FactList(h, teamFacts, agents, (id) => MemoryPageMessage.ClickedRemoveFact({ id })),
          ),
        agentFacts.length > 0 &&
          h.section.class("flex flex-col gap-2").children(
            SectionLabel(h, `Kept by one agent for itself · ${agentFacts.length}`),
            FactList(h, agentFacts, agents, (id) => MemoryPageMessage.ClickedRemoveFact({ id })),
          ),
      );

    const trashView = h.div
      .class("mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6")
      .children(
        DetailHeader(h, "Trash", "Deleted pages. Restore one, or remove it for good."),
        ErrorText(h, model.error),
        trash.length === 0
          ? DashedNote(h, "The trash is empty.")
          : h.ul.class("flex flex-col divide-y rounded-xl border bg-card/40").children(
              trash.map((info) =>
                h.li
                  .key(info.id)
                  .class("flex flex-wrap items-center gap-3 px-4 py-3 text-sm")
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
                    h.div.class("flex gap-2").children(
                      Button(h, "outline", "sm")
                        .on("click", MemoryPageMessage.ClickedRestorePage({ id: info.id }))
                        .children(Icon(h, ArchiveRestore), "Restore"),
                      Button(h, "destructive", "sm")
                        .on("click", MemoryPageMessage.ClickedPurgePage({ id: info.id }))
                        .children(
                          Icon(h, Trash2),
                          model.confirmPurge === info.id ? "Remove for good?" : "Remove",
                        ),
                    ),
                  ),
              ),
            ),
      );

    const detail =
      shown === "new"
        ? NewPage(h, {
            onEmit: {
              Added: ({ id }) => MemoryPageMessage.AddedNewPage({ id }),
              Cancelled: () => MemoryPageMessage.CancelledNewPage(),
            },
          })
        : shown === "page"
          ? current !== undefined
            ? PageDetail(h, {
                key: current.id,
                props: { info: current, pages, agents },
                onEmit: { Removed: () => MemoryPageMessage.RemovedPageDetail() },
              })
            : memory === undefined
              ? h.p.class("p-6 text-sm text-muted-foreground").children("Loading…")
              : Empty(h, {
                  icon: [Icon(h, FileText)],
                  title: "No such page",
                  description: "It may have been deleted or moved to the trash.",
                })
          : shown === "trash"
            ? trashView
            : factsView;

    return h.div.class("@container flex min-h-0 flex-1 flex-col").children(
      TopBar(h, MemoryPageMessage.ClickedSidebarToggle()).children(
        h.span.class("flex shrink-0 text-muted-foreground").children(Icon(h, Brain, "size-4")),
        h.h1.class("text-sm font-medium").children("Memory"),
        memory !== undefined &&
          h.span
            .class("font-mono text-[0.6875rem] text-muted-foreground tabular-nums")
            .children(`${memory.facts.length} facts · ${pages.length} pages`),
        Button(h, model.adding ? "secondary" : "outline", "sm")
          .class("ml-auto")
          .disabled(model.adding)
          .on("click", MemoryPageMessage.ClickedNewPage())
          .children(Icon(h, Plus), "New page"),
      ),
      h.div.class("flex min-h-0 flex-1").children(
        h.nav
          .attr("aria-label", "Memory")
          .class(
            "min-h-0 w-full overflow-y-auto @3xl:block @3xl:w-80 @3xl:shrink-0 @3xl:border-r",
            showingDetail ? "hidden" : "block",
          )
          .children(list),
        h.section
          .class(
            "min-h-0 min-w-0 flex-1 flex-col overflow-y-auto @3xl:flex",
            showingDetail ? "flex" : "hidden",
          )
          .children(detail),
      ),
    );
  },
});

export const MemoryPage = MemoryPageNoDeps.pipe(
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
