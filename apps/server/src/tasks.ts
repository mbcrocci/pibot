import type { Context } from "@earendil-works/chord/context";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type ConversationId,
  defineDoc,
  defineDocFamily,
  defineExtension,
  defineTool,
  type DocumentReader,
  type Harness,
  section,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type Tx,
} from "@earendil-works/pi-durable";
import { arr, bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import {
  checkPath,
  Memory,
  MemoryError,
  type MemoryMeta,
  memory,
  Pages,
  triggerOf,
} from "./memory.ts";
import { type AgentProfile, CHIEF_NAME, type ChangedBy, Roster, TASK_MESSAGE } from "./team.ts";

export const STATUSES = ["open", "in_progress", "blocked", "review", "done", "cancelled"] as const;
export type TaskStatus = (typeof STATUSES)[number];

/** A task that ended: done or cancelled. Only its creator, the Chief of Staff, or the person can reopen it. */
export const finished = (status: TaskStatus) => status === "done" || status === "cancelled";

/** A task without its brief, comments, and artifacts: what lists and prompts show. */
export type TaskSummary = {
  /** `t1`, `t2`, ...: short, so agents and the person can name it. */
  id: string;
  title: string;
  owner: ConversationId;
  createdBy: ChangedBy;
  status: TaskStatus;
  /** The latest status note, such as what a blocked task needs. */
  note?: string;
  parent?: string;
  /** Tasks that must be done before this one is handed to its owner. */
  dependsOn: string[];
  /** Memory pages the owner should read first. */
  pages: string[];
  /** The creator reviews it: the owner's `done` becomes `review` until the creator accepts it. */
  review: boolean;
  /** Its owner has been told about it; false while it waits on its dependencies. */
  delivered: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: ChangedBy;
  /** How many notices it has sent; past `MAX_NOTICES` it goes quiet so agents cannot keep each other busy. */
  notices: number;
  quiet?: boolean;
  /** Names of its artifacts. */
  artifacts: string[];
  comments: number;
  /** The tool call that created it, so a rerun after a crash finds it instead of creating it twice. */
  task?: string;
};

export type TaskComment = { at: string; by: ChangedBy; text: string; task?: string };

/** A change of status or owner. */
export type TaskEvent = {
  at: string;
  by: ChangedBy;
  status?: TaskStatus;
  owner?: ConversationId;
  note?: string;
  task?: string;
};

/** What a task produced, kept with it until it is promoted into a memory page. */
export type Artifact = {
  name: string;
  title: string;
  content: string;
  revision: number;
  at: string;
  by: ChangedBy;
  /** The page it was last promoted to. */
  promotedTo?: string;
  task?: string;
};

export type TaskDetail = {
  id: string;
  brief: string;
  comments: TaskComment[];
  events: TaskEvent[];
  artifacts: Artifact[];
};

/** A task with everything it holds. */
export type FullTask = Omit<TaskSummary, "artifacts" | "comments"> & Omit<TaskDetail, "id">;

export type NoticeKind = "assigned" | "status" | "comment" | "subtask" | "reassigned";

/** A notice waiting to reach an agent; the dispatcher delivers it in a commit of its own. */
export type Notice = {
  id: string;
  to: ConversationId;
  taskId: string;
  kind: NoticeKind;
  from: ChangedBy;
  fromName: string;
  text: string;
};

/** `data` of a `TASK_MESSAGE` entry. */
export type TaskMessageData = {
  taskId: string;
  title: string;
  kind: NoticeKind;
  from: ChangedBy;
  fromName: string;
  text: string;
};

/** The team's tasks and the notices waiting to go out. */
export const Tasks = defineDoc<{
  nextTask: number;
  nextNotice: number;
  tasks: TaskSummary[];
  outbox: Notice[];
}>({
  kind: "pibot.tasks",
  version: 1,
  scope: "session",
  initial: () => ({ nextTask: 1, nextNotice: 1, tasks: [], outbox: [] }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 50,
});

/** One task's brief, comments, history, and artifacts, keyed by its ID. */
export const TaskDetails = defineDocFamily<TaskDetail, string>({
  kind: "pibot.task",
  version: 1,
  scope: "session",
  family: true,
  initial: (id) => ({ id, brief: "", comments: [], events: [], artifacts: [] }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 20,
});

export const MAX_NOTICES = 30;
export const MAX_OPEN_PER_OWNER = 25;
/** A task, its subtask, and theirs: no deeper. */
export const MAX_DEPTH = 3;
/** Finished tasks kept; older ones are dropped. */
export const MAX_FINISHED = 200;
export const MAX_ARTIFACTS = 10;
export const MAX_ARTIFACT_LENGTH = 50_000;
const MAX_COMMENTS = 100;
const MAX_EVENTS = 50;
const TITLE_LENGTH = 120;
const BRIEF_LENGTH = 8000;
const NOTE_LENGTH = 1000;
const COMMENT_LENGTH = 4000;

/** A user-facing reason a task cannot be created or changed. */
export class TaskError extends Error {}

/** Who changes a task. `task` makes a tool rerun after a crash a no-op. */
export type TaskMeta = { by: ChangedBy; task?: string };

export type NewTask = {
  title: string;
  brief: string;
  owner: ConversationId;
  dependsOn?: readonly string[];
  parent?: string;
  pages?: readonly string[];
  review?: boolean;
};

export type TaskChange = { status?: TaskStatus; owner?: ConversationId; note?: string };

const text = (value: string, isError = false): ToolExecutionResult => ({
  output: [{ type: "text", text: value }],
  isError,
});
const now = () => new Date().toISOString();
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const STATUS_WORDS: Record<TaskStatus, string> = {
  open: "open",
  in_progress: "in progress",
  blocked: "blocked",
  review: "ready for review",
  done: "done",
  cancelled: "cancelled",
};

function checkText(raw: string, what: string, max: number, multiline = false) {
  const value = multiline ? raw.trim() : oneLine(raw);
  if (value === "") throw new TaskError(`A task needs a ${what}.`);
  if (value.length > max) throw new TaskError(`Keep the ${what} under ${max} characters.`);
  return value;
}

/** An artifact name: lowercase words joined by hyphens, such as `draft` or `ad-copy`. */
function checkArtifactName(raw: string) {
  const name = raw.trim().toLowerCase().replace(/\s+/g, "-");
  if (!/^[\p{Ll}\p{N}][\p{Ll}\p{N}._-]{0,59}$/u.test(name)) {
    throw new TaskError(
      `${raw} is not an artifact name. Use lowercase words joined by hyphens: ad-copy.`,
    );
  }
  return name;
}

const normalizeId = (raw: string) => raw.trim().toLowerCase().replace(/^#/, "");

/** Finds an agent by name; the Chief of Staff also answers to its title. */
export const findAgent = (roster: readonly AgentProfile[], name: string) =>
  roster.find((agent) => sameName(agent.name, name)) ??
  (sameName(name, CHIEF_NAME) ? roster.find((agent) => agent.role === "chief") : undefined);

const nameIn = (roster: readonly AgentProfile[], by: ChangedBy) =>
  by === "person"
    ? "the person"
    : (roster.find((agent) => agent.id === by)?.name ?? "a removed agent");

/**
 * The team's tasks: work with an owner agent, a status, and an end, apart from memory (ADR 0002).
 *
 * Every change is made in its caller's commit and queues the notices it causes in the same commit, in the `Tasks`
 * document's outbox. The dispatcher then delivers each notice in a commit of its own, admitting it to the recipient's
 * conversation and removing it from the outbox together, under a request ID made from the notice, so a crash neither
 * loses a notice nor delivers it twice. Agents never notify themselves, and a task that sent `MAX_NOTICES` goes quiet.
 */
export class TaskBoard {
  #opened: Harness | undefined;
  #chain: Promise<unknown> = Promise.resolve();
  #closed = false;
  readonly #agents: (read: DocumentReader, context: Context) => Promise<AgentProfile[]>;

  constructor(options: {
    agents: (read: DocumentReader, context: Context) => Promise<AgentProfile[]>;
  }) {
    this.#agents = options.agents;
  }

  /** Delivers the notices a previous process left in the outbox. */
  start(harness: Harness) {
    this.#opened = harness;
    return this.deliver();
  }

  close() {
    this.#closed = true;
  }

  /** Delivers every notice in the outbox; call after a change. */
  deliver() {
    const run = this.#chain.then(() => this.#drain());
    this.#chain = run.catch((error: unknown) => console.error("[tasks]", error));
    return this.#chain;
  }

  async list(read: DocumentReader, context: Context = BACKGROUND_CONTEXT) {
    return (await read.snapshot(Tasks, context))?.tasks ?? [];
  }

  /** A task with its brief, comments, history, and artifacts. */
  async get(read: DocumentReader, id: string, context: Context = BACKGROUND_CONTEXT) {
    const summary = (await this.list(read, context)).find((task) => task.id === normalizeId(id));
    if (summary === undefined) return undefined;
    const detail = await read.snapshot(TaskDetails, summary.id, context);
    return {
      ...copy(summary),
      brief: detail?.brief ?? "",
      comments: copy(detail?.comments ?? []),
      events: copy(detail?.events ?? []),
      artifacts: copy(detail?.artifacts ?? []),
    } as FullTask;
  }

  /** Adds a task in the caller's commit and tells its owner, unless it waits on other tasks. */
  async create(tx: Tx, input: NewTask, meta: TaskMeta): Promise<TaskSummary> {
    const doc = await tx.doc(Tasks);
    if (meta.task !== undefined) {
      const done = doc.tasks.find((task) => task.task === meta.task);
      if (done !== undefined) return copy(done);
    }
    const roster = (await tx.doc(Roster)).agents;
    const owner = roster.find((agent) => agent.id === input.owner);
    if (owner === undefined) throw new TaskError("The owner is not on the team.");
    const title = checkText(input.title, "title", TITLE_LENGTH);
    const brief = checkText(input.brief, "brief", BRIEF_LENGTH, true);
    this.#checkCapacity(doc.tasks, owner);
    const dependsOn = [...new Set((input.dependsOn ?? []).map(normalizeId))];
    for (const id of dependsOn) {
      if (!doc.tasks.some((task) => task.id === id)) throw new TaskError(`There is no task ${id}.`);
    }
    let parent: string | undefined;
    if (input.parent !== undefined && input.parent.trim() !== "") {
      parent = normalizeId(input.parent);
      let depth = 1;
      let current = doc.tasks.find((task) => task.id === parent);
      if (current === undefined) throw new TaskError(`There is no task ${parent}.`);
      while (current?.parent !== undefined) {
        depth += 1;
        const above: string = current.parent;
        current = doc.tasks.find((task) => task.id === above);
      }
      if (depth >= MAX_DEPTH) {
        throw new TaskError(`Tasks nest at most ${MAX_DEPTH} deep. Add it to a task higher up.`);
      }
    }
    const index = await tx.doc(Memory);
    const pages = [...new Set((input.pages ?? []).map((path) => checkPath(path)))];
    for (const path of pages) {
      if (!index.pages.some((page) => page.path === path && page.deletedAt === undefined)) {
        throw new TaskError(`There is no page at ${path}.`);
      }
    }
    const at = now();
    const created: TaskSummary = {
      id: `t${doc.nextTask}`,
      title,
      owner: owner.id,
      createdBy: meta.by,
      status: "open",
      dependsOn,
      pages,
      review: input.review ?? false,
      delivered: false,
      createdAt: at,
      updatedAt: at,
      updatedBy: meta.by,
      notices: 0,
      artifacts: [],
      comments: 0,
      ...(parent === undefined ? {} : { parent }),
      ...(meta.task === undefined ? {} : { task: meta.task }),
    };
    doc.nextTask += 1;
    doc.tasks.push(created);
    // The draft holds its own copy: change that one from here on.
    const task = doc.tasks.at(-1)!;
    const detail = await tx.doc(TaskDetails, task.id, task.id);
    detail.brief = brief;
    detail.events.push({ at, by: meta.by, status: "open" });
    if (this.#ready(doc.tasks, task))
      await this.#assign(tx, doc, task, roster, meta.by, "assigned");
    await this.#prune(tx, doc);
    return copy(task);
  }

  /**
   * Changes a task's status or owner in the caller's commit. Its owner moves it along; its creator, the Chief of
   * Staff, and the person can also accept, send back, reopen, cancel, or reassign it.
   */
  async update(tx: Tx, id: string, change: TaskChange, meta: TaskMeta): Promise<TaskSummary> {
    const doc = await tx.doc(Tasks);
    const task = doc.tasks.find((item) => item.id === normalizeId(id));
    if (task === undefined) throw new TaskError(`There is no task ${id}.`);
    const detail = await tx.doc(TaskDetails, task.id, task.id);
    if (meta.task !== undefined && detail.events.at(-1)?.task === meta.task) return copy(task);
    const roster = (await tx.doc(Roster)).agents;
    const isOwner = meta.by === task.owner;
    const manager = this.#manages(task, meta.by, roster);
    if (!isOwner && !manager) {
      throw new TaskError(
        `Only ${task.id}'s owner, its creator, or the ${CHIEF_NAME} can change it.`,
      );
    }
    const note =
      change.note === undefined || change.note.trim() === ""
        ? undefined
        : checkText(change.note, "note", NOTE_LENGTH, true);
    const event: TaskEvent = { at: now(), by: meta.by };
    if (meta.task !== undefined) event.task = meta.task;
    if (note !== undefined) event.note = note;
    const from = nameIn(roster, meta.by);
    const previousOwner = task.owner;

    if (change.owner !== undefined && change.owner !== task.owner) {
      if (!manager)
        throw new TaskError("Only its creator or the Chief of Staff can reassign a task.");
      const owner = roster.find((agent) => agent.id === change.owner);
      if (owner === undefined) throw new TaskError("The new owner is not on the team.");
      if (finished(task.status))
        throw new TaskError(`${task.id} is ${task.status}; reopen it first.`);
      this.#checkCapacity(doc.tasks, owner);
      task.owner = owner.id;
      event.owner = owner.id;
      task.delivered = false;
      if (task.status !== "open") task.status = "open";
    }

    let status = change.status;
    if (status !== undefined && status !== task.status) {
      if (finished(task.status) && !manager) {
        throw new TaskError(
          `${task.id} is ${task.status}. Only its creator or the Chief of Staff can reopen it.`,
        );
      }
      if (status === "blocked" && note === undefined) {
        throw new TaskError("Say in `note` what the task needs to go on.");
      }
      // The owner cannot accept its own work when the creator reviews it.
      if (status === "done" && task.review && !manager) status = "review";
      if (status === "cancelled" && !manager) {
        throw new TaskError(
          "Only its creator or the Chief of Staff can cancel a task. Set it blocked and say why.",
        );
      }
      const was = task.status;
      if (finished(was) && !finished(status)) {
        const owner = roster.find((agent) => agent.id === task.owner);
        if (owner !== undefined) this.#checkCapacity(doc.tasks, owner);
      }
      task.status = status;
      event.status = status;
      if (note === undefined) delete task.note;
      else task.note = note;
      await this.#announce(tx, doc, task, was, meta.by, from, roster);
    } else if (note !== undefined) {
      task.note = note;
    }

    if (event.owner !== undefined) {
      if (previousOwner !== meta.by) {
        this.#notify(
          doc,
          task,
          previousOwner,
          "reassigned",
          meta.by,
          from,
          `${from} reassigned task ${task.id} "${task.title}" to ${nameIn(roster, task.owner)}. Stop working on it.`,
        );
      }
    }
    if (this.#ready(doc.tasks, task))
      await this.#assign(tx, doc, task, roster, meta.by, "assigned");

    if (event.status === undefined && event.owner === undefined && event.note === undefined)
      return copy(task);
    task.updatedAt = event.at;
    task.updatedBy = meta.by;
    detail.events = [...detail.events, event].slice(-MAX_EVENTS);
    await this.#prune(tx, doc);
    return copy(task);
  }

  /** Adds a comment in the caller's commit. The owner hears about comments from others, not about its own. */
  async comment(tx: Tx, id: string, value: string, meta: TaskMeta) {
    const doc = await tx.doc(Tasks);
    const task = doc.tasks.find((item) => item.id === normalizeId(id));
    if (task === undefined) throw new TaskError(`There is no task ${id}.`);
    const detail = await tx.doc(TaskDetails, task.id, task.id);
    if (meta.task !== undefined && detail.comments.some((item) => item.task === meta.task)) {
      return copy(task);
    }
    const body = checkText(value, "comment", COMMENT_LENGTH, true);
    const comment: TaskComment = { at: now(), by: meta.by, text: body };
    if (meta.task !== undefined) comment.task = meta.task;
    detail.comments = [...detail.comments, comment].slice(-MAX_COMMENTS);
    task.comments = detail.comments.length;
    if (meta.by !== task.owner && task.delivered && !finished(task.status)) {
      const roster = (await tx.doc(Roster)).agents;
      const from = nameIn(roster, meta.by);
      this.#notify(
        doc,
        task,
        task.owner,
        "comment",
        meta.by,
        from,
        `${from} commented on your task ${task.id} "${task.title}":\n\n${body}\n\n` +
          (meta.by === "person"
            ? "Answer with comment_task if it asks something, or carry on with the task."
            : `If it needs an answer, reply to ${from} with message_agent; otherwise carry on with the task.`),
      );
    }
    return copy(task);
  }

  /** Saves an artifact, or a new revision of one, in the caller's commit. */
  async saveArtifact(
    tx: Tx,
    id: string,
    input: { name: string; title?: string; content: string },
    meta: TaskMeta,
  ) {
    const doc = await tx.doc(Tasks);
    const task = doc.tasks.find((item) => item.id === normalizeId(id));
    if (task === undefined) throw new TaskError(`There is no task ${id}.`);
    const detail = await tx.doc(TaskDetails, task.id, task.id);
    const name = checkArtifactName(input.name);
    const existing = detail.artifacts.find((item) => item.name === name);
    if (meta.task !== undefined && existing?.task === meta.task) return copy(existing);
    const roster = (await tx.doc(Roster)).agents;
    if (meta.by !== task.owner && !this.#manages(task, meta.by, roster)) {
      throw new TaskError(
        `Only ${task.id}'s owner, its creator, or the ${CHIEF_NAME} can save its artifacts.`,
      );
    }
    if (task.status === "review" || finished(task.status)) {
      throw new TaskError(`Send back or reopen ${task.id} before changing its artifacts.`);
    }
    const content = input.content.trim();
    if (content === "") throw new TaskError("An artifact cannot be empty.");
    if (content.length > MAX_ARTIFACT_LENGTH) {
      throw new TaskError(`An artifact holds at most ${MAX_ARTIFACT_LENGTH} characters. Split it.`);
    }
    if (existing === undefined && detail.artifacts.length >= MAX_ARTIFACTS) {
      throw new TaskError(`A task holds at most ${MAX_ARTIFACTS} artifacts. Replace one instead.`);
    }
    const title =
      input.title === undefined || input.title.trim() === ""
        ? (existing?.title ?? name)
        : checkText(input.title, "title", TITLE_LENGTH);
    const artifact: Artifact = {
      name,
      title,
      content,
      revision: (existing?.revision ?? 0) + 1,
      at: now(),
      by: meta.by,
      ...(meta.task === undefined ? {} : { task: meta.task }),
    };
    detail.artifacts =
      existing === undefined
        ? [...detail.artifacts, artifact]
        : detail.artifacts.map((item) => (item.name === name ? artifact : item));
    task.artifacts = detail.artifacts.map((item) => item.name);
    task.updatedAt = artifact.at;
    task.updatedBy = meta.by;
    return copy(artifact);
  }

  /**
   * Turns an artifact into a memory page in the caller's commit: a new page, or, with the revision read, a new
   * version of an existing one.
   */
  async promote(
    tx: Tx,
    id: string,
    name: string,
    target: { path: string; title: string; summary: string; revision?: number; reason?: string },
    meta: MemoryMeta,
  ) {
    const doc = await tx.doc(Tasks);
    const task = doc.tasks.find((item) => item.id === normalizeId(id));
    if (task === undefined) throw new TaskError(`There is no task ${id}.`);
    const detail = await tx.doc(TaskDetails, task.id, task.id);
    const artifact = detail.artifacts.find((item) => item.name === checkArtifactName(name));
    if (artifact === undefined) throw new TaskError(`${task.id} has no artifact ${name}.`);
    if (task.status !== "done") {
      throw new TaskError(`Finish or accept ${task.id} before promoting its artifacts.`);
    }
    const path = checkPath(target.path);
    const reason = target.reason?.trim() || `From task ${task.id}: ${task.title}`;
    const fields = { path, title: target.title, summary: target.summary, body: artifact.content };
    const existing = (await tx.doc(Memory)).pages.find((page) => page.path === path);
    let saved;
    if (existing === undefined) {
      saved = await memory.createPage(tx, fields, { ...meta, reason });
    } else {
      const page = await tx.doc(Pages, existing.id, existing.id);
      const rerun = meta.task !== undefined && page.changes.at(-1)?.task === meta.task;
      if (target.revision === undefined && !rerun && existing.deletedAt === undefined) {
        throw new MemoryError(
          `There is already a page at ${path}, at revision ${page.revision}. Read it first and pass its ` +
            "revision to replace it, or choose another path.",
        );
      }
      saved =
        existing.deletedAt !== undefined
          ? await memory.createPage(tx, fields, { ...meta, reason })
          : await memory.updatePage(
              tx,
              existing.id,
              {
                ...fields,
                ...(target.revision === undefined ? {} : { revision: target.revision }),
              },
              { ...meta, reason },
            );
    }
    artifact.promotedTo = saved.path;
    return { page: saved, artifact: copy(artifact) };
  }

  /** May `by` manage the task: its creator, the Chief of Staff, or the person. */
  #manages(task: TaskSummary, by: ChangedBy, roster: readonly AgentProfile[]) {
    if (by === "person" || by === task.createdBy) return true;
    return roster.some((agent) => agent.id === by && agent.role === "chief");
  }

  #checkCapacity(tasks: readonly TaskSummary[], owner: AgentProfile) {
    const open = tasks.filter((task) => task.owner === owner.id && !finished(task.status));
    if (open.length >= MAX_OPEN_PER_OWNER) {
      throw new TaskError(
        `${owner.name} already has ${MAX_OPEN_PER_OWNER} unfinished tasks. Finish or cancel some first.`,
      );
    }
  }

  /** Not delivered yet, unfinished, and every task it depends on is done. */
  #ready(tasks: readonly TaskSummary[], task: TaskSummary) {
    if (task.delivered || finished(task.status)) return false;
    return task.dependsOn.every((id) => tasks.find((item) => item.id === id)?.status === "done");
  }

  /** Hands a task to its owner: a notice with everything it needs to start. */
  async #assign(
    tx: Tx,
    doc: { tasks: TaskSummary[]; outbox: Notice[]; nextNotice: number },
    task: TaskSummary,
    roster: readonly AgentProfile[],
    by: ChangedBy,
    kind: NoticeKind,
  ) {
    task.delivered = true;
    const detail = await tx.doc(TaskDetails, task.id, task.id);
    const creator = nameIn(roster, task.createdBy);
    const from = nameIn(roster, by);
    const reviewer = task.createdBy === "person" ? "The person" : creator;
    const lines = [`Task ${task.id} from ${creator}: ${task.title}`, "", detail.brief];
    if (task.pages.length > 0) {
      lines.push("", `Read these memory pages first, with read_page: ${task.pages.join(", ")}.`);
    }
    const inputs = task.dependsOn.flatMap((id) => {
      const dependency = doc.tasks.find((item) => item.id === id);
      if (dependency === undefined) return [];
      const artifacts =
        dependency.artifacts.length === 0 ? "" : ` (artifacts: ${dependency.artifacts.join(", ")})`;
      return [`- ${dependency.id} ${dependency.title}${artifacts}`];
    });
    if (inputs.length > 0) {
      lines.push(
        "",
        `It builds on these finished tasks; read their results with read_artifact:\n${inputs.join("\n")}`,
      );
    }
    if (task.parent !== undefined) {
      const parent = doc.tasks.find((item) => item.id === task.parent);
      if (parent !== undefined) lines.push("", `It is part of ${parent.id} ${parent.title}.`);
    }
    if (task.review) lines.push("", `${reviewer} reviews it before it is done.`);
    lines.push(
      "",
      `Work on it: set it in_progress with update_task, save what you produce with save_artifact, and finish with ` +
        "update_task: done (or review) with a short note on the result, or blocked with what you need. Your reply " +
        "to this message reaches nobody; only the task does.",
    );
    this.#notify(doc, task, task.owner, kind, by, from, lines.join("\n"));
  }

  /** The notices a status change causes. */
  async #announce(
    tx: Tx,
    doc: { tasks: TaskSummary[]; outbox: Notice[]; nextNotice: number },
    task: TaskSummary,
    was: TaskStatus,
    by: ChangedBy,
    from: string,
    roster: readonly AgentProfile[],
  ) {
    const status = task.status;
    const note = task.note === undefined ? "" : `: ${task.note}`;
    const owner = nameIn(roster, task.owner);
    const artifacts =
      task.artifacts.length === 0 ? "" : ` Its artifacts: ${task.artifacts.join(", ")}.`;

    // The creator hears when its task needs it or is finished, not about every step.
    if (
      typeof task.createdBy === "number" &&
      (status === "blocked" || status === "review" || status === "done")
    ) {
      const next =
        status === "review"
          ? " Read them with read_task and read_artifact, then accept it with update_task status done, or send " +
            "it back with status in_progress and a note on what to change."
          : status === "done"
            ? " Promote what the team should keep with promote_artifact."
            : status === "blocked"
              ? ` Talk it through with ${owner} using message_agent, or change the task.`
              : "";
      this.#notify(
        doc,
        task,
        task.createdBy,
        "status",
        by,
        from,
        `Task ${task.id} "${task.title}" (${owner}) is now ${STATUS_WORDS[status]}${note}.${artifacts}${next}`,
      );
    }

    // The owner hears when someone else sends its task back, reopens, or cancels it.
    if (by !== task.owner && task.delivered) {
      if (status === "cancelled") {
        this.#notify(
          doc,
          task,
          task.owner,
          "status",
          by,
          from,
          `${from} cancelled your task ${task.id} "${task.title}"${note}. Stop working on it.`,
        );
      } else if (
        status === "in_progress" &&
        (was === "review" || finished(was) || was === "blocked")
      ) {
        this.#notify(
          doc,
          task,
          task.owner,
          "status",
          by,
          from,
          `${from} ${was === "review" ? "sent back" : was === "blocked" ? "unblocked" : "reopened"} your task ` +
            `${task.id} "${task.title}"${note}. Carry on, and update the task when you finish.`,
        );
      }
    }

    if (status === "done") {
      // Tasks waiting on this one may start.
      for (const waiting of doc.tasks) {
        if (waiting.dependsOn.includes(task.id) && this.#ready(doc.tasks, waiting)) {
          await this.#assign(tx, doc, waiting, roster, by, "assigned");
        }
      }
      // The parent's owner hears that a piece of its work is done.
      const parent = doc.tasks.find((item) => item.id === task.parent);
      if (parent !== undefined && parent.owner !== task.createdBy && !finished(parent.status)) {
        this.#notify(
          doc,
          parent,
          parent.owner,
          "subtask",
          by,
          from,
          `Subtask ${task.id} "${task.title}" of your task ${parent.id} is done${note}.${artifacts}`,
        );
      }
    }
  }

  /** Queues a notice, unless it would reach the one who caused it, the person, or a task gone quiet. */
  #notify(
    doc: { outbox: Notice[]; nextNotice: number },
    task: TaskSummary,
    to: ChangedBy,
    kind: NoticeKind,
    from: ChangedBy,
    fromName: string,
    message: string,
  ) {
    if (to === "person" || to === from || task.quiet) return;
    task.notices += 1;
    if (task.notices >= MAX_NOTICES) {
      task.quiet = true;
      message += `\n\n(${task.id} has sent ${MAX_NOTICES} notices and goes quiet now; the person can still see it.)`;
    }
    doc.outbox.push({
      id: `n${doc.nextNotice}`,
      to,
      taskId: task.id,
      kind,
      from,
      fromName,
      text: message,
    });
    doc.nextNotice += 1;
  }

  /** Drops the oldest finished tasks past `MAX_FINISHED`, keeping inputs still needed by unfinished work. */
  async #prune(tx: Tx, doc: { tasks: TaskSummary[] }) {
    const retained = new Set(
      doc.tasks.filter((task) => !finished(task.status)).flatMap((task) => task.dependsOn),
    );
    const done = doc.tasks.filter((task) => finished(task.status) && !retained.has(task.id));
    if (done.length <= MAX_FINISHED) return;
    const drop = new Set(
      done
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
        .slice(0, done.length - MAX_FINISHED)
        .map((task) => task.id),
    );
    doc.tasks = doc.tasks.filter((task) => !drop.has(task.id));
    for (const id of drop) await tx.retireDoc(TaskDetails, id);
  }

  async #drain() {
    const harness = this.#opened;
    if (harness === undefined) return;
    for (;;) {
      if (this.#closed) return;
      const notice = (await harness.snapshot(Tasks, BACKGROUND_CONTEXT))?.outbox[0];
      if (notice === undefined) return;
      const onTeam = (await this.#agents(harness, BACKGROUND_CONTEXT)).some(
        (agent) => agent.id === notice.to,
      );
      const conversation = onTeam
        ? await harness.conversation(notice.to, BACKGROUND_CONTEXT)
        : undefined;
      await harness.commit(async (tx) => {
        const doc = await tx.doc(Tasks);
        const index = doc.outbox.findIndex((item) => item.id === notice.id);
        if (index === -1) return;
        if (conversation !== undefined) {
          const task = doc.tasks.find((item) => item.id === notice.taskId);
          const data: TaskMessageData = {
            taskId: notice.taskId,
            title: task?.title ?? notice.taskId,
            kind: notice.kind,
            from: notice.from,
            fromName: notice.fromName,
            text: notice.text,
          };
          await conversation.admit(tx, {
            type: "input",
            content: notice.text,
            entry: { kind: TASK_MESSAGE, data },
            requestId: `task-notice:${notice.id}`,
            whenBusy: "followUp",
          });
        }
        doc.outbox.splice(index, 1);
      }, BACKGROUND_CONTEXT);
    }
  }
}

/** A task in one line, for agents. */
const line = (task: TaskSummary, roster: readonly AgentProfile[], self?: AgentProfile) => {
  const who = (by: ChangedBy) =>
    self !== undefined && by === self.id ? "you" : nameIn(roster, by);
  const waiting =
    !task.delivered && !finished(task.status) ? ", waiting on " + task.dependsOn.join(", ") : "";
  return `- ${task.id} [${task.status}${waiting}] ${task.title} (owner: ${who(task.owner)}, from ${who(task.createdBy)})`;
};

/**
 * The `tasks` extension, for every agent: its tasks and those it handed out in the prompt, and tools to hand out,
 * work on, review, and finish tasks, keep their results as artifacts, and promote those into memory.
 */
export function tasksExtension(board: TaskBoard) {
  const caller = async (read: DocumentReader, id: ConversationId, context: Context) => {
    const roster = (await read.snapshot(Roster, context))?.agents ?? [];
    return { roster, self: roster.find((agent) => agent.id === id) };
  };

  const fail = (error: unknown) => {
    if (error instanceof TaskError || error instanceof MemoryError)
      return text(error.message, true);
    throw error;
  };

  /** Commits a change, then delivers the notices it queued. */
  const change = async <T>(api: ToolExecutionApi, fn: (tx: Tx) => Promise<T>, context: Context) => {
    const result = await api.commit(fn, context);
    void board.deliver();
    return result;
  };

  const meta = (api: ToolExecutionApi): TaskMeta => ({
    by: api.conversationId,
    task: String(api.taskId),
  });

  const taskParameter = str({ minLength: 1, description: "The task's ID, e.g. t4" });

  return defineExtension({
    name: "tasks",
    sections: [
      section("tasks", async (input, context) => {
        const { roster, self } = await caller(input.read, input.conversationId, context);
        if (self === undefined) return undefined;
        const tasks = (await board.list(input.read, context)).filter(
          (task) => !finished(task.status),
        );
        const mine = tasks.filter((task) => task.owner === self.id && task.delivered);
        const handedOut = tasks.filter(
          (task) => task.createdBy === self.id && task.owner !== self.id,
        );
        return [
          "Tasks are the team's work queue: larger pieces of work with an owner, a status, and an end, whose " +
            "results are kept as artifacts. Create one for substantial work that spans several steps or agents, or " +
            "has to wait for other work. Give each a self-contained brief, the memory pages it needs, and dependsOn " +
            "for tasks it must wait for, so it starts by itself once they are done. Break large goals into " +
            "subtasks with `parent`.",
          "",
          "Tasks are not a way to talk. Questions, answers, clarifications, and check-ins between agents go " +
            "through message_agent, even when they are about a task. Do not create a task to ask or tell a " +
            "teammate something. Use comment_task only for a note the task's record should keep, such as a " +
            "decision or context for whoever works on it, and never to reply to a teammate.",
          "",
          "When a task reaches you: set it in_progress, do it, save results with save_artifact, and finish with " +
            "update_task, adding a short note. Set it blocked with what you need when you cannot go on. When a task " +
            "you handed out is ready for review, read its artifacts and accept it (done) or send it back " +
            "(in_progress, with a note). Promote results the team should keep into memory with promote_artifact. " +
            "When you mention an artifact, write it in backticks with its task, as `t3/ad-copy`: the person can " +
            "click it to read it.",
          "",
          mine.length === 0
            ? "You have no open tasks."
            : `Your tasks:\n${mine.map((task) => line(task, roster, self)).join("\n")}`,
          ...(handedOut.length === 0
            ? []
            : [
                "",
                `Tasks you handed out:\n${handedOut.map((task) => line(task, roster, self)).join("\n")}`,
              ]),
        ].join("\n");
      }),
    ],
    tools: [
      defineTool({
        name: "create_task",
        description:
          "Hand a task to a teammate, or to yourself. It reaches its owner at once, or once the tasks it depends " +
          "on are done.",
        parameters: obj({
          title: str({
            minLength: 1,
            maxLength: TITLE_LENGTH,
            description: "Short, e.g. Draft clinic ad copy",
          }),
          brief: str({
            minLength: 1,
            maxLength: BRIEF_LENGTH,
            description: "Everything the owner needs: the goal, the context, and what to hand back",
          }),
          owner: str({ minLength: 1, description: "Who does it, by name; `you` for yourself" }),
          dependsOn: opt(
            arr(str({ minLength: 1 }), { maxItems: 10, description: "Task IDs it waits for" }),
          ),
          parent: opt(str({ description: "The ID of the task this is part of" })),
          pages: opt(
            arr(str({ minLength: 1 }), {
              maxItems: 10,
              description: "Memory pages the owner should read",
            }),
          ),
          review: opt(bool({ description: "You review it before it counts as done" })),
        }),
        replay: "safe",
        execute: async (
          { title, brief, owner, dependsOn, parent, pages, review },
          api,
          context,
        ) => {
          const { roster, self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have tasks.", true);
          const target =
            sameName(owner, "you") || sameName(owner, "me") ? self : findAgent(roster, owner);
          if (target === undefined) {
            return text(
              `There is no agent called ${owner}. Call list_agents to see the team.`,
              true,
            );
          }
          try {
            const created = await change(
              api,
              (tx) =>
                board.create(
                  tx,
                  {
                    title,
                    brief,
                    owner: target.id,
                    ...(dependsOn === undefined ? {} : { dependsOn }),
                    ...(parent === undefined ? {} : { parent }),
                    ...(pages === undefined ? {} : { pages }),
                    ...(review === undefined ? {} : { review }),
                  },
                  meta(api),
                ),
              context,
            );
            return text(
              `Created ${created.id} for ${target.id === self.id ? "you" : target.name}.` +
                (created.delivered
                  ? target.id === self.id
                    ? ""
                    : " It has it now; you hear back when its status changes."
                  : ` It starts once ${created.dependsOn.join(", ")} ${created.dependsOn.length > 1 ? "are" : "is"} done.`),
            );
          } catch (error) {
            return fail(error);
          }
        },
      }),
      defineTool({
        name: "list_tasks",
        description: "List tasks: yours, those you handed out, or the whole team's.",
        parameters: obj({
          scope: opt(
            oneOf(["mine", "handed-out", "all"] as const, { description: "Defaults to all" }),
          ),
          finished: opt(bool({ description: "Include done and cancelled tasks" })),
        }),
        replay: "safe",
        execute: async ({ scope = "all", finished: withFinished = false }, api, context) => {
          const { roster, self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have tasks.", true);
          const tasks = (await board.list(api, context)).filter(
            (task) =>
              (withFinished || !finished(task.status)) &&
              (scope === "all" ||
                (scope === "mine" ? task.owner === self.id : task.createdBy === self.id)),
          );
          if (tasks.length === 0) return text("There are no such tasks.");
          return text(tasks.map((task) => line(task, roster, self)).join("\n"));
        },
      }),
      defineTool({
        name: "read_task",
        description: "Read a task: its brief, status, history, comments, and artifacts.",
        parameters: obj({ task: taskParameter }),
        replay: "safe",
        execute: async ({ task: id }, api, context) => {
          const { roster, self } = await caller(api, api.conversationId, context);
          const task = await board.get(api, id, context);
          if (task === undefined) return text(`There is no task ${id}. Call list_tasks.`, true);
          const who = (by: ChangedBy) =>
            self !== undefined && by === self.id ? "you" : nameIn(roster, by);
          const subtasks = (await board.list(api, context)).filter(
            (item) => item.parent === task.id,
          );
          return text(
            [
              `# ${task.id} ${task.title}`,
              `Status: ${task.status}${task.note ? ` (${task.note})` : ""}. Owner: ${who(task.owner)}. From: ${who(task.createdBy)}.` +
                (task.review ? " Reviewed by its creator." : ""),
              ...(task.parent ? [`Part of: ${task.parent}`] : []),
              ...(task.dependsOn.length > 0 ? [`Depends on: ${task.dependsOn.join(", ")}`] : []),
              ...(subtasks.length > 0
                ? [`Subtasks: ${subtasks.map((item) => `${item.id} [${item.status}]`).join(", ")}`]
                : []),
              ...(task.pages.length > 0 ? [`Pages: ${task.pages.join(", ")}`] : []),
              "",
              task.brief,
              "",
              task.artifacts.length === 0
                ? "No artifacts yet."
                : `Artifacts (read with read_artifact):\n${task.artifacts
                    .map(
                      (item) =>
                        `- ${item.name}: ${item.title}, revision ${item.revision} by ${who(item.by)}` +
                        (item.promotedTo ? `, promoted to ${item.promotedTo}` : ""),
                    )
                    .join("\n")}`,
              ...(task.comments.length === 0
                ? []
                : [
                    "",
                    `Comments:\n${task.comments
                      .slice(-20)
                      .map((item) => `- ${who(item.by)}, ${item.at.slice(0, 16)}Z: ${item.text}`)
                      .join("\n")}`,
                  ]),
              "",
              `History:\n${task.events
                .slice(-10)
                .map(
                  (item) =>
                    `- ${item.at.slice(0, 16)}Z ${who(item.by)}: ` +
                    [
                      item.status && `status ${item.status}`,
                      item.owner !== undefined && `owner ${who(item.owner)}`,
                      item.note,
                    ]
                      .filter(Boolean)
                      .join("; "),
                )
                .join("\n")}`,
            ].join("\n"),
          );
        },
      }),
      defineTool({
        name: "update_task",
        description:
          "Move a task along: in_progress, blocked (say what it needs), review, or done, with a note. A task's " +
          "creator can also accept it (done), send it back (in_progress), cancel it, or give it another owner.",
        parameters: obj({
          task: taskParameter,
          status: opt(oneOf(STATUSES, { description: "The new status" })),
          note: opt(
            str({
              maxLength: NOTE_LENGTH,
              description: "The result, what is needed, or what to change",
            }),
          ),
          owner: opt(str({ minLength: 1, description: "A new owner, by name" })),
        }),
        replay: "safe",
        execute: async ({ task: id, status, note, owner }, api, context) => {
          const { roster, self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have tasks.", true);
          let ownerId: ConversationId | undefined;
          if (owner !== undefined) {
            const target = findAgent(roster, owner);
            if (target === undefined) return text(`There is no agent called ${owner}.`, true);
            ownerId = target.id;
          }
          if (status === undefined && ownerId === undefined && note === undefined) {
            return text("Pass a status, an owner, or a note.", true);
          }
          try {
            const updated = await change(
              api,
              (tx) =>
                board.update(
                  tx,
                  id,
                  {
                    ...(status === undefined ? {} : { status }),
                    ...(ownerId === undefined ? {} : { owner: ownerId }),
                    ...(note === undefined ? {} : { note }),
                  },
                  meta(api),
                ),
              context,
            );
            return text(
              `${updated.id} is ${STATUS_WORDS[updated.status]}` +
                (status === "done" && updated.status === "review"
                  ? "; its creator reviews it before it is done."
                  : ".") +
                (ownerId !== undefined ? ` Its owner is ${nameIn(roster, updated.owner)}.` : ""),
            );
          } catch (error) {
            return fail(error);
          }
        },
      }),
      defineTool({
        name: "comment_task",
        description:
          "Add a note to a task's record: a decision or context that whoever works on it should keep. Not for " +
          "questions or replies between agents; use message_agent for those. Its owner hears about comments from others.",
        parameters: obj({
          task: taskParameter,
          text: str({ minLength: 1, maxLength: COMMENT_LENGTH, description: "The comment" }),
        }),
        replay: "safe",
        execute: async ({ task: id, text: body }, api, context) => {
          const { self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have tasks.", true);
          try {
            const task = await change(api, (tx) => board.comment(tx, id, body, meta(api)), context);
            return text(`Commented on ${task.id}.`);
          } catch (error) {
            return fail(error);
          }
        },
      }),
      defineTool({
        name: "save_artifact",
        description:
          "Save a task's result, such as a draft, a plan, or findings, as a named artifact before review or completion. " +
          "Saving the same name again replaces it with a new revision.",
        parameters: obj({
          task: taskParameter,
          name: str({
            minLength: 1,
            maxLength: 60,
            description: "Lowercase with hyphens, e.g. ad-copy",
          }),
          title: opt(
            str({
              maxLength: TITLE_LENGTH,
              description: "What it is, e.g. Ad copy, three variants",
            }),
          ),
          content: str({ minLength: 1, description: "The artifact, in markdown" }),
        }),
        replay: "safe",
        execute: async ({ task: id, name, title, content }, api, context) => {
          const { self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have tasks.", true);
          try {
            const saved = await change(
              api,
              (tx) =>
                board.saveArtifact(
                  tx,
                  id,
                  { name, content, ...(title === undefined ? {} : { title }) },
                  meta(api),
                ),
              context,
            );
            return text(`Saved ${saved.name} on ${normalizeId(id)} at revision ${saved.revision}.`);
          } catch (error) {
            return fail(error);
          }
        },
      }),
      defineTool({
        name: "read_artifact",
        description: "Read one of a task's artifacts.",
        parameters: obj({
          task: taskParameter,
          name: str({ minLength: 1, description: "The artifact's name" }),
        }),
        replay: "safe",
        execute: async ({ task: id, name }, api, context) => {
          const task = await board.get(api, id, context);
          if (task === undefined) return text(`There is no task ${id}.`, true);
          const artifact = task.artifacts.find((item) => item.name === name.trim().toLowerCase());
          if (artifact === undefined) {
            return text(
              `${task.id} has no artifact ${name}.` +
                (task.artifacts.length > 0
                  ? ` It has: ${task.artifacts.map((item) => item.name).join(", ")}.`
                  : ""),
              true,
            );
          }
          return text(
            `# ${artifact.title}\n${task.id}/${artifact.name}, revision ${artifact.revision}\n\n${artifact.content}`,
          );
        },
      }),
      defineTool({
        name: "promote_artifact",
        description:
          "Keep an artifact in memory as a page, so the whole team can build on it. To replace an existing page, " +
          "pass the revision you read.",
        parameters: obj({
          task: taskParameter,
          name: str({ minLength: 1, description: "The artifact's name" }),
          path: str({ minLength: 1, description: "The page's path, e.g. templates/proposal" }),
          title: str({ minLength: 1, maxLength: 100, description: "The page's title" }),
          summary: str({
            minLength: 1,
            maxLength: 200,
            description: "One line: what the page holds",
          }),
          revision: opt(
            int({ minimum: 1, description: "The page's revision you read, when it exists" }),
          ),
        }),
        replay: "safe",
        execute: async ({ task: id, name, path, title, summary, revision }, api, context) => {
          const { self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have tasks.", true);
          try {
            const { page } = await change(
              api,
              async (tx) =>
                board.promote(
                  tx,
                  id,
                  name,
                  { path, title, summary, ...(revision === undefined ? {} : { revision }) },
                  {
                    by: api.conversationId,
                    trigger: await triggerOf(tx, api.conversationId),
                    task: String(api.taskId),
                  },
                ),
              context,
            );
            return text(`Saved it to memory as ${page.path}, revision ${page.revision}.`);
          } catch (error) {
            return fail(error);
          }
        },
      }),
    ],
  });
}
