import { AgentSummary, SkillOwner, SkillsTag, SkillSummary } from "#domain/Api";
import { GetSkill } from "#queries/GetSkill";
import { ListSkills } from "#queries/ListSkills";
import { Api } from "#services/Api";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { FileArchive, FileText, FolderUp, Trash2 } from "lucide";
import { Disclosure } from "./Disclosure.ts";
import { Markdown } from "./Markdown.ts";
import { Sheet } from "./Sheet.ts";
import { Chevron } from "./SystemPromptPanel.ts";
import { Button, buttonClass, DashedNote, ErrorText, Icon } from "./ui.ts";

/** A SKILL.md without its frontmatter. */
const body = (content: string | undefined) =>
  (content ?? "").replace(/^---\r?\n[\s\S]*?\r?\n---/, "").trim();

const Files = Schema.Array(Schema.instanceOf(File));

const ownerKey = (owner: SkillOwner) =>
  owner.kind === "person" ? "person" : `agent:${owner.agentId}`;

// ---------------------------------------------------------------------------------------------------------------------
// One skill

const SkillItemMessage = UiSchema.TaggedEnum({
  ToggledSkill: { open: Schema.Boolean },
  ClickedFile: { path: Schema.String },
  ClickedRemove: {},
  FailedRemoveSkill: { error: Schema.String },
});

const SkillItemEvents = UiSchema.TaggedEnum({ Failed: { error: Schema.String } });

class RemoveSkill extends Command.Service<RemoveSkill>()("skills/RemoveSkill", {
  args: { owner: SkillOwner, name: Schema.String },
  success: Schema.Union([SkillItemMessage, Component.Noop]),
  invalidates: () => [SkillsTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ owner, name }) =>
          api.removeSkill(owner, name).pipe(
            Effect.match({
              onSuccess: () => Component.noop,
              onFailure: (error) => SkillItemMessage.FailedRemoveSkill({ error: error.message }),
            }),
          ),
    ),
  );
}

const SkillItem = Html.component({
  name: "SkillItem",
  props: Schema.Struct({ owner: SkillOwner, skill: SkillSummary, overridden: Schema.Boolean }),
  model: Schema.Struct({
    open: Schema.Boolean,
    file: Schema.String,
    confirm: Schema.Boolean,
  }),
  message: SkillItemMessage,
  events: SkillItemEvents,
  queries: {
    full: {
      query: GetSkill,
      args: ({ model, props }) =>
        model.open ? { owner: props.owner, name: props.skill.name } : undefined,
    },
  },
}).make({
  init: () => ({ open: false, file: "SKILL.md", confirm: false }),
  update: {
    ToggledSkill: ($, { open }) => $.evolve({ open }),
    ClickedFile: ($, { path }) => $.evolve({ file: path }),
    ClickedRemove: ($) =>
      $.model.confirm
        ? $.run(RemoveSkill.make({ owner: $.props.owner, name: $.props.skill.name }))
        : $.evolve({ confirm: true }),
    FailedRemoveSkill: ($, { error }) => $.emit(SkillItemEvents.Failed({ error })),
  },
  view: (h, model) => {
    const { skill, overridden } = h.props;
    const full = h.queries.full;
    return Disclosure(h, {
      key: skill.name,
      open: model.open,
      onToggle: (open) => SkillItemMessage.ToggledSkill({ open }),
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
              .class("font-mono text-sm font-medium")
              .children(
                skill.name,
                overridden &&
                  h.span
                    .class("ml-2 font-sans text-xs font-normal text-muted-foreground")
                    .children("replaced by this agent's own"),
              ),
            h.span.class("text-sm text-muted-foreground").children(skill.description),
          ),
        skill.files.length > 0 &&
          h.span
            .class("ml-auto shrink-0 text-xs text-muted-foreground")
            .children(`${skill.files.length + 1} files`),
      ],
      panel: () => [
        skill.files.length > 0 &&
          h.div.class("flex flex-wrap gap-1").children(
            ["SKILL.md", ...skill.files].map((path) =>
              Button(h, model.file === path ? "secondary" : "ghost", "sm")
                .key(path)
                .class("font-mono text-xs")
                .on("click", SkillItemMessage.ClickedFile({ path }))
                .children(Icon(h, FileText), path),
            ),
          ),
        AsyncResult.isSuccess(full)
          ? model.file === "SKILL.md"
            ? Markdown(h, body(full.value.content["SKILL.md"]), { id: "SKILL.md" })
            : model.file.endsWith(".md")
              ? Markdown(h, full.value.content[model.file] ?? "", { id: model.file })
              : h.pre
                  .class("overflow-x-auto font-mono text-xs whitespace-pre-wrap")
                  .children(full.value.content[model.file] ?? "")
          : AsyncResult.isFailure(full)
            ? ErrorText(h, "This skill couldn't be loaded.")
            : h.p.class("text-sm text-muted-foreground").children("Loading…"),
        h.div.class("flex justify-end").children(
          Button(h, "destructive", "sm")
            .on("click", SkillItemMessage.ClickedRemove())
            .children(Icon(h, Trash2), model.confirm ? `Remove ${skill.name}?` : "Remove"),
        ),
      ],
    });
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// The panel

const SkillsPanelMessage = UiSchema.TaggedEnum({
  ChoseFolder: { owner: SkillOwner, files: Files },
  ChoseZip: { owner: SkillOwner, files: Files },
  SucceededUploadSkill: {},
  FailedUploadSkill: { error: Schema.String },
  FailedSkillItem: { error: Schema.String },
  RequestedCloseSheet: {},
  SettledSheet: {},
});

export const SkillsPanelEvents = UiSchema.TaggedEnum({ RequestedClose: {}, Settled: {} });

/** The files of a picked folder by their path inside it, hidden files left out. */
const readFolder = (files: ReadonlyArray<File>) =>
  Effect.promise(async (): Promise<Blob | Readonly<Record<string, string>>> => {
    const read: Record<string, string> = {};
    for (const file of files) {
      const path = file.webkitRelativePath || file.name;
      if (path.split("/").some((part) => part.startsWith("."))) continue;
      read[path] = await file.text();
    }
    return read;
  });

/** Installs a skill from a folder's files or a zip; it replaces the skill of the same name. */
class UploadSkill extends Command.Service<UploadSkill>()("skills/UploadSkill", {
  args: { owner: SkillOwner, files: Files, archive: Schema.Boolean },
  success: SkillsPanelMessage,
  invalidates: () => [SkillsTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ owner, files, archive }) =>
          (archive
            ? Effect.succeed<Blob | Readonly<Record<string, string>>>(files[0]!)
            : readFolder(files)
          ).pipe(
            Effect.flatMap((upload) => api.uploadSkill(owner, upload)),
            Effect.match({
              onSuccess: () => SkillsPanelMessage.SucceededUploadSkill(),
              onFailure: (error) => SkillsPanelMessage.FailedUploadSkill({ error: error.message }),
            }),
          ),
    ),
  );
}

const SkillsPanelDef = Html.component({
  name: "SkillsPanel",
  props: Schema.Struct({ agent: AgentSummary, open: Schema.Boolean }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: SkillsPanelMessage,
  events: SkillsPanelEvents,
  queries: {
    own: {
      query: ListSkills,
      args: ({ props }) => ({ owner: { kind: "agent", agentId: props.agent.id } as const }),
    },
    person: { query: ListSkills, args: () => ({ owner: { kind: "person" } as const }) },
  },
  restore: false,
});

const SkillGroup = SkillsPanelDef.fragment(
  (
    h,
    options: {
      readonly title: string;
      readonly description: string;
      readonly owner: SkillOwner;
      readonly skills: ReadonlyArray<SkillSummary> | undefined;
      /** Names this agent overrides with its own skill. */
      readonly overridden: ReadonlySet<string>;
    },
  ) => {
    const uploading = h.isRunning(UploadSkill);
    const picker = (label: string, icon: typeof FolderUp, input: ReturnType<typeof h.input.attr>) =>
      h.label
        .class(buttonClass("outline", "sm"), uploading && "pointer-events-none opacity-50")
        .children(Icon(h, icon), label, input);
    return h.section.class("flex flex-col gap-2").children(
      h.div.class("flex items-end justify-between gap-2").children(
        h.div
          .class("flex flex-col gap-0.5")
          .children(
            h.h3.class("text-sm font-medium").children(options.title),
            h.p.class("text-xs text-muted-foreground").children(options.description),
          ),
        h.div.class("flex shrink-0 gap-1").children(
          picker(
            "Folder",
            FolderUp,
            h.input
              .attr("type", "file")
              .attr("webkitdirectory", "")
              .class("hidden")
              .disabled(uploading)
              .value("")
              .on("change", ({ files }) =>
                files.length > 0
                  ? SkillsPanelMessage.ChoseFolder({ owner: options.owner, files })
                  : undefined,
              ),
          ),
          picker(
            "Zip",
            FileArchive,
            h.input
              .attr("type", "file")
              .attr("accept", ".zip,application/zip")
              .class("hidden")
              .disabled(uploading)
              .value("")
              .on("change", ({ files }) =>
                files.length > 0
                  ? SkillsPanelMessage.ChoseZip({ owner: options.owner, files })
                  : undefined,
              ),
          ),
        ),
      ),
      options.skills?.length === 0 && DashedNote(h, "No skills yet."),
      (options.skills ?? []).map((skill) =>
        SkillItem(h, {
          key: `${ownerKey(options.owner)}:${skill.name}`,
          props: { owner: options.owner, skill, overridden: options.overridden.has(skill.name) },
          onEmit: { Failed: ({ error }) => SkillsPanelMessage.FailedSkillItem({ error }) },
        }),
      ),
    );
  },
);

/** The skills an agent can use: its own, and the person's, which every agent shares. */
export const SkillsPanelNoDeps = SkillsPanelDef.make({
  init: () => ({ error: null }),
  update: {
    ChoseFolder: ($, { owner, files }) =>
      $.evolve({ error: null }).run(UploadSkill.make({ owner, files, archive: false })),
    ChoseZip: ($, { owner, files }) =>
      $.evolve({ error: null }).run(UploadSkill.make({ owner, files, archive: true })),
    SucceededUploadSkill: ($) => $.model,
    FailedUploadSkill: ($, { error }) => $.evolve({ error }),
    FailedSkillItem: ($, { error }) => $.evolve({ error }),
    RequestedCloseSheet: ($) => $.emit(SkillsPanelEvents.RequestedClose()),
    SettledSheet: ($) => $.emit(SkillsPanelEvents.Settled()),
  },
  view: (h, model) => {
    const { agent } = h.props;
    const own = AsyncResult.isSuccess(h.queries.own) ? h.queries.own.value : undefined;
    const person = AsyncResult.isSuccess(h.queries.person) ? h.queries.person.value : undefined;
    const ownNames = new Set(own?.map((skill) => skill.name));
    return Sheet(h, {
      title: ["Skills"],
      description: `Instructions ${agent.name} reads when a task matches a skill's description. A skill is a folder with a SKILL.md and any files it points to; upload it as a folder or a zip.`,
      open: h.props.open,
      onClose: SkillsPanelMessage.RequestedCloseSheet(),
      onClosed: SkillsPanelMessage.SettledSheet(),
      children: [
        h.div.class("flex flex-col gap-6").children(
          ErrorText(h, model.error),
          SkillGroup(h, {
            title: `${agent.name}'s skills`,
            description:
              "Only this agent uses them. One with the same name as a shared skill replaces it here.",
            owner: { kind: "agent", agentId: agent.id },
            skills: own,
            overridden: new Set(),
          }),
          SkillGroup(h, {
            title: "Shared skills",
            description: "Every agent on your team can use them.",
            owner: { kind: "person" },
            skills: person,
            overridden: ownNames,
          }),
        ),
      ],
    });
  },
});

export const SkillsPanel = SkillsPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(UploadSkill.layer, RemoveSkill.layer, ListSkills.layer, GetSkill.layer).pipe(
      Layer.provide(Api.layer),
    ),
  ),
);
