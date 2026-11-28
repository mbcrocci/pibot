import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";

/** One of a person's workspaces: a team with its own memory, tasks, skills, connectors, and routines. */
export type WorkspaceInfo = {
  id: string;
  userId: string;
  name: string;
};

/** The longest workspace name. */
export const MAX_WORKSPACE_NAME = 60;

/** The name of the workspace a person starts with. */
export const FIRST_WORKSPACE_NAME = "Main";

export type User = {
  id: string;
  /** The ChatGPT account's stable user ID. */
  subject: string;
  email?: string;
  name?: string;
};

/** How long a sign-in lasts. */
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL UNIQUE,
  email TEXT,
  name TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS workspaces_user ON workspaces (user_id, created_at);
CREATE TABLE IF NOT EXISTS connectors (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  record TEXT NOT NULL,
  secrets TEXT,
  inbound_hash TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS credentials (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL,
  credential TEXT NOT NULL,
  PRIMARY KEY (user_id, provider_id)
);
`;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** A workspace ID, which also marks the workspace's URLs in the web client: `w-` and 12 hex digits. */
const newWorkspaceId = () => `w-${randomBytes(6).toString("hex")}`;

type WorkspaceRow = { id: string; user_id: string; name: string };

const toWorkspace = (row: WorkspaceRow): WorkspaceInfo => ({
  id: row.id,
  userId: row.user_id,
  name: row.name,
});

type UserRow = { id: string; subject: string; email: string | null; name: string | null };

const toUser = (row: UserRow): User => ({
  id: row.id,
  subject: row.subject,
  ...(row.email ? { email: row.email } : {}),
  ...(row.name ? { name: row.name } : {}),
});

/** A stored connector: its JSON record, its secrets encrypted, and the hash of its inbound token, if any. */
export type ConnectorRow = { id: string; record: string; secrets: string | null };

/**
 * The app's own data: the people who signed in, their sessions, their provider tokens, their workspaces, and each
 * workspace's connectors. Agents and their conversations live in each workspace's pi-durable database, not here.
 */
export class AppDatabase {
  readonly #db: DatabaseSync;
  readonly #stores = new Map<string, UserCredentialStore>();

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.#db.exec(SCHEMA);
    this.#migrate();
  }

  /**
   * Brings a database from before workspaces up to date: connectors gain a workspace, every person gets a first
   * workspace, and their connectors move into it.
   */
  #migrate() {
    const columns = this.#db.prepare("PRAGMA table_info(connectors)").all() as { name: string }[];
    if (!columns.some((column) => column.name === "workspace_id")) {
      this.#db.exec(
        "ALTER TABLE connectors ADD COLUMN workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE",
      );
    }
    for (const user of this.users()) this.#ensureWorkspace(user.id);
    this.#db.exec(
      `UPDATE connectors SET workspace_id = (
         SELECT id FROM workspaces WHERE workspaces.user_id = connectors.user_id ORDER BY created_at, rowid LIMIT 1
       ) WHERE workspace_id IS NULL`,
    );
  }

  /** Gives the person their first workspace if they have none. */
  #ensureWorkspace(userId: string) {
    const exists = this.#db
      .prepare("SELECT 1 FROM workspaces WHERE user_id = ? LIMIT 1")
      .get(userId);
    if (exists === undefined) this.createWorkspace(userId, FIRST_WORKSPACE_NAME);
  }

  /** Creates the person on first sign-in; later sign-ins refresh their email and name. */
  upsertUser(identity: Omit<User, "id">): User {
    const row = this.#db
      .prepare(
        `INSERT INTO users (id, subject, email, name, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (subject) DO UPDATE SET email = excluded.email, name = excluded.name
         RETURNING id, subject, email, name`,
      )
      .get(
        randomUUID(),
        identity.subject,
        identity.email ?? null,
        identity.name ?? null,
        Date.now(),
      ) as UserRow;
    this.#ensureWorkspace(row.id);
    return toUser(row);
  }

  users(): User[] {
    return (this.#db.prepare("SELECT id, subject, email, name FROM users").all() as UserRow[]).map(
      toUser,
    );
  }

  /** The person's workspaces, oldest first; the first is where they land. */
  workspaces(userId: string): WorkspaceInfo[] {
    return (
      this.#db
        .prepare(
          "SELECT id, user_id, name FROM workspaces WHERE user_id = ? ORDER BY created_at, rowid",
        )
        .all(userId) as WorkspaceRow[]
    ).map(toWorkspace);
  }

  /** Every person's workspaces, for opening them all at startup. */
  allWorkspaces(): WorkspaceInfo[] {
    return (
      this.#db
        .prepare("SELECT id, user_id, name FROM workspaces ORDER BY created_at, rowid")
        .all() as WorkspaceRow[]
    ).map(toWorkspace);
  }

  /** The workspace with this ID; with `userId`, only if it is that person's. */
  workspace(id: string, userId?: string): WorkspaceInfo | undefined {
    const row = this.#db
      .prepare("SELECT id, user_id, name FROM workspaces WHERE id = ?")
      .get(id) as WorkspaceRow | undefined;
    return row === undefined || (userId !== undefined && row.user_id !== userId)
      ? undefined
      : toWorkspace(row);
  }

  createWorkspace(userId: string, name: string): WorkspaceInfo {
    const row = this.#db
      .prepare(
        "INSERT INTO workspaces (id, user_id, name, created_at) VALUES (?, ?, ?, ?) RETURNING id, user_id, name",
      )
      .get(newWorkspaceId(), userId, name, Date.now()) as WorkspaceRow;
    return toWorkspace(row);
  }

  renameWorkspace(id: string, name: string) {
    this.#db.prepare("UPDATE workspaces SET name = ? WHERE id = ?").run(name, id);
  }

  /** Removes the workspace and its connectors. */
  deleteWorkspace(id: string) {
    this.#db.prepare("DELETE FROM workspaces WHERE id = ?").run(id);
  }

  /** Starts a session and returns its token, which only the cookie holds. */
  createSession(userId: string): string {
    const token = randomBytes(32).toString("base64url");
    this.#db
      .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .run(hash(token), userId, Date.now() + SESSION_TTL_MS);
    return token;
  }

  sessionUser(token: string): User | undefined {
    const row = this.#db
      .prepare(
        `SELECT users.id, users.subject, users.email, users.name FROM sessions
         JOIN users ON users.id = sessions.user_id
         WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
      )
      .get(hash(token), Date.now()) as UserRow | undefined;
    return row === undefined ? undefined : toUser(row);
  }

  deleteSession(token: string) {
    this.#db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash(token));
  }

  /** The workspace's connectors, oldest first. */
  connectors(workspaceId: string): ConnectorRow[] {
    return this.#db
      .prepare(
        "SELECT id, record, secrets FROM connectors WHERE workspace_id = ? ORDER BY created_at, id",
      )
      .all(workspaceId) as ConnectorRow[];
  }

  saveConnector(
    workspace: { readonly id: string; readonly userId: string },
    row: ConnectorRow & { inboundHash?: string | undefined; createdAt: number },
  ) {
    this.#db
      .prepare(
        `INSERT INTO connectors (id, user_id, workspace_id, record, secrets, inbound_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET record = excluded.record, secrets = excluded.secrets,
           inbound_hash = excluded.inbound_hash
         WHERE connectors.workspace_id = excluded.workspace_id`,
      )
      .run(
        row.id,
        workspace.userId,
        workspace.id,
        row.record,
        row.secrets,
        row.inboundHash ?? null,
        row.createdAt,
      );
  }

  deleteConnector(workspaceId: string, id: string) {
    this.#db
      .prepare("DELETE FROM connectors WHERE workspace_id = ? AND id = ?")
      .run(workspaceId, id);
  }

  /** Which workspace's connector an inbound token belongs to, by the token's hash. */
  inboundConnector(tokenHash: string): { workspaceId: string; id: string } | undefined {
    const row = this.#db
      .prepare("SELECT workspace_id, id FROM connectors WHERE inbound_hash = ?")
      .get(tokenHash) as { workspace_id: string | null; id: string } | undefined;
    return row?.workspace_id == null ? undefined : { workspaceId: row.workspace_id, id: row.id };
  }

  /** The person's provider tokens, which their agents' model requests use and refresh. */
  credentialStore(userId: string): CredentialStore {
    let store = this.#stores.get(userId);
    if (store === undefined) {
      // One store per person, so their writes share one serialized line.
      store = new UserCredentialStore(this.#db, userId);
      this.#stores.set(userId, store);
    }
    return store;
  }

  close() {
    this.#db.close();
  }
}

/** One person's credentials. Writes are serialized in-process, which is enough for a single server. */
class UserCredentialStore implements CredentialStore {
  readonly #db: DatabaseSync;
  readonly #userId: string;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(db: DatabaseSync, userId: string) {
    this.#db = db;
    this.#userId = userId;
  }

  async read(providerId: string) {
    return this.#read(providerId);
  }

  async list(): Promise<readonly CredentialInfo[]> {
    const rows = this.#db
      .prepare("SELECT provider_id, credential FROM credentials WHERE user_id = ?")
      .all(this.#userId) as { provider_id: string; credential: string }[];
    return rows.map((row) => ({
      providerId: row.provider_id,
      type: (JSON.parse(row.credential) as Credential).type,
    }));
  }

  modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
  ) {
    return this.#serialize(async () => {
      const current = this.#read(providerId);
      const next = await fn(current);
      if (next === undefined) return current;
      this.#db
        .prepare(
          `INSERT INTO credentials (user_id, provider_id, credential) VALUES (?, ?, ?)
           ON CONFLICT (user_id, provider_id) DO UPDATE SET credential = excluded.credential`,
        )
        .run(this.#userId, providerId, JSON.stringify(next));
      return next;
    });
  }

  delete(providerId: string) {
    return this.#serialize(async () => {
      this.#db
        .prepare("DELETE FROM credentials WHERE user_id = ? AND provider_id = ?")
        .run(this.#userId, providerId);
    });
  }

  #read(providerId: string): Credential | undefined {
    const row = this.#db
      .prepare("SELECT credential FROM credentials WHERE user_id = ? AND provider_id = ?")
      .get(this.#userId, providerId) as { credential: string } | undefined;
    return row === undefined ? undefined : (JSON.parse(row.credential) as Credential);
  }

  #serialize<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#chain.then(task);
    this.#chain = result.catch(() => {});
    return result;
  }
}
