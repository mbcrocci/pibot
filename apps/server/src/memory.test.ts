import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { type ConversationId, MemoryStorage } from "@earendil-works/pi-durable";
import { afterEach, expect, test } from "vite-plus/test";
import { createApp } from "./app.ts";
import { INBOUND_MESSAGE } from "./connectors.ts";
import { AppDatabase } from "./db.ts";
import { linksIn, Memory, memory, rank } from "./memory.ts";
import { Roster } from "./team.ts";
import { Workspace } from "./workspace.ts";

let workspace: Workspace | undefined;
afterEach(async () => {
  await workspace?.close();
  workspace = undefined;
});

async function setup() {
  const faux = fauxProvider({ models: [{ id: "faux-1" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  workspace = await Workspace.open({
    id: "w-test",
    userId: "person",
    storage: new MemoryStorage(),
    models,
    defaultModel: { provider: model.provider, modelId: model.id },
    skillsDir: await mkdtemp(join(tmpdir(), "pibot-skills-")),
    selectable: [{ provider: model.provider, modelId: model.id }],
  });
  const open = workspace;
  const roster = async () => (await open.harness.snapshot(Roster, BACKGROUND_CONTEXT))!.agents;
  const send = async (
    id: ConversationId,
    content: string,
    entry?: { kind: string; data: never },
  ) => {
    const conversation = (await open.harness.conversation(id, BACKGROUND_CONTEXT))!;
    await (
      await conversation.submit(
        { type: "input", content, ...(entry === undefined ? {} : { entry }) },
        BACKGROUND_CONTEXT,
      )
    ).wait(BACKGROUND_CONTEXT);
  };
  const results = async (id: ConversationId) => {
    const conversation = (await open.harness.conversation(id, BACKGROUND_CONTEXT))!;
    const { messages } = await conversation.context(BACKGROUND_CONTEXT);
    return messages
      .filter((message): message is ToolResultMessage => message.role === "toolResult")
      .map((message) => ({
        isError: message.isError,
        text: message.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
      }));
  };
  const system = async (id: ConversationId) => {
    const conversation = (await open.harness.conversation(id, BACKGROUND_CONTEXT))!;
    const { messages } = await conversation.context(BACKGROUND_CONTEXT);
    return JSON.stringify(messages.filter((message) => message.role === "system"));
  };
  const addSpecialist = (name: string) =>
    open.harness.commit(
      (tx) => open.team.createAgent(tx, { name, description: `The ${name}.` }),
      BACKGROUND_CONTEXT,
    );
  const doc = async () => (await open.harness.snapshot(Memory, BACKGROUND_CONTEXT))!;
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  return { faux, open, roster, send, results, system, addSpecialist, doc, call };
}

test("a team fact reaches every agent's prompt, a private one only its own", async () => {
  const { faux, roster, send, results, system, addSpecialist, doc, call } = await setup();
  const [chief] = await roster();
  const writer = await addSpecialist("Copywriter");

  faux.setResponses([
    call("remember", { fact: "The business is a dental clinic in Lisbon." }),
    call("remember", { fact: "Write the person's drafts in British English.", private: true }),
    fauxAssistantMessage("Noted."),
  ]);
  await send(chief!.id, "We run a dental clinic in Lisbon. Use British English.");
  expect(await results(chief!.id)).toEqual([
    { isError: false, text: "Saved as f1." },
    { isError: false, text: "Saved as f2." },
  ]);
  expect((await doc()).facts).toEqual([
    expect.objectContaining({ id: "f1", owner: "team", by: chief!.id, trigger: "person" }),
    expect.objectContaining({ id: "f2", owner: chief!.id }),
  ]);

  faux.setResponses([fauxAssistantMessage("Hello.")]);
  await send(writer.id, "Hi");
  const prompt = await system(writer.id);
  expect(prompt).toContain("[f1] The business is a dental clinic in Lisbon.");
  expect(prompt).not.toContain("British English");
  expect(await system(chief!.id)).toContain("Your own facts:\\n- [f2] Write the person");

  faux.setResponses([
    call("remember", { fact: "The clinic is in Porto.", replaces: "f1" }),
    call("forget", { id: "f2" }),
    fauxAssistantMessage("Updated."),
  ]);
  await send(writer.id, "We moved to Porto");
  // A teammate's private fact is not the writer's to forget.
  expect((await results(writer.id)).slice(-2)).toEqual([
    { isError: false, text: "Replaced as f1." },
    { isError: true, text: "There is no fact f2." },
  ]);
  expect((await doc()).facts.map((fact) => fact.text)).toEqual([
    "The clinic is in Porto.",
    "Write the person's drafts in British English.",
  ]);
});

test("agents build on one page without overwriting each other", async () => {
  const { faux, open, roster, send, results, system, addSpecialist, doc, call } = await setup();
  const [chief] = await roster();
  const writer = await addSpecialist("Copywriter");

  faux.setResponses([
    call("write_page", {
      path: "Business/Profile",
      title: "Business profile",
      summary: "Who we are, what we sell, and to whom.",
      content: "# Offer\nTeeth whitening.\n\n# Audience\nSee [[avatars/busy-parent]].",
      reason: "The person described the business",
    }),
    fauxAssistantMessage("Saved the profile."),
  ]);
  await send(chief!.id, "Write down our business profile");
  expect(await results(chief!.id)).toEqual([
    { isError: false, text: "Saved business/profile at revision 1." },
  ]);
  const [info] = (await doc()).pages;
  expect(info).toMatchObject({
    path: "business/profile",
    links: ["avatars/busy-parent"],
    revision: 1,
    updatedBy: chief!.id,
  });

  faux.setResponses([fauxAssistantMessage("Hi.")]);
  await send(writer.id, "Hi");
  expect(await system(writer.id)).toContain(
    "business/profile: Business profile. Who we are, what we sell, and to whom.",
  );

  faux.setResponses([
    // Replacing a page needs the revision it was read at.
    call("write_page", {
      path: "business/profile",
      title: "Profile",
      summary: "Ours.",
      content: "Nothing",
      reason: "Rewrite",
    }),
    call("edit_page", {
      path: "business/profile",
      edits: [{ oldText: "Teeth whitening.", newText: "Teeth whitening and aligners." }],
      reason: "We also sell aligners",
    }),
    // Written against revision 1, but the edit made it 2.
    call("write_page", {
      path: "business/profile",
      title: "Profile",
      summary: "Ours.",
      content: "Nothing",
      reason: "Rewrite",
      revision: 1,
    }),
    call("write_page", {
      path: "avatars/busy-parent",
      title: "Avatar: busy parent",
      summary: "The parent who books for the whole family.",
      content: "Short on time; books online.",
      reason: "First customer avatar",
    }),
    call("read_page", { path: "avatars/busy-parent" }),
    fauxAssistantMessage("Done."),
  ]);
  await send(writer.id, "We sell aligners too; add an avatar");
  const [replace, edit, stale, avatar, read] = await results(writer.id);
  expect(replace).toEqual({
    isError: true,
    text:
      "There is already a page at business/profile, at revision 1. Read it first, then pass its revision to " +
      "replace it, or use edit_page.",
  });
  expect(edit).toEqual({ isError: false, text: "Saved business/profile at revision 2." });
  expect(stale!.isError).toBe(true);
  expect(stale!.text).toContain("changed since revision 1; it is at revision 2 now");
  expect(avatar).toEqual({ isError: false, text: "Saved avatars/busy-parent at revision 1." });
  expect(read!.text).toContain("Linked from: business/profile");
  expect(read!.text).toContain("Short on time; books online.");

  const page = (await memory.page(open.harness, info!.id, BACKGROUND_CONTEXT))!;
  expect(page.body).toContain("Teeth whitening and aligners.");
  expect(
    page.changes.map(({ revision, by, fields, reason }) => ({ revision, by, fields, reason })),
  ).toEqual([
    {
      revision: 1,
      by: chief!.id,
      fields: ["created"],
      reason: "The person described the business",
    },
    { revision: 2, by: writer.id, fields: ["body"], reason: "We also sell aligners" },
  ]);
  expect(page.versions).toEqual([
    expect.objectContaining({ revision: 1, title: "Business profile" }),
  ]);

  faux.setResponses([
    call("search_memory", { query: "aligner" }),
    call("move_page", { path: "avatars/busy-parent", to: "avatars/parent", reason: "Shorter" }),
    call("delete_page", { path: "avatars/parent", reason: "Not our audience" }),
    fauxAssistantMessage("Done."),
  ]);
  await send(chief!.id, "Tidy up");
  const [, search, move, deleted] = await results(chief!.id);
  expect(search!.text).toContain("- business/profile: Business profile.");
  expect(search!.text).toContain("> Teeth whitening and aligners.");
  expect(move!.text).toBe(
    "Moved avatars/busy-parent to avatars/parent. These pages still link to the old path: business/profile.",
  );
  expect(deleted!.text).toBe("Deleted avatars/parent. The person can restore it from the trash.");
  expect((await doc()).pages.find((item) => item.path === "avatars/parent")).toMatchObject({
    deletedBy: chief!.id,
  });
});

test("a change made on an outside source's word is recorded as such", async () => {
  const { faux, roster, send, doc, call } = await setup();
  const [chief] = await roster();
  faux.setResponses([
    call("remember", { fact: "The supplier raised prices by 5%." }),
    fauxAssistantMessage("Noted."),
  ]);
  await send(chief!.id, "Message from Supplier feed, an outside source", {
    kind: INBOUND_MESSAGE,
    data: { connectorId: "c1", connectorName: "Supplier feed", text: "Prices up 5%" } as never,
  });
  expect((await doc()).facts[0]).toMatchObject({ trigger: "outside" });
});

test("a rerun of the same tool call changes memory once", async () => {
  const { open } = await setup();
  const meta = { by: "person", trigger: "person", task: "task-1" } as const;
  const fields = { path: "a", title: "A", summary: "A page.", body: "Hello" };
  const first = await open.harness.commit(
    (tx) => memory.createPage(tx, fields, meta),
    BACKGROUND_CONTEXT,
  );
  const again = await open.harness.commit(
    (tx) => memory.createPage(tx, fields, meta),
    BACKGROUND_CONTEXT,
  );
  expect(again.id).toBe(first.id);
  const fact = await open.harness.commit(
    (tx) => memory.addFact(tx, { text: "X", owner: "team" }, meta),
    BACKGROUND_CONTEXT,
  );
  const fact2 = await open.harness.commit(
    (tx) => memory.addFact(tx, { text: "Y", owner: "team" }, meta),
    BACKGROUND_CONTEXT,
  );
  expect(fact2.id).toBe(fact.id);
});

test("the person manages memory over the API: trash, restore, and revert", async () => {
  const { open } = await setup();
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

  const created = await request("/memory/pages", "POST", {
    path: "templates/proposal",
    title: "Proposal template",
    summary: "The proposal we send new clients.",
    body: "Dear {{name}},",
  });
  expect(created.status).toBe(201);
  const id = created.json.id as string;
  expect(created.json).toMatchObject({ revision: 1, updatedBy: "person", backlinks: [] });

  const edited = await request(`/memory/pages/${id}`, "PATCH", {
    body: "Hello {{name}},",
    revision: 1,
  });
  expect(edited.json).toMatchObject({ revision: 2, body: "Hello {{name}}," });
  const stale = await request(`/memory/pages/${id}`, "PATCH", { body: "Hi", revision: 1 });
  expect(stale.status).toBe(400);

  const reverted = await request(`/memory/pages/${id}/revert`, "POST", { revision: 1 });
  expect(reverted.json).toMatchObject({ revision: 3, body: "Dear {{name}}," });

  await request(`/memory/pages/${id}`, "DELETE");
  let listed = await request("/memory");
  expect(listed.json).toMatchObject({ pages: [], trash: [expect.objectContaining({ id })] });
  await request(`/memory/pages/${id}/restore`, "POST");
  listed = await request("/memory");
  expect(listed.json).toMatchObject({ pages: [expect.objectContaining({ id })], trash: [] });

  const fact = await request("/memory/facts", "POST", { text: "Prices include VAT." });
  expect(fact).toMatchObject({ status: 201, json: { id: "f1", owner: "team", by: "person" } });
  expect((await request("/memory/facts/f1", "DELETE")).status).toBe(200);
  expect((await request("/memory/facts/f1", "DELETE")).status).toBe(404);

  await request(`/memory/pages/${id}?purge=1`, "DELETE");
  expect((await request(`/memory/pages/${id}`)).status).toBe(404);
  db.close();
});

test("links and search", () => {
  expect(
    linksIn("See [[Avatars/Busy Parent]] and [[business/profile|our profile]], [[not ok!]]"),
  ).toEqual(["avatars/busy-parent", "business/profile"]);
  const found = rank(
    "pricing objections",
    [
      {
        key: "a",
        name: "sales/objections",
        summary: "Common objections.",
        body: "Price is too high.",
      },
      {
        key: "b",
        name: "business/profile",
        summary: "Who we are.",
        body: "Our pricing is simple.",
      },
      { key: "c", name: "avatars/parent", summary: "A parent.", body: "Busy." },
    ],
    10,
  );
  expect(found.map((item) => item.key)).toEqual(["a", "b"]);
});
