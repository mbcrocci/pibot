import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { expect, test } from "vite-plus/test";
import { OAuthCallbacks, presets } from "./connectors.ts";
import { AppDatabase } from "./db.ts";
import { CHIEF_NAME } from "./team.ts";
import { Vault } from "./vault.ts";
import { Workspaces } from "./workspace.ts";

test("a database from before workspaces gives each person a first workspace with their connectors", () => {
  const path = join(mkdtempSync(join(tmpdir(), "pibot-db-")), "app.sqlite");
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE, email TEXT, name TEXT, created_at INTEGER NOT NULL);
    CREATE TABLE connectors (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      record TEXT NOT NULL,
      secrets TEXT,
      inbound_hash TEXT UNIQUE,
      created_at INTEGER NOT NULL
    );
    INSERT INTO users VALUES ('ada', 'chatgpt-ada', NULL, NULL, 1);
    INSERT INTO connectors VALUES ('c1', 'ada', '{}', NULL, 'hash', 2);
  `);
  legacy.close();

  const db = new AppDatabase(path);
  const [first, ...others] = db.workspaces("ada");
  expect(first).toMatchObject({ userId: "ada", name: "Main" });
  expect(others).toEqual([]);
  expect(db.connectors(first!.id).map((row) => row.id)).toEqual(["c1"]);
  expect(db.inboundConnector("hash")).toEqual({ workspaceId: first!.id, id: "c1" });

  // A second workspace has none of the first's connectors, and removing it leaves the first's alone.
  const side = db.createWorkspace("ada", "Side");
  expect(db.connectors(side.id)).toEqual([]);
  db.deleteWorkspace(side.id);
  expect(db.connectors(first!.id)).toHaveLength(1);
  db.close();
});

test("a person's first workspace takes over the data they had before workspaces", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "pibot-data-"));
  const db = new AppDatabase(":memory:");
  const user = db.upsertUser({ subject: "ada" });
  const home = join(dataDir, "users", user.id);
  mkdirSync(join(home, "skills", "tone"), { recursive: true });
  writeFileSync(
    join(home, "skills", "tone", "SKILL.md"),
    "---\nname: tone\ndescription: How we write.\n---\nWarm and short.\n",
  );
  writeFileSync(join(home, "pi-durable.sqlite"), "");
  const second = db.createWorkspace(user.id, "Side");

  const workspaces = new Workspaces({
    db,
    dataDir,
    defaultModel: { provider: "openai", modelId: "gpt-test" },
    connectors: {
      vault: new Vault(randomBytes(32)),
      callbacks: new OAuthCallbacks("http://pibot.test"),
      publicUrl: "http://pibot.test",
      presets: presets({}),
    },
  });
  try {
    // Opening another workspace first leaves the old data for the first one.
    const side = await workspaces.get(second);
    expect(await side.skills.list({ kind: "person" })).toEqual([]);

    const first = db.workspaces(user.id)[0]!;
    const main = await workspaces.get(first);
    expect((await main.skills.list({ kind: "person" })).map((skill) => skill.name)).toEqual([
      "tone",
    ]);
    expect(existsSync(join(home, "pi-durable.sqlite"))).toBe(false);
    expect(existsSync(join(home, "workspaces", first.id, "pi-durable.sqlite"))).toBe(true);
    const [chief] = await main.team.agents(main.harness, BACKGROUND_CONTEXT);
    expect(chief?.name).toBe(CHIEF_NAME);

    // A removed workspace's files go, and it is not opened again.
    await workspaces.remove(second);
    expect(existsSync(join(home, "workspaces", second.id))).toBe(false);
    await expect(workspaces.get(second)).rejects.toThrow("removed");
  } finally {
    await workspaces.close();
    db.close();
  }
});
