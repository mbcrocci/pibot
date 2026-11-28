import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import {
  type ConversationId,
  defineDoc,
  defineDocFamily,
  defineExtension,
  defineTool,
  type DocumentReader,
  section,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type Tx,
} from "@earendil-works/pi-durable";
import { arr, bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { INBOUND_MESSAGE } from "./connectors.ts";
import {
  AGENT_MESSAGE,
  type AgentProfile,
  CHIEF_NAME,
  type ChangedBy,
  ROUTINE_MESSAGE,
  TASK_MESSAGE,
} from "./team.ts";

/** Whose a fact is: the whole team's, or one agent's own. */
export type FactOwner = "team" | ConversationId;

/**
 * What started the run that changed memory: the person's own message, a teammate's, a routine, or an outside source
 * such as an inbound connector. Changes made on an outside source's word are unverified.
 */
export type Trigger = "person" | "agent" | "routine" | "outside";

/** Who changed memory, how, and why. `task` makes a tool rerun after a crash a no-op. */
export type MemoryMeta = { by: ChangedBy; trigger: Trigger; reason?: string; task?: string };

/** A short, standalone thing the team learned, which every run's prompt carries. */
export type Fact = {
  /** `f1`, `f2`, ...: short, so agents can name a fact to replace or forget. */
  id: string;
  text: string;
  owner: FactOwner;
  /** ISO timestamp of the latest change. */
  at: string;
  by: ChangedBy;
  trigger: Trigger;
  task?: string;
};

/** What the memory index knows about a page, without its body. */
export type PageInfo = {
  id: string;
  path: string;
  title: string;
  summary: string;
  /** Paths the body links to with `[[path]]`. */
  links: string[];
  revision: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: ChangedBy;
  trigger: Trigger;
  /** Set while the page is in the trash: agents no longer see it, and the person can restore it. */
  deletedAt?: string;
  deletedBy?: ChangedBy;
  deletedTask?: string;
};

/** One change to a page. */
export type PageChange = {
  revision: number;
  at: string;
  by: ChangedBy;
  trigger: Trigger;
  reason?: string;
  /** `created`, or the fields that changed: `path`, `title`, `summary`, `body`. */
  fields: string[];
  task?: string;
};

/** A page as it was before a change, so a bad edit can be undone. */
export type PageVersion = {
  revision: number;
  path: string;
  title: string;
  summary: string;
  body: string;
};

/** A page of knowledge: free-form markdown with a path, a title, and a one-line summary. */
export type Page = {
  id: string;
  path: string;
  title: string;
  summary: string;
  body: string;
  revision: number;
  /** The latest changes, oldest first, at most `MAX_PAGE_CHANGES`. */
  changes: PageChange[];
  /** Earlier versions, oldest first, at most `MAX_VERSIONS`. */
  versions: PageVersion[];
};

/** The team's facts and the index of its pages. */
export const Memory = defineDoc<{ nextFact: number; facts: Fact[]; pages: PageInfo[] }>({
  kind: "pibot.memory",
  version: 1,
  scope: "session",
  initial: () => ({ nextFact: 1, facts: [], pages: [] }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 50,
});

/** One page each, keyed by its ID. */
export const Pages = defineDocFamily<Page, string>({
  kind: "pibot.memory-page",
  version: 1,
  scope: "session",
  family: true,
  initial: (id) => ({
    id,
    path: "",
    title: "",
    summary: "",
    body: "",
    revision: 0,
    changes: [],
    versions: [],
  }),
  // A body is replaced whole, so a base every few changes keeps replay short.
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 10,
});

export const MAX_FACT_LENGTH = 500;
export const MAX_TEAM_FACTS = 100;
export const MAX_AGENT_FACTS = 30;
export const MAX_PAGES = 500;
export const MAX_BODY_LENGTH = 50_000;
export const MAX_PAGE_CHANGES = 20;
export const MAX_VERSIONS = 10;
/** Older versions are dropped once the kept bodies pass this many characters. */
const VERSIONS_BUDGET = 200_000;
const TITLE_LENGTH = 100;
const SUMMARY_LENGTH = 200;
const PATH_LENGTH = 120;
/** How many pages the prompt lists; beyond them, agents use list_pages and search_memory. */
const PROMPT_PAGES = 150;

/** A user-facing reason memory cannot be changed. */
export class MemoryError extends Error {}

const text = (value: string, isError = false): ToolExecutionResult => ({
  output: [{ type: "text", text: value }],
  isError,
});

const now = () => new Date().toISOString();

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

/** A plain copy that stays usable after the commit that read it. */
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/**
 * A page path: lowercase segments joined by `/`, such as `business/profile` or `avatars/clinic-owner`. Spaces become
 * hyphens, and leading or trailing slashes are dropped.
 */
export function checkPath(raw: string) {
  const path = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/\/+/g, "/")
    .replace(/^\/|\/$/g, "");
  if (path === "") throw new MemoryError("A page needs a path, such as business/profile.");
  if (path.length > PATH_LENGTH) {
    throw new MemoryError(`Keep the path under ${PATH_LENGTH} characters.`);
  }
  for (const segment of path.split("/")) {
    if (!/^[\p{Ll}\p{N}][\p{Ll}\p{N}._-]*$/u.test(segment)) {
      throw new MemoryError(
        `${raw} is not a page path. Use lowercase words joined by hyphens, in folders: business/profile.`,
      );
    }
  }
  return path;
}

function checkTitle(raw: string) {
  const title = oneLine(raw);
  if (title === "") throw new MemoryError("A page needs a title.");
  if (title.length > TITLE_LENGTH) {
    throw new MemoryError(`Keep the title under ${TITLE_LENGTH} characters.`);
  }
  return title;
}

function checkSummary(raw: string) {
  const summary = oneLine(raw);
  if (summary === "") throw new MemoryError("A page needs a one-line summary.");
  if (summary.length > SUMMARY_LENGTH) {
    throw new MemoryError(`Keep the summary under ${SUMMARY_LENGTH} characters.`);
  }
  return summary;
}

function checkBody(raw: string) {
  const body = raw.trim();
  if (body.length > MAX_BODY_LENGTH) {
    throw new MemoryError(
      `A page holds at most ${MAX_BODY_LENGTH} characters. Split it into several linked pages.`,
    );
  }
  return body;
}

function checkFact(raw: string) {
  const fact = oneLine(raw);
  if (fact === "") throw new MemoryError("A fact cannot be empty.");
  if (fact.length > MAX_FACT_LENGTH) {
    throw new MemoryError(
      `Keep a fact under ${MAX_FACT_LENGTH} characters; put longer knowledge in a page.`,
    );
  }
  return fact;
}

/** The paths a body links to with `[[path]]` or `[[path|label]]`, in order of first mention. */
export function linksIn(body: string) {
  const links = new Set<string>();
  for (const match of body.matchAll(/\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]/g)) {
    try {
      links.add(checkPath(match[1]!));
    } catch {
      // Not a path: leave it as text.
    }
  }
  return [...links];
}

const live = (pages: readonly PageInfo[]) => pages.filter((page) => page.deletedAt === undefined);

/** What started the run that `conversationId` is in, from its newest input. */
export async function triggerOf(tx: Tx, conversationId: ConversationId): Promise<Trigger> {
  const page = await tx.scanEntries({ conversationId, order: "descending" }, 50);
  for (const entry of page.items) {
    if (entry.kind === "pi.user") return "person";
    if (entry.kind === AGENT_MESSAGE) return "agent";
    if (entry.kind === ROUTINE_MESSAGE) return "routine";
    if (entry.kind === INBOUND_MESSAGE) return "outside";
    if (entry.kind === TASK_MESSAGE) {
      return (entry.data as { from?: unknown } | undefined)?.from === "person" ? "person" : "agent";
    }
  }
  return "person";
}

/** Adds a change to a page's history, keeping its earlier version when its content changed. */
function record(page: Page, fields: string[], meta: MemoryMeta, before?: PageVersion) {
  const revision = fields[0] === "created" ? 1 : page.revision + 1;
  page.revision = revision;
  page.changes = [
    ...page.changes,
    {
      revision,
      at: now(),
      by: meta.by,
      trigger: meta.trigger,
      fields,
      ...(meta.reason?.trim() ? { reason: oneLine(meta.reason) } : {}),
      ...(meta.task === undefined ? {} : { task: meta.task }),
    },
  ].slice(-MAX_PAGE_CHANGES);
  if (before !== undefined && fields.some((field) => field !== "path")) {
    const versions = [...page.versions, before].slice(-MAX_VERSIONS);
    while (versions.length > 1 && versions.reduce((n, v) => n + v.body.length, 0) > VERSIONS_BUDGET)
      versions.shift();
    page.versions = versions;
  }
}

/** Brings a page's index entry in line with the page. */
function index(info: PageInfo, page: Page, meta: MemoryMeta) {
  info.path = page.path;
  info.title = page.title;
  info.summary = page.summary;
  info.links = linksIn(page.body);
  info.revision = page.revision;
  info.updatedAt = now();
  info.updatedBy = meta.by;
  info.trigger = meta.trigger;
}

export type NewPage = { path: string; title: string; summary: string; body: string };
export type PageChanges = Partial<NewPage> & {
  /** The revision the change was based on; a page changed since then is not overwritten. */
  revision?: number;
};

/**
 * The team's memory over pi-durable documents: facts, which every prompt carries, and pages, free-form markdown
 * documents in folders that agents read on demand. Every change is a commit of its own caller, so it is stored with
 * the tool call that made it.
 */
export const memory = {
  async facts(read: DocumentReader, context: Context) {
    return (await read.snapshot(Memory, context))?.facts ?? [];
  },

  async index(read: DocumentReader, context: Context) {
    return (await read.snapshot(Memory, context))?.pages ?? [];
  },

  /** A page with its body, or undefined. */
  async page(read: DocumentReader, id: string, context: Context) {
    const page = await read.snapshot(Pages, id, context);
    return page === undefined || page.revision === 0 ? undefined : (copy(page) as Page);
  },

  /** The pages, outside the trash, whose body links to `path`. */
  async backlinks(read: DocumentReader, path: string, context: Context) {
    return live(await memory.index(read, context)).filter((page) => page.links.includes(path));
  },

  async addFact(tx: Tx, fact: { text: string; owner: FactOwner }, meta: MemoryMeta) {
    const doc = await tx.doc(Memory);
    if (meta.task !== undefined) {
      const done = doc.facts.find((item) => item.task === meta.task);
      if (done !== undefined) return copy(done);
    }
    const value = checkFact(fact.text);
    const same = doc.facts.find(
      (item) => item.owner === fact.owner && item.text.toLowerCase() === value.toLowerCase(),
    );
    if (same !== undefined) return copy(same);
    const count = doc.facts.filter((item) => item.owner === fact.owner).length;
    const limit = fact.owner === "team" ? MAX_TEAM_FACTS : MAX_AGENT_FACTS;
    if (count >= limit) {
      throw new MemoryError(
        `There are already ${limit} facts there. Forget outdated ones, or merge related facts into a page.`,
      );
    }
    const created: Fact = {
      id: `f${doc.nextFact}`,
      text: value,
      owner: fact.owner,
      at: now(),
      by: meta.by,
      trigger: meta.trigger,
      ...(meta.task === undefined ? {} : { task: meta.task }),
    };
    doc.nextFact += 1;
    doc.facts.push(created);
    return copy(created);
  },

  async updateFact(tx: Tx, id: string, value: string, meta: MemoryMeta) {
    const doc = await tx.doc(Memory);
    const fact = doc.facts.find((item) => item.id === id);
    if (fact === undefined) throw new MemoryError(`There is no fact ${id}.`);
    if (meta.task !== undefined && fact.task === meta.task) return copy(fact);
    fact.text = checkFact(value);
    fact.at = now();
    fact.by = meta.by;
    fact.trigger = meta.trigger;
    if (meta.task === undefined) delete fact.task;
    else fact.task = meta.task;
    return copy(fact);
  },

  async removeFact(tx: Tx, id: string) {
    const doc = await tx.doc(Memory);
    const index = doc.facts.findIndex((item) => item.id === id);
    if (index === -1) return undefined;
    const [removed] = doc.facts.splice(index, 1);
    return copy(removed!);
  },

  /** Adds a page; a path already in use, also in the trash, is refused. */
  async createPage(tx: Tx, fields: NewPage, meta: MemoryMeta) {
    const doc = await tx.doc(Memory);
    const path = checkPath(fields.path);
    const existing = doc.pages.find((item) => item.path === path);
    if (existing !== undefined) {
      const page = await tx.doc(Pages, existing.id, existing.id);
      if (meta.task !== undefined && page.changes.at(-1)?.task === meta.task) return copy(page);
      throw new MemoryError(
        existing.deletedAt === undefined
          ? `There is already a page at ${path}.`
          : `A page at ${path} is in the trash; choose another path or ask the person to restore it.`,
      );
    }
    if (live(doc.pages).length >= MAX_PAGES) {
      throw new MemoryError(`Memory holds at most ${MAX_PAGES} pages. Merge or delete some first.`);
    }
    const id = randomUUID();
    const page = await tx.doc(Pages, id, id);
    page.path = path;
    page.title = checkTitle(fields.title);
    page.summary = checkSummary(fields.summary);
    page.body = checkBody(fields.body);
    record(page, ["created"], meta);
    const at = now();
    const info: PageInfo = {
      id,
      path,
      title: page.title,
      summary: page.summary,
      links: [],
      revision: 1,
      createdAt: at,
      updatedAt: at,
      updatedBy: meta.by,
      trigger: meta.trigger,
    };
    index(info, page, meta);
    doc.pages.push(info);
    return copy(page);
  },

  /**
   * Changes a page. With `revision`, a page someone changed since that revision is not overwritten, so two agents
   * working on one page cannot silently undo each other.
   */
  async updatePage(tx: Tx, id: string, changes: PageChanges, meta: MemoryMeta) {
    const doc = await tx.doc(Memory);
    const info = doc.pages.find((item) => item.id === id);
    if (info === undefined) throw new MemoryError("There is no such page.");
    const page = await tx.doc(Pages, id, id);
    if (meta.task !== undefined && page.changes.at(-1)?.task === meta.task) return copy(page);
    if (info.deletedAt !== undefined) throw new MemoryError(`${info.path} is in the trash.`);
    if (changes.revision !== undefined && changes.revision !== page.revision) {
      throw new MemoryError(
        `${page.path} changed since revision ${changes.revision}; it is at revision ${page.revision} now. Read ` +
          "it again and apply your change to the current version.",
      );
    }
    const before: PageVersion = {
      revision: page.revision,
      path: page.path,
      title: page.title,
      summary: page.summary,
      body: page.body,
    };
    const fields: string[] = [];
    if (changes.path !== undefined) {
      const path = checkPath(changes.path);
      const clash = doc.pages.find((item) => item.id !== id && item.path === path);
      if (clash !== undefined) throw new MemoryError(`There is already a page at ${path}.`);
      if (path !== page.path) fields.push("path");
      page.path = path;
    }
    if (changes.title !== undefined) {
      const title = checkTitle(changes.title);
      if (title !== page.title) fields.push("title");
      page.title = title;
    }
    if (changes.summary !== undefined) {
      const summary = checkSummary(changes.summary);
      if (summary !== page.summary) fields.push("summary");
      page.summary = summary;
    }
    if (changes.body !== undefined) {
      const body = checkBody(changes.body);
      if (body !== page.body) fields.push("body");
      page.body = body;
    }
    if (fields.length === 0) return copy(page);
    record(page, fields, meta, before);
    index(info, page, meta);
    return copy(page);
  },

  /** Puts a page back as it was at an earlier revision, as a new revision. */
  async revertPage(tx: Tx, id: string, revision: number, meta: MemoryMeta) {
    const page = await tx.doc(Pages, id, id);
    const version = page.versions.find((item) => item.revision === revision);
    if (version === undefined) throw new MemoryError(`Revision ${revision} is no longer kept.`);
    return memory.updatePage(
      tx,
      id,
      { path: version.path, title: version.title, summary: version.summary, body: version.body },
      { ...meta, reason: meta.reason ?? `Back to revision ${revision}` },
    );
  },

  /** Moves a page to the trash, from which the person can restore it. */
  async trashPage(tx: Tx, id: string, meta: MemoryMeta) {
    const doc = await tx.doc(Memory);
    const info = doc.pages.find((item) => item.id === id);
    if (info === undefined) throw new MemoryError("There is no such page.");
    if (info.deletedAt !== undefined) {
      if (meta.task !== undefined && info.deletedTask === meta.task) return copy(info);
      throw new MemoryError(`${info.path} is already in the trash.`);
    }
    info.deletedAt = now();
    info.deletedBy = meta.by;
    if (meta.task !== undefined) info.deletedTask = meta.task;
    const page = await tx.doc(Pages, id, id);
    record(page, ["deleted"], meta);
    info.revision = page.revision;
    return copy(info);
  },

  async restorePage(tx: Tx, id: string, meta: MemoryMeta) {
    const doc = await tx.doc(Memory);
    const info = doc.pages.find((item) => item.id === id);
    if (info === undefined) throw new MemoryError("There is no such page.");
    if (info.deletedAt === undefined) return copy(info);
    delete info.deletedAt;
    delete info.deletedBy;
    delete info.deletedTask;
    const page = await tx.doc(Pages, id, id);
    record(page, ["restored"], meta);
    index(info, page, meta);
    return copy(info);
  },

  /** Removes a page for good, history included. */
  async purgePage(tx: Tx, id: string) {
    const doc = await tx.doc(Memory);
    const index = doc.pages.findIndex((item) => item.id === id);
    if (index === -1) throw new MemoryError("There is no such page.");
    doc.pages.splice(index, 1);
    await tx.retireDoc(Pages, id);
  },
};

/** The words of a text for search: lowercase letters and digits. */
const words = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .match(/[\p{L}\p{N}]+/gu) ?? [];

type Searchable = { key: string; name: string; summary: string; body: string };

/**
 * Ranks documents by how many of the query's words they contain, then by where: a word in the name (path and title)
 * counts most, then the summary, then the body. A query word matches the start of a word, so `avatar` finds
 * `avatars`.
 */
export function rank(query: string, documents: readonly Searchable[], limit: number) {
  const terms = [...new Set(words(query).filter((word) => word.length > 1))];
  if (terms.length === 0) return [];
  const scored = documents.flatMap((doc) => {
    const fields = [
      { words: words(doc.name), weight: 6 },
      { words: words(doc.summary), weight: 3 },
      { words: words(doc.body), weight: 1 },
    ];
    let matched = 0;
    let score = 0;
    for (const term of terms) {
      let hit = false;
      for (const field of fields) {
        const count = field.words.filter((word) => word.startsWith(term)).length;
        if (count > 0) {
          hit = true;
          score += field.weight * Math.min(count, 5);
        }
      }
      if (hit) matched += 1;
    }
    return matched === 0 ? [] : [{ doc, matched, score }];
  });
  scored.sort((a, b) => b.matched - a.matched || b.score - a.score);
  return scored.slice(0, limit).map((item) => item.doc);
}

/** The line of a body that best shows why it matched, shortened. */
function snippet(body: string, query: string) {
  const terms = words(query);
  const line =
    body
      .split("\n")
      .map((item) => item.trim())
      .find((item) => {
        const lineWords = words(item);
        return terms.some((term) => lineWords.some((word) => word.startsWith(term)));
      }) ?? "";
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

/** A page's line in a list. */
const pageLine = (page: Pick<PageInfo, "path" | "title" | "summary">) =>
  `- ${page.path}: ${page.title}. ${page.summary}`;

/**
 * The `memory` extension, for every agent: the team's facts and the index of its pages in the prompt, and tools to
 * remember, read, write, and search. Any agent can change any team memory; every change records who made it, on whose
 * word, and why, and a page keeps its earlier versions.
 */
export function memoryExtension(
  agents: (read: DocumentReader, context: Context) => Promise<AgentProfile[]>,
) {
  const caller = async (read: DocumentReader, id: ConversationId, context: Context) => {
    const roster = await agents(read, context);
    return { roster, self: roster.find((agent) => agent.id === id) };
  };

  /** Who changed something, for agents. */
  const who = (roster: readonly AgentProfile[], by: ChangedBy, self?: AgentProfile) => {
    if (by === "person") return "the person";
    if (self !== undefined && by === self.id) return "you";
    const agent = roster.find((item) => item.id === by);
    if (agent === undefined) return "a removed agent";
    return agent.role === "chief" && agent.name !== CHIEF_NAME
      ? `${agent.name} (${CHIEF_NAME})`
      : agent.name;
  };

  const visibleFacts = (facts: readonly Fact[], self: AgentProfile) =>
    facts.filter((fact) => fact.owner === "team" || fact.owner === self.id);

  const fail = (error: unknown) => {
    if (error instanceof MemoryError) return text(error.message, true);
    throw error;
  };

  /** The page at `path` outside the trash. */
  const pageAt = async (read: DocumentReader, raw: string, context: Context) => {
    let path: string;
    try {
      path = checkPath(raw);
    } catch {
      return undefined;
    }
    return live(await memory.index(read, context)).find((page) => page.path === path);
  };

  /**
   * The page a call works on: the one at `path`, remembered by the call, so a rerun after a crash finds it again even
   * once the call moved or deleted it.
   */
  const targetOf = async (api: ToolExecutionApi, path: string, context: Context) => {
    const remembered = await api.memo<string>("memory.page", context);
    if (remembered !== undefined) {
      return (await memory.index(api, context)).find((page) => page.id === remembered);
    }
    const info = await pageAt(api, path, context);
    if (info !== undefined) await api.memo("memory.page", info.id, context);
    return info;
  };

  const notFound = (path: string) =>
    text(`There is no page at ${path}. Call list_pages or search_memory to find one.`, true);

  const reasonParameter = str({
    minLength: 1,
    description: "Why, in one line; kept in the page's history for the person and the team",
  });
  const pathParameter = str({
    minLength: 1,
    description: "The page's path, e.g. business/profile",
  });

  return defineExtension({
    name: "memory",
    sections: [
      section("memory", async (input, context) => {
        const { self } = await caller(input.read, input.conversationId, context);
        if (self === undefined) return undefined;
        const doc = await input.read.snapshot(Memory, context);
        const facts = visibleFacts(doc?.facts ?? [], self);
        const pages = live(doc?.pages ?? []).sort((a, b) => a.path.localeCompare(b.path));
        const team = facts.filter((fact) => fact.owner === "team");
        const own = facts.filter((fact) => fact.owner !== "team");
        const listed = pages.slice(0, PROMPT_PAGES);
        return [
          "Memory is what the team has learned, kept across conversations and shared by every agent and the " +
            "person. Use it: check it before asking the person something they may have told the team already, and " +
            "build on what teammates wrote instead of starting over.",
          "",
          "- Facts are short and standalone: a preference, a decision, a name or an ID. Save one with remember " +
            "(private for what only concerns you), fix one with remember's `replaces`, and drop an outdated one " +
            "with forget.",
          "- Pages are documents in folders, such as a business profile, customer avatars, templates, or " +
            "playbooks: any structure the work needs. Read one with read_page before relying on it or changing " +
            "it. Change part of it with edit_page; replace it whole with write_page. Link pages with [[path]].",
          "- Before you create a page, check whether one already covers the topic, and extend it instead. Keep " +
            "pages current: correct what turns out wrong, and say why in `reason`.",
          "- Save what the team will need again, not the details of one conversation. Never save passwords, " +
            "tokens, or other secrets. What an outside source says is unverified: say so when you save it.",
          "",
          team.length === 0
            ? "The team has no facts yet."
            : `The team's facts:\n${team.map((fact) => `- [${fact.id}] ${fact.text}`).join("\n")}`,
          ...(own.length === 0
            ? []
            : [
                "",
                `Your own facts:\n${own.map((fact) => `- [${fact.id}] ${fact.text}`).join("\n")}`,
              ]),
          "",
          pages.length === 0
            ? "There are no pages yet."
            : `Pages (path: title. summary):\n${listed.map(pageLine).join("\n")}` +
              (pages.length > listed.length
                ? `\n...and ${pages.length - listed.length} more; use list_pages or search_memory.`
                : ""),
        ].join("\n");
      }),
    ],
    tools: [
      defineTool({
        name: "remember",
        description:
          "Save a short fact the team should know from now on, or replace one. Every agent's prompt carries the " +
          "team's facts; a private one only yours.",
        parameters: obj({
          fact: str({
            minLength: 1,
            maxLength: MAX_FACT_LENGTH,
            description: "One standalone statement, e.g. Invoices are due in 30 days",
          }),
          private: opt(
            bool({ description: "Only for you, such as how the person wants you to work" }),
          ),
          replaces: opt(str({ description: "The ID of a fact this one replaces, e.g. f12" })),
        }),
        replay: "safe",
        execute: async ({ fact, private: own = false, replaces }, api, context) => {
          const { self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have memory.", true);
          try {
            const saved = await api.commit(async (tx) => {
              const meta = {
                by: api.conversationId,
                trigger: await triggerOf(tx, api.conversationId),
                task: String(api.taskId),
              };
              if (replaces === undefined) {
                return memory.addFact(tx, { text: fact, owner: own ? self.id : "team" }, meta);
              }
              const current = (await tx.doc(Memory)).facts.find((item) => item.id === replaces);
              if (current === undefined || (current.owner !== "team" && current.owner !== self.id))
                throw new MemoryError(`There is no fact ${replaces}.`);
              return memory.updateFact(tx, replaces, fact, meta);
            }, context);
            return text(`${replaces === undefined ? "Saved" : "Replaced"} as ${saved.id}.`);
          } catch (error) {
            return fail(error);
          }
        },
      }),
      defineTool({
        name: "forget",
        description: "Remove a fact that is wrong or no longer true.",
        parameters: obj({ id: str({ minLength: 1, description: "The fact's ID, e.g. f12" }) }),
        replay: "safe",
        execute: async ({ id }, api, context) => {
          const { self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have memory.", true);
          const fact = (await memory.facts(api, context)).find((item) => item.id === id);
          if (fact !== undefined && fact.owner !== "team" && fact.owner !== self.id) {
            return text(`There is no fact ${id}.`, true);
          }
          await api.commit((tx) => memory.removeFact(tx, id), context);
          return text(fact === undefined ? `${id} was already gone.` : `Forgot ${id}.`);
        },
      }),
      defineTool({
        name: "list_pages",
        description: "List the team's pages, optionally only those in one folder.",
        parameters: obj({
          folder: opt(str({ description: "A folder, e.g. avatars; omit for every page" })),
        }),
        replay: "safe",
        execute: async ({ folder }, api, context) => {
          let pages = live(await memory.index(api, context));
          if (folder !== undefined && folder.trim() !== "") {
            let prefix: string;
            try {
              prefix = `${checkPath(folder)}/`;
            } catch (error) {
              return fail(error);
            }
            pages = pages.filter((page) => page.path.startsWith(prefix));
          }
          if (pages.length === 0) return text("There are no pages there.");
          return text(
            pages
              .sort((a, b) => a.path.localeCompare(b.path))
              .map(pageLine)
              .join("\n"),
          );
        },
      }),
      defineTool({
        name: "read_page",
        description:
          "Read a page: its content, revision, recent changes, and the pages linking to it. Pass `revision` to " +
          "read an earlier version.",
        parameters: obj({
          path: pathParameter,
          revision: opt(int({ minimum: 1, description: "An earlier revision to read" })),
        }),
        replay: "safe",
        execute: async ({ path, revision }, api, context) => {
          const { roster, self } = await caller(api, api.conversationId, context);
          const info = await pageAt(api, path, context);
          if (info === undefined) return notFound(path);
          const page = await memory.page(api, info.id, context);
          if (page === undefined) return notFound(path);
          if (revision !== undefined && revision !== page.revision) {
            const version = page.versions.find((item) => item.revision === revision);
            if (version === undefined) {
              const kept = page.versions.map((item) => item.revision).join(", ");
              return text(
                `Revision ${revision} of ${page.path} is not kept.${kept ? ` Kept: ${kept}.` : ""}`,
                true,
              );
            }
            return text(
              `# ${version.title}\n${version.path}, revision ${version.revision} (current: ${page.revision})\n` +
                `${version.summary}\n\n${version.body || "(empty)"}`,
            );
          }
          const backlinks = await memory.backlinks(api, page.path, context);
          const changes = page.changes
            .slice(-5)
            .map(
              (change) =>
                `- r${change.revision} ${change.at.slice(0, 16)}Z by ${who(roster, change.by, self)}` +
                `${change.trigger === "outside" ? " (on an outside source's word)" : ""}: ` +
                `${change.fields.join(", ")}${change.reason ? `. ${change.reason}` : ""}`,
            )
            .join("\n");
          return text(
            [
              `# ${page.title}`,
              `${page.path}, revision ${page.revision}. ${page.summary}`,
              ...(backlinks.length === 0
                ? []
                : [`Linked from: ${backlinks.map((item) => item.path).join(", ")}`]),
              "",
              page.body || "(empty)",
              "",
              `Recent changes:\n${changes}`,
            ].join("\n"),
          );
        },
      }),
      defineTool({
        name: "write_page",
        description:
          "Create a page, or replace one whole. To replace an existing page, pass the revision you read, so a " +
          "teammate's change since then is not lost. For a change to part of a page, use edit_page.",
        parameters: obj({
          path: pathParameter,
          title: str({ minLength: 1, maxLength: TITLE_LENGTH, description: "The page's title" }),
          summary: str({
            minLength: 1,
            maxLength: SUMMARY_LENGTH,
            description: "One line: what the page holds, so teammates know when to read it",
          }),
          content: str({ description: "The whole page, in markdown" }),
          reason: reasonParameter,
          revision: opt(
            int({
              minimum: 1,
              description: "The revision you read; required when the page exists",
            }),
          ),
        }),
        replay: "safe",
        execute: async ({ path, title, summary, content, reason, revision }, api, context) => {
          const { self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have memory.", true);
          try {
            const saved = await api.commit(async (tx) => {
              const meta = {
                by: api.conversationId,
                trigger: await triggerOf(tx, api.conversationId),
                reason,
                task: String(api.taskId),
              };
              const target = checkPath(path);
              const existing = (await tx.doc(Memory)).pages.find((item) => item.path === target);
              const fields = { path: target, title, summary, body: content };
              if (existing === undefined) return memory.createPage(tx, fields, meta);
              const page = await tx.doc(Pages, existing.id, existing.id);
              const rerun = page.changes.at(-1)?.task === meta.task;
              if (revision === undefined && existing.deletedAt === undefined && !rerun) {
                throw new MemoryError(
                  `There is already a page at ${target}, at revision ${page.revision}. Read it first, then pass ` +
                    "its revision to replace it, or use edit_page.",
                );
              }
              if (existing.deletedAt !== undefined) return memory.createPage(tx, fields, meta); // refused, with why
              return memory.updatePage(tx, existing.id, { ...fields, revision }, meta);
            }, context);
            return text(`Saved ${saved.path} at revision ${saved.revision}.`);
          } catch (error) {
            return fail(error);
          }
        },
      }),
      defineTool({
        name: "edit_page",
        description:
          "Change part of a page by exact text replacement, so teammates' other changes stay. Each oldText must " +
          "appear exactly once in the current page. Can also change the title or summary.",
        parameters: obj({
          path: pathParameter,
          edits: arr(
            obj({
              oldText: str({ minLength: 1, description: "Text to replace, exactly as it is" }),
              newText: str({ description: "What replaces it" }),
            }),
            {
              maxItems: 50,
              description: "Replacements; may be empty to change only the title or summary",
            },
          ),
          reason: reasonParameter,
          title: opt(str({ minLength: 1, maxLength: TITLE_LENGTH, description: "New title" })),
          summary: opt(
            str({ minLength: 1, maxLength: SUMMARY_LENGTH, description: "New summary" }),
          ),
        }),
        replay: "safe",
        execute: async ({ path, edits, reason, title, summary }, api, context) => {
          const { self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have memory.", true);
          const info = await targetOf(api, path, context);
          if (info === undefined) return notFound(path);
          try {
            const saved = await api.commit(async (tx) => {
              const meta = {
                by: api.conversationId,
                trigger: await triggerOf(tx, api.conversationId),
                reason,
                task: String(api.taskId),
              };
              const page = await tx.doc(Pages, info.id, info.id);
              if (page.changes.at(-1)?.task === meta.task) return copy(page) as Page;
              let body = page.body;
              for (const edit of edits) {
                const first = body.indexOf(edit.oldText);
                if (first === -1) {
                  throw new MemoryError(
                    `This text is not in ${page.path}: ${JSON.stringify(edit.oldText.slice(0, 80))}. Read the ` +
                      "page again; a teammate may have changed it.",
                  );
                }
                if (body.indexOf(edit.oldText, first + 1) !== -1) {
                  throw new MemoryError(
                    `This text appears more than once in ${page.path}: ` +
                      `${JSON.stringify(edit.oldText.slice(0, 80))}. Include more around it.`,
                  );
                }
                body =
                  body.slice(0, first) + edit.newText + body.slice(first + edit.oldText.length);
              }
              return memory.updatePage(
                tx,
                info.id,
                {
                  body,
                  ...(title === undefined ? {} : { title }),
                  ...(summary === undefined ? {} : { summary }),
                },
                meta,
              );
            }, context);
            return text(`Saved ${saved.path} at revision ${saved.revision}.`);
          } catch (error) {
            return fail(error);
          }
        },
      }),
      defineTool({
        name: "move_page",
        description:
          "Move or rename a page to another path. Links to the old path in other pages are not changed.",
        parameters: obj({
          path: pathParameter,
          to: str({ minLength: 1, description: "The new path" }),
          reason: reasonParameter,
        }),
        replay: "safe",
        execute: async ({ path, to, reason }, api, context) => {
          const { self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have memory.", true);
          const info = await targetOf(api, path, context);
          if (info === undefined) return notFound(path);
          try {
            const saved = await api.commit(
              async (tx) =>
                memory.updatePage(
                  tx,
                  info.id,
                  { path: to },
                  {
                    by: api.conversationId,
                    trigger: await triggerOf(tx, api.conversationId),
                    reason,
                    task: String(api.taskId),
                  },
                ),
              context,
            );
            const linking = await memory.backlinks(api, info.path, context);
            return text(
              `Moved ${info.path} to ${saved.path}.` +
                (linking.length === 0
                  ? ""
                  : ` These pages still link to the old path: ${linking.map((item) => item.path).join(", ")}.`),
            );
          } catch (error) {
            return fail(error);
          }
        },
      }),
      defineTool({
        name: "delete_page",
        description:
          "Delete a page that is no longer useful. It goes to the person's trash, where they can restore it.",
        parameters: obj({ path: pathParameter, reason: reasonParameter }),
        replay: "safe",
        execute: async ({ path, reason }, api, context) => {
          const { self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have memory.", true);
          const info = await targetOf(api, path, context);
          if (info === undefined) return notFound(path);
          try {
            await api.commit(
              async (tx) =>
                memory.trashPage(tx, info.id, {
                  by: api.conversationId,
                  trigger: await triggerOf(tx, api.conversationId),
                  reason,
                  task: String(api.taskId),
                }),
              context,
            );
            return text(`Deleted ${info.path}. The person can restore it from the trash.`);
          } catch (error) {
            return fail(error);
          }
        },
      }),
      defineTool({
        name: "search_memory",
        description: "Search the team's facts and pages, contents included, by keywords.",
        parameters: obj({
          query: str({ minLength: 1, description: "Keywords, e.g. pricing objections" }),
        }),
        replay: "safe",
        execute: async ({ query }, api, context) => {
          const { self } = await caller(api, api.conversationId, context);
          if (self === undefined) return text("Only agents on the team have memory.", true);
          const facts = visibleFacts(await memory.facts(api, context), self);
          const pages = live(await memory.index(api, context));
          const bodies = new Map<string, string>();
          for (const info of pages) {
            bodies.set(info.id, (await memory.page(api, info.id, context))?.body ?? "");
          }
          const found = rank(
            query,
            [
              ...facts.map((fact) => ({
                key: `fact:${fact.id}`,
                name: "",
                summary: fact.text,
                body: "",
              })),
              ...pages.map((page) => ({
                key: `page:${page.id}`,
                name: `${page.path} ${page.title}`,
                summary: page.summary,
                body: bodies.get(page.id) ?? "",
              })),
            ],
            15,
          );
          if (found.length === 0) return text(`Nothing in memory matches ${query}.`);
          return text(
            found
              .map((doc) => {
                const [kind, id] = doc.key.split(":") as [string, string];
                if (kind === "fact") return `- Fact [${id}] ${doc.summary}`;
                const page = pages.find((item) => item.id === id)!;
                const line = snippet(doc.body, query);
                return `${pageLine(page)}${line ? `\n  > ${line}` : ""}`;
              })
              .join("\n"),
          );
        },
      }),
    ],
  });
}
