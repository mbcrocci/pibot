import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  type FauxResponseFactory,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { type ConversationId, MemoryStorage, type Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { afterEach, expect, test } from "vite-plus/test";
import { createApp } from "./app.ts";
import { AppDatabase } from "./db.ts";
import { Memory, memory } from "./memory.ts";
import {
  MAX_FINISHED,
  MAX_NOTICES,
  MAX_OPEN_PER_OWNER,
  type TaskMessageData,
  Tasks,
} from "./tasks.ts";
import { Roster, TASK_MESSAGE } from "./team.ts";
import { Workspace } from "./workspace.ts";

let workspace: Workspace | undefined;
afterEach(async () => {
  await workspace?.close();
  workspace = undefined;
});

async function setup(storage: Storage = new MemoryStorage()) {
  const faux = fauxProvider({ models: [{ id: "faux-1" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  workspace = await Workspace.open({
    id: "w-test",
    userId: "person",
    storage,
    models,
    defaultModel: { provider: model.provider, modelId: model.id },
    skillsDir: await mkdtemp(join(tmpdir(), "pibot-skills-")),
    selectable: [{ provider: model.provider, modelId: model.id }],
  });
  const open = workspace;
  const roster = async () => (await open.harness.snapshot(Roster, BACKGROUND_CONTEXT))!.agents;

  // Agents answer concurrently once notices start runs, so each agent follows its own script, found by its name in
  // the system prompt.
  const scripts = new Map<string, ReturnType<typeof fauxAssistantMessage>[]>();
  const script = (agent: string, steps: ReturnType<typeof fauxAssistantMessage>[]) => {
    scripts.set(agent, [...(scripts.get(agent) ?? []), ...steps]);
  };
  const router: FauxResponseFactory = (context) => {
    const prompt = JSON.stringify(context);
    for (const [agent, steps] of scripts) {
      if (prompt.includes(`You are ${agent}`) && steps.length > 0) return steps.shift()!;
    }
    return fauxAssistantMessage("(nothing scripted)");
  };
  faux.setResponses(Array.from({ length: 100 }, () => router));
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });

  const conversation = async (id: ConversationId) =>
    (await open.harness.conversation(id, BACKGROUND_CONTEXT))!;
  const send = async (id: ConversationId, content: string) => {
    await (
      await (await conversation(id)).submit({ type: "input", content }, BACKGROUND_CONTEXT)
    ).wait(BACKGROUND_CONTEXT);
  };
  /** Waits until notices are delivered and no agent has work left, twice in a row. */
  const settle = async () => {
    const quiet = async () => {
      await open.tasks.deliver();
      const outbox = (await open.harness.snapshot(Tasks, BACKGROUND_CONTEXT))?.outbox ?? [];
      const graph = await open.harness.watchTaskGraph(BACKGROUND_CONTEXT);
      try {
        return (
          outbox.length === 0 && Object.values(graph.value.tasks).every((task) => task.background)
        );
      } finally {
        await graph.stop();
      }
    };
    let calm = 0;
    for (let round = 0; round < 500 && calm < 2; round++) {
      calm = (await quiet()) ? calm + 1 : 0;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (calm < 2) throw new Error("Tasks did not settle");
  };
  const results = async (id: ConversationId) => {
    const { messages } = await (await conversation(id)).context(BACKGROUND_CONTEXT);
    return messages
      .filter((message): message is ToolResultMessage => message.role === "toolResult")
      .map((message) => ({
        isError: message.isError,
        text: message.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
      }));
  };
  const notices = async (id: ConversationId) =>
    (await (await conversation(id)).context(BACKGROUND_CONTEXT)).entries
      .filter((entry) => entry.kind === TASK_MESSAGE)
      .map((entry) => entry.data as TaskMessageData);
  const addSpecialist = (name: string) =>
    open.harness.commit(
      (tx) => open.team.createAgent(tx, { name, description: `The ${name}.` }),
      BACKGROUND_CONTEXT,
    );
  const tasks = async () => (await open.harness.snapshot(Tasks, BACKGROUND_CONTEXT))!;
  return {
    open,
    roster,
    script,
    call,
    send,
    settle,
    results,
    notices,
    addSpecialist,
    tasks,
  };
}

test("a task goes to its owner, comes back for review, and its result is kept in memory", async () => {
  const { open, roster, script, call, send, settle, results, notices, addSpecialist, tasks } =
    await setup();
  const [chief] = await roster();
  const writer = await addSpecialist("Copywriter");

  script("Chief of Staff", [
    call("create_task", {
      title: "Draft whitening ads",
      brief: "Three short ad variants for teeth whitening.",
      owner: "copywriter",
      review: true,
    }),
    fauxAssistantMessage("Handed it to the Copywriter."),
    // On the notice that it is ready for review.
    call("read_artifact", { task: "t1", name: "ad-copy" }),
    call("update_task", { task: "t1", status: "done", note: "Good" }),
    call("promote_artifact", {
      task: "t1",
      name: "ad-copy",
      path: "copy/whitening-ads",
      title: "Whitening ads",
      summary: "Approved ad copy for teeth whitening.",
    }),
    fauxAssistantMessage("Accepted and saved."),
  ]);
  script("Copywriter", [
    call("update_task", { task: "t1", status: "in_progress" }),
    call("save_artifact", {
      task: "t1",
      name: "Ad Copy",
      title: "Ad copy",
      content: "1. Smile brighter today.",
    }),
    call("update_task", { task: "t1", status: "done", note: "Three variants" }),
    fauxAssistantMessage("Done."),
  ]);

  await send(chief!.id, "Get me ad copy for whitening");
  await settle();

  const [assigned] = await notices(writer.id);
  expect(assigned).toMatchObject({ taskId: "t1", kind: "assigned", from: chief!.id });
  expect(assigned!.text).toContain("Three short ad variants for teeth whitening.");
  expect(assigned!.text).toContain("Chief of Staff reviews it before it is done.");
  expect(await results(writer.id)).toEqual([
    { isError: false, text: "t1 is in progress." },
    { isError: false, text: "Saved ad-copy on t1 at revision 1." },
    {
      isError: false,
      text: "t1 is ready for review; its creator reviews it before it is done.",
    },
  ]);

  // The creator hears when the task needs it, not that it started.
  const told = await notices(chief!.id);
  expect(told.map((notice) => notice.text.split(".")[0])).toEqual([
    'Task t1 "Draft whitening ads" (Copywriter) is now ready for review: Three variants',
  ]);
  expect((await results(chief!.id)).slice(-3)).toEqual([
    {
      isError: false,
      text: "# Ad copy\nt1/ad-copy, revision 1\n\n1. Smile brighter today.",
    },
    { isError: false, text: "t1 is done." },
    { isError: false, text: "Saved it to memory as copy/whitening-ads, revision 1." },
  ]);

  const [task] = (await tasks()).tasks;
  expect(task).toMatchObject({ status: "done", note: "Good", artifacts: ["ad-copy"] });
  const page = (await open.harness.snapshot(Memory, BACKGROUND_CONTEXT))!.pages[0]!;
  expect(page).toMatchObject({ path: "copy/whitening-ads", updatedBy: chief!.id });
  expect((await memory.page(open.harness, page.id, BACKGROUND_CONTEXT))!.body).toBe(
    "1. Smile brighter today.",
  );
  const full = await open.tasks.get(open.harness, "t1");
  expect(full!.artifacts[0]).toMatchObject({ promotedTo: "copy/whitening-ads" });
  // Accepting it told the Copywriter nothing: it would only answer into its own conversation.
  expect(await notices(writer.id)).toHaveLength(1);
});

test("a task waits for the tasks it depends on and then starts with their results", async () => {
  const { open, roster, script, call, settle, notices, addSpecialist, tasks } = await setup();
  const [chief] = await roster();
  const researcher = await addSpecialist("Researcher");
  const create = (title: string, owner: ConversationId, dependsOn: string[] = []) =>
    open.harness.commit(
      (tx) =>
        open.tasks.create(
          tx,
          { title, brief: `${title}, please.`, owner, dependsOn },
          { by: "person" },
        ),
      BACKGROUND_CONTEXT,
    );
  await create("Research competitors", researcher.id);
  await create("Plan the campaign", chief!.id, ["t1"]);
  expect((await tasks()).tasks.map(({ id, delivered }) => ({ id, delivered }))).toEqual([
    { id: "t1", delivered: true },
    { id: "t2", delivered: false },
  ]);

  script("Researcher", [
    call("save_artifact", { task: "t1", name: "findings", content: "Two clinics nearby." }),
    call("update_task", { task: "t1", status: "done", note: "Found two" }),
    fauxAssistantMessage("Done."),
  ]);
  script("Chief of Staff", [fauxAssistantMessage("On it.")]);
  await settle();

  const [planned] = await notices(chief!.id);
  expect(planned).toMatchObject({ taskId: "t2", kind: "assigned", from: researcher.id });
  expect(planned!.text).toContain("Task t2 from the person: Plan the campaign");
  expect(planned!.text).toContain("- t1 Research competitors (artifacts: findings)");
  // The person created both, so no agent hears about their progress.
  expect(await notices(researcher.id)).toHaveLength(1);
});

test("who may change a task, and the limits that keep agents from busying each other", async () => {
  const { open, roster, addSpecialist, tasks } = await setup();
  const [chief] = await roster();
  const writer = await addSpecialist("Writer");
  const editor = await addSpecialist("Editor");
  const commit = <T>(fn: Parameters<typeof open.harness.commit<T>>[0]) =>
    open.harness.commit(fn, BACKGROUND_CONTEXT);
  const attempt = (fn: Parameters<typeof open.harness.commit>[0]) =>
    commit(fn).then(
      () => "ok",
      (error: Error) => error.message,
    );

  await commit((tx) =>
    open.tasks.create(
      tx,
      { title: "Write", brief: "A post.", owner: writer.id, review: true },
      { by: chief!.id },
    ),
  );
  expect(
    await attempt((tx) => open.tasks.update(tx, "t1", { status: "done" }, { by: editor.id })),
  ).toBe("Only t1's owner, its creator, or the Chief of Staff can change it.");
  expect(
    await attempt((tx) => open.tasks.update(tx, "t1", { status: "blocked" }, { by: writer.id })),
  ).toBe("Say in `note` what the task needs to go on.");
  expect(
    await attempt((tx) => open.tasks.update(tx, "t1", { status: "cancelled" }, { by: writer.id })),
  ).toContain("Only its creator or the Chief of Staff can cancel a task.");
  const reviewed = await commit((tx) =>
    open.tasks.update(tx, "t1", { status: "done" }, { by: writer.id }),
  );
  expect(reviewed.status).toBe("review");

  // Subtasks nest at most three deep.
  await commit((tx) =>
    open.tasks.create(
      tx,
      { title: "A", brief: "A", owner: writer.id, parent: "t1" },
      { by: "person" },
    ),
  );
  await commit((tx) =>
    open.tasks.create(
      tx,
      { title: "B", brief: "B", owner: writer.id, parent: "t2" },
      { by: "person" },
    ),
  );
  expect(
    await attempt((tx) =>
      open.tasks.create(
        tx,
        { title: "C", brief: "C", owner: writer.id, parent: "t3" },
        { by: "person" },
      ),
    ),
  ).toBe("Tasks nest at most 3 deep. Add it to a task higher up.");

  // A task that sent MAX_NOTICES goes quiet.
  for (let i = 0; i < MAX_NOTICES + 5; i++) {
    await commit((tx) => open.tasks.comment(tx, "t2", `Note ${i}`, { by: "person" }));
  }
  const t2 = (await tasks()).tasks.find((task) => task.id === "t2")!;
  expect(t2).toMatchObject({ notices: MAX_NOTICES, quiet: true, comments: MAX_NOTICES + 5 });
});

test("reassignment and reopening respect the owner's unfinished-task limit", async () => {
  const { open, roster, addSpecialist } = await setup();
  open.tasks.close();
  const [chief] = await roster();
  const writer = await addSpecialist("Writer");
  const person = { by: "person" } as const;
  const create = (owner: ConversationId) =>
    open.harness.commit(
      (tx) => open.tasks.create(tx, { title: "Write", brief: "A post.", owner }, person),
      BACKGROUND_CONTEXT,
    );
  const update = (id: string, change: { owner?: ConversationId; status?: "done" | "open" }) =>
    open.harness.commit((tx) => open.tasks.update(tx, id, change, person), BACKGROUND_CONTEXT);

  const closed = await create(writer.id);
  await update(closed.id, { status: "done" });
  const other = await create(chief!.id);
  for (let i = 0; i < MAX_OPEN_PER_OWNER; i++) await create(writer.id);
  await expect(update(other.id, { owner: writer.id })).rejects.toThrow("unfinished tasks");
  await expect(update(closed.id, { status: "open" })).rejects.toThrow("unfinished tasks");
});

test("finished dependencies are retained while an unfinished task needs them", async () => {
  const { open, roster } = await setup();
  const [chief] = await roster();
  const meta = { by: chief!.id };
  const create = (dependsOn: string[] = []) =>
    open.harness.commit(
      (tx) =>
        open.tasks.create(
          tx,
          { title: "Work", brief: "Do it.", owner: chief!.id, dependsOn },
          meta,
        ),
      BACKGROUND_CONTEXT,
    );
  const update = (id: string, status: "done" | "open" | "cancelled") =>
    open.harness.commit((tx) => open.tasks.update(tx, id, { status }, meta), BACKGROUND_CONTEXT);
  const first = await create();
  await update(first.id, "done");
  const second = await create();
  const next = await create([first.id, second.id]);
  expect(next.delivered).toBe(false);
  await update(next.id, "cancelled");
  await update(next.id, "open");
  for (let i = 0; i <= MAX_FINISHED; i++) await update((await create()).id, "done");
  expect(await open.tasks.get(open.harness, first.id)).toMatchObject({ status: "done" });
  await update(second.id, "done");
  expect(await open.tasks.get(open.harness, next.id)).toMatchObject({ delivered: true });
});

test("an artifact can only be promoted after the task is accepted", async () => {
  const { open, roster } = await setup();
  const [chief] = await roster();
  const person = { by: "person" } as const;
  const create = await open.harness.commit(
    (tx) =>
      open.tasks.create(
        tx,
        {
          title: "Write",
          brief: "A post.",
          owner: chief!.id,
          review: true,
        },
        person,
      ),
    BACKGROUND_CONTEXT,
  );
  const save = () =>
    open.harness.commit(
      (tx) => open.tasks.saveArtifact(tx, create.id, { name: "post", content: "Draft" }, person),
      BACKGROUND_CONTEXT,
    );
  const promote = () =>
    open.harness.commit(
      (tx) =>
        open.tasks.promote(
          tx,
          create.id,
          "post",
          { path: "copy/post", title: "Post", summary: "Post draft" },
          { ...person, trigger: "person" },
        ),
      BACKGROUND_CONTEXT,
    );
  await save();
  await open.harness.commit(
    (tx) => open.tasks.update(tx, create.id, { status: "review" }, person),
    BACKGROUND_CONTEXT,
  );
  await expect(save()).rejects.toThrow("before changing its artifacts");
  await expect(promote()).rejects.toThrow("before promoting its artifacts");
  await open.harness.commit(
    (tx) => open.tasks.update(tx, create.id, { status: "done" }, person),
    BACKGROUND_CONTEXT,
  );
  await expect(promote()).resolves.toMatchObject({ page: { path: "copy/post" } });
});

test("notices left in the outbox reach their agent after a restart, once", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "pibot-")), "pi-durable.sqlite");
  const first = await setup(await openNodeSqliteStorage(path));
  const writer = await first.addSpecialist("Writer");
  // Queued but not delivered: the process stops before the dispatcher runs.
  first.open.tasks.close();
  await first.open.harness.commit(
    (tx) =>
      first.open.tasks.create(
        tx,
        { title: "Write", brief: "A post.", owner: writer.id },
        { by: "person" },
      ),
    BACKGROUND_CONTEXT,
  );
  expect((await first.tasks()).outbox).toHaveLength(1);
  await first.open.close();
  workspace = undefined;

  const second = await setup(await openNodeSqliteStorage(path));
  second.script("Writer", [fauxAssistantMessage("On it.")]);
  await second.settle();
  expect(await second.notices(writer.id)).toEqual([
    expect.objectContaining({ taskId: "t1", kind: "assigned", from: "person" }),
  ]);
  expect((await second.tasks()).outbox).toEqual([]);
});

test("the person hands out and reviews tasks over the API", async () => {
  const { open, roster, script, settle, notices, addSpecialist } = await setup();
  const [chief] = await roster();
  const writer = await addSpecialist("Writer");
  const db = new AppDatabase(":memory:");
  const user = db.upsertUser({ subject: "person" });
  const cookie = `pibot_session=${db.createSession(user.id)}`;
  const workspaceId = db.workspaces(user.id)[0]!.id;
  const app = createApp({ db, workspaces: { get: async () => open, remove: async () => {} } });
  const request = async (path: string, method = "GET", body?: unknown) => {
    const response = await app.request(`/api/w/${workspaceId}${path}`, {
      method,
      headers: { cookie, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, json: (await response.json()) as Record<string, never> };
  };

  script("Writer", [fauxAssistantMessage("On it."), fauxAssistantMessage("Will do.")]);
  const created = await request("/tasks", "POST", {
    title: "Write a welcome email",
    brief: "Warm, short.",
    ownerId: writer.id,
  });
  expect(created).toMatchObject({
    status: 201,
    json: { id: "t1", owner: writer.id, createdBy: "person", brief: "Warm, short." },
  });
  await settle();
  expect(
    await request("/tasks/t1/comments", "POST", { text: "Mention the parking." }),
  ).toMatchObject({
    status: 200,
    json: { comments: [expect.objectContaining({ text: "Mention the parking." })] },
  });
  await settle();
  expect((await notices(writer.id)).map((notice) => notice.kind)).toEqual(["assigned", "comment"]);

  const reassigned = await request("/tasks/t1", "PATCH", {
    ownerId: chief!.id,
    note: "Chief takes it",
  });
  expect(reassigned.json).toMatchObject({ owner: chief!.id, status: "open" });
  expect((await request("/tasks/t1", "PATCH", { status: "nope" })).status).toBe(400);
  expect((await request("/tasks")).json).toMatchObject({
    tasks: [expect.objectContaining({ id: "t1" })],
  });
  db.close();
});
