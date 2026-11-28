import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { ConversationId, TaskGraph } from "@earendil-works/pi-durable";
import { Hono, type Context as HonoContext } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import type { SignIn } from "./auth.ts";
import { ConnectorError, type Connectors, type OAuthCallbacks } from "./connectors.ts";
import { type AppDatabase, MAX_WORKSPACE_NAME, type User, type WorkspaceInfo } from "./db.ts";
import { catalog, choiceFor, validateChoice } from "./models.ts";
import { type FactOwner, Memory, MemoryError, memory, type PageChanges } from "./memory.ts";
import { type RoutineChanges, RoutineError } from "./routines.ts";
import { STATUSES, TaskError, type TaskStatus } from "./tasks.ts";
import { MAX_SKILL_BYTES, type SkillFiles, type SkillScope, SkillError, unzip } from "./skills.ts";
import { isAgentIcon, Roster, TeamError } from "./team.ts";
import type { Workspace } from "./workspace.ts";

const SESSION_COOKIE = "pibot_session";
const LOGIN_COOKIE = "pibot_login";
const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

const parseId = (raw: string): ConversationId | undefined => {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id >= 0 ? (id as ConversationId) : undefined;
};

const optionalString = (value: unknown) => (typeof value === "string" ? value : undefined);

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!,
  );

/** The page an OAuth sign-in lands on in the person's browser; it closes itself on success. */
const callbackPage = (title: string, message: string, ok: boolean) =>
  `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<body style="font:15px system-ui;display:grid;place-items:center;height:90vh;margin:0">
<div style="max-width:28rem;text-align:center"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p></div>
${ok ? "<script>setTimeout(() => window.close(), 1500)</script>" : ""}`;

const MAX_INBOUND_BYTES = 64 * 1024;

/** Every workspace keeps its agents and routines running, so a person's count is capped. */
export const MAX_WORKSPACES = 20;

/**
 * A conversation view's window wide enough for the whole transcript: the web client rebuilds the transcript and the
 * system prompt from `entries`, so it needs them all rather than the newest 50.
 */
const WHOLE_TRANSCRIPT = { min: 1_000_000 };

type Env = { Variables: { user: User; workspace: Workspace } };

/**
 * The HTTP API. Everything but health and sign-in needs a session. Work happens under `/w/:workspaceId/`, which must
 * be one of the signed-in person's workspaces, and every route there reads only that workspace, so an agent ID from
 * another workspace is simply not found.
 */
export function createApp(options: {
  db: AppDatabase;
  workspaces: {
    get(workspace: WorkspaceInfo): Promise<Workspace>;
    /** Stops the workspace and deletes it with everything it holds. */
    remove(workspace: WorkspaceInfo): Promise<void>;
  };
  signIn?: SignIn;
  /** Where MCP sign-ins finish; absent in tests without OAuth. */
  callbacks?: OAuthCallbacks;
  secureCookies?: boolean;
}) {
  const { db, workspaces, signIn, callbacks, secureCookies = false } = options;
  const cookie = { httpOnly: true, sameSite: "Lax", path: "/", secure: secureCookies } as const;
  const app = new Hono<Env>().basePath("/api");

  app.get("/health", (c) => c.json({ ok: true }));

  if (signIn !== undefined) {
    const loginId = (c: HonoContext) => getCookie(c, LOGIN_COOKIE);

    // Starts Sign in with ChatGPT and returns the URL to open; poll GET /auth/login for the outcome.
    app.post("/auth/login", async (c) => {
      const previous = loginId(c);
      if (previous !== undefined) signIn.cancel(previous);
      try {
        const { id, url } = await signIn.start();
        setCookie(c, LOGIN_COOKIE, id, { ...cookie, maxAge: 15 * 60 });
        return c.json({ url });
      } catch (error) {
        return c.json({ error: errorMessage(error) }, 500);
      }
    });

    app.get("/auth/login", (c) => {
      const id = loginId(c);
      const state = id === undefined ? ({ status: "idle" } as const) : signIn.status(id);
      if (state.status === "signed_in") {
        setCookie(c, SESSION_COOKIE, state.token, { ...cookie, maxAge: SESSION_MAX_AGE });
        deleteCookie(c, LOGIN_COOKIE, { path: "/" });
        return c.json({ status: "signed_in" });
      }
      if (state.status !== "pending") deleteCookie(c, LOGIN_COOKIE, { path: "/" });
      return c.json(state);
    });

    // Fallback when the browser cannot reach the loopback callback: the pasted redirect URL.
    app.post("/auth/login/redirect", async (c) => {
      const id = loginId(c);
      const body = await c.req.json<{ url?: unknown }>().catch(() => ({}) as { url?: unknown });
      if (id === undefined) return c.json({ error: "No sign-in in progress" }, 409);
      if (typeof body.url !== "string") return c.json({ error: "Expected `url`" }, 400);
      try {
        signIn.submitRedirect(id, body.url);
        return c.json({ status: "pending" });
      } catch (error) {
        return c.json({ error: errorMessage(error) }, 409);
      }
    });

    app.post("/auth/login/cancel", (c) => {
      const id = loginId(c);
      if (id !== undefined) signIn.cancel(id);
      deleteCookie(c, LOGIN_COOKIE, { path: "/" });
      return c.json({ status: "idle" });
    });
  }

  // Ends this browser's session. The person's agents keep working on whatever they were doing.
  app.post("/auth/logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token !== undefined) db.deleteSession(token);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  // An MCP connector's OAuth redirect, opened in the person's browser; the state names the connector.
  app.get("/connectors/oauth/callback", async (c) => {
    const error = c.req.query("error_description") ?? c.req.query("error");
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (error !== undefined || code === undefined || state === undefined) {
      return c.html(callbackPage("Not connected", error ?? "No code returned", false), 400);
    }
    if (callbacks === undefined) return c.html(callbackPage("Not connected", "", false), 404);
    try {
      const connector = await callbacks.finish(code, state);
      return connector.status.state === "connected"
        ? c.html(callbackPage(`${connector.name} connected`, "You can close this tab.", true))
        : c.html(
            callbackPage(
              `${connector.name} was not connected`,
              connector.status.error ?? connector.status.state,
              false,
            ),
            502,
          );
    } catch (cause) {
      return c.html(callbackPage("Not connected", errorMessage(cause), false), 400);
    }
  });

  // An inbound connector's URL: the token in the path is the only credential, so keep the URL secret. Takes
  // `{ text }`, `{ message }`, or a plain-text body; an `Idempotency-Key` header makes retries deliver once.
  app.post(
    "/inbound/:token",
    bodyLimit({
      maxSize: MAX_INBOUND_BYTES,
      onError: (c) => c.json({ error: "The message is too large." }, 413),
    }),
    async (c) => {
      const owner = db.inboundConnector(hashToken(c.req.param("token")));
      if (owner === undefined) return c.json({ error: "Not found" }, 404);
      const raw = await c.req.text();
      let message = raw;
      if ((c.req.header("content-type") ?? "").startsWith("application/json")) {
        try {
          const body = JSON.parse(raw) as unknown;
          const fields = (typeof body === "object" && body !== null ? body : {}) as Record<
            string,
            unknown
          >;
          message =
            optionalString(fields.text) ??
            optionalString(fields.message) ??
            JSON.stringify(body, null, 2);
        } catch {
          return c.json({ error: "Invalid JSON" }, 400);
        }
      }
      const workspace = db.workspace(owner.workspaceId);
      if (workspace === undefined) return c.json({ error: "Not found" }, 404);
      const connectors = (await workspaces.get(workspace)).connectors;
      try {
        await connectors?.receive(owner.id, message, c.req.header("idempotency-key"));
      } catch (error) {
        if (error instanceof ConnectorError) return c.json({ error: error.message }, 400);
        throw error;
      }
      return c.json({ ok: true }, 202);
    },
  );

  // Everything below needs a signed-in person.
  app.use("*", async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE);
    const user = token === undefined ? undefined : db.sessionUser(token);
    if (user === undefined) return c.json({ error: "Sign in to continue" }, 401);
    c.set("user", user);
    await next();
  });

  app.get("/me", (c) => {
    const { id, email, name } = c.var.user;
    return c.json({ email: email ?? null, name: name ?? null, workspaces: workspaceList(id) });
  });

  /** A JSON object body; anything else reads as `{}`. */
  const body = (c: HonoContext<Env>) =>
    c.req.json<Record<string, unknown>>().catch((): Record<string, unknown> => ({}));

  const workspaceList = (userId: string) =>
    db.workspaces(userId).map((workspace) => ({ id: workspace.id, name: workspace.name }));

  /** A trimmed name no other workspace of the person has, or why it cannot be used. */
  const workspaceName = (
    userId: string,
    raw: unknown,
    except?: string,
  ): { name: string } | { error: string } => {
    const name = typeof raw === "string" ? raw.trim() : "";
    if (name === "") return { error: "Give the workspace a name." };
    if (name.length > MAX_WORKSPACE_NAME) {
      return { error: `Keep the name to ${MAX_WORKSPACE_NAME} characters.` };
    }
    const taken = db
      .workspaces(userId)
      .some((item) => item.id !== except && item.name.toLowerCase() === name.toLowerCase());
    return taken ? { error: "You already have a workspace with that name." } : { name };
  };

  // The person's workspaces, oldest first.
  app.get("/workspaces", (c) => c.json(workspaceList(c.var.user.id)));

  // `{ name }`: a new workspace, with its own Chief of Staff and nothing else.
  app.post("/workspaces", async (c) => {
    const userId = c.var.user.id;
    const fields = await body(c);
    const checked = workspaceName(userId, fields.name);
    if ("error" in checked) return c.json({ error: checked.error }, 400);
    if (db.workspaces(userId).length >= MAX_WORKSPACES) {
      return c.json({ error: `You can have up to ${MAX_WORKSPACES} workspaces.` }, 400);
    }
    const workspace = db.createWorkspace(userId, checked.name);
    await workspaces.get(workspace);
    return c.json({ id: workspace.id, name: workspace.name }, 201);
  });

  // `{ name }`
  app.patch("/workspaces/:workspaceId", async (c) => {
    const userId = c.var.user.id;
    const workspace = db.workspace(c.req.param("workspaceId"), userId);
    if (workspace === undefined) return c.json({ error: "Not found" }, 404);
    const checked = workspaceName(userId, (await body(c)).name, workspace.id);
    if ("error" in checked) return c.json({ error: checked.error }, 400);
    db.renameWorkspace(workspace.id, checked.name);
    return c.json({ id: workspace.id, name: checked.name });
  });

  // Stops its agents and deletes the workspace with everything in it; the last one stays.
  app.delete("/workspaces/:workspaceId", async (c) => {
    const userId = c.var.user.id;
    const workspace = db.workspace(c.req.param("workspaceId"), userId);
    if (workspace === undefined) return c.json({ error: "Not found" }, 404);
    if (db.workspaces(userId).length <= 1) {
      return c.json({ error: "You need at least one workspace." }, 400);
    }
    await workspaces.remove(workspace);
    return c.json({ ok: true });
  });

  // Everything below works in one of the person's workspaces, under `/w/:workspaceId`.
  const scoped = new Hono<Env>();
  scoped.use("*", async (c, next) => {
    const workspace = db.workspace(c.req.param("workspaceId") ?? "", c.var.user.id);
    if (workspace === undefined) return c.json({ error: "There is no such workspace." }, 404);
    c.set("workspace", await workspaces.get(workspace));
    await next();
  });

  // The selectable models and the choice a new agent starts with.
  scoped.get("/models", async (c) => {
    const { models, defaultModel } = c.var.workspace;
    return c.json({ models: await catalog(models), default: choiceFor(models, defaultModel) });
  });

  scoped.get("/agents", async (c) => {
    const { harness } = c.var.workspace;
    const graph = await harness.watchTaskGraph(BACKGROUND_CONTEXT);
    try {
      return c.json(await c.var.workspace.agents(graph.value, BACKGROUND_CONTEXT));
    } finally {
      await graph.stop();
    }
  });

  // Streams the agent list whenever a run starts or finishes, or the roster changes.
  scoped.get("/agents/watch", async (c) => {
    const workspace = c.var.workspace;
    const graph = await workspace.harness.watchTaskGraph(BACKGROUND_CONTEXT);
    const roster = await workspace.harness.watchDoc(Roster, BACKGROUND_CONTEXT);
    return streamSSE(c, async (stream) => {
      let latest: TaskGraph = graph.value;
      let dirty = true;
      let refreshing = false;
      let sent: string | undefined;
      // One refresh at a time, always ending on the newest state.
      const refresh = () => {
        if (refreshing || !dirty) return;
        dirty = false;
        refreshing = true;
        void workspace
          .agents(latest, BACKGROUND_CONTEXT)
          .then(async (agents) => {
            const data = JSON.stringify(agents);
            if (data === sent || stream.aborted) return;
            sent = data;
            await stream.writeSSE({ event: "agents", data });
          })
          .catch((error: unknown) => console.error("[agents]", error))
          .finally(() => {
            refreshing = false;
            refresh();
          });
      };
      refresh();
      graph.start(async (call) => {
        if (call.kind !== "value") return;
        latest = call.value;
        dirty = true;
        refresh();
      });
      roster?.start(async () => {
        dirty = true;
        refresh();
      });
      await new Promise<void>((resolve) => stream.onAbort(resolve));
      await graph.stop();
      await roster?.stop();
    });
  });

  // `{ name, description, instructions?, icon?, model?, thinkingLevel? }`: adds a specialist, as the Chief of Staff's
  // create_agent does.
  scoped.post("/agents", async (c) => {
    const body = await c.req
      .json<Record<string, unknown>>()
      .catch((): Record<string, unknown> => ({}));
    const name = optionalString(body.name);
    const description = optionalString(body.description) ?? "";
    const instructions = optionalString(body.instructions);
    if (name === undefined) return c.json({ error: "Expected `name`" }, 400);
    if (body.icon !== undefined && body.icon !== null && !isAgentIcon(body.icon)) {
      return c.json({ error: "Unknown `icon`" }, 400);
    }
    const icon = body.icon ?? undefined;
    const { harness, team, models, defaultModel, selectable } = c.var.workspace;
    const choice =
      body.model !== undefined || body.thinkingLevel !== undefined
        ? validateChoice(models, body, defaultModel, selectable)
        : undefined;
    if (typeof choice === "string") return c.json({ error: choice }, 400);
    const context = withAbortSignal(c.req.raw.signal, BACKGROUND_CONTEXT);
    try {
      const agent = await harness.commit(
        (tx) =>
          team.createAgent(tx, {
            name,
            description,
            ...(instructions === undefined ? {} : { instructions }),
            ...(icon === undefined ? {} : { icon }),
            ...(choice === undefined ? {} : { choice }),
          }),
        context,
      );
      return c.json(agent, 201);
    } catch (error) {
      if (error instanceof TeamError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });

  // `{ name?, description?, instructions?, icon?, model?, thinkingLevel?, reason? }`; omitted fields stay, and a
  // null `icon` goes back to the role's default. Any agent can be renamed, the Chief of Staff included.
  scoped.patch("/agents/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    const context = withAbortSignal(c.req.raw.signal, BACKGROUND_CONTEXT);
    const workspace = c.var.workspace;
    if (id === undefined || (await workspace.agent(id, context)) === undefined) {
      return c.json({ error: "Agent not found" }, 404);
    }
    const body = await c.req
      .json<Record<string, unknown>>()
      .catch((): Record<string, unknown> => ({}));
    const conversation = (await workspace.harness.conversation(id, context))!;

    const choiceRequested = body.model !== undefined || body.thinkingLevel !== undefined;
    const choice = choiceRequested
      ? validateChoice(
          workspace.models,
          body,
          (await conversation.agent(context)).model,
          workspace.selectable,
        )
      : undefined;
    if (typeof choice === "string") return c.json({ error: choice }, 400);

    const name = optionalString(body.name);
    const description = optionalString(body.description);
    const instructions = optionalString(body.instructions);
    const reason = optionalString(body.reason);
    if (body.icon !== undefined && body.icon !== null && !isAgentIcon(body.icon)) {
      return c.json({ error: "Unknown `icon`" }, 400);
    }
    const icon = body.icon;
    try {
      const agent = await workspace.harness.commit(
        (tx) =>
          workspace.team.updateAgent(
            tx,
            id,
            {
              ...(name === undefined ? {} : { name }),
              ...(description === undefined ? {} : { description }),
              ...(instructions === undefined ? {} : { instructions }),
              ...(icon === undefined ? {} : { icon }),
              ...(choice === undefined ? {} : { choice }),
            },
            { by: "person", ...(reason === undefined ? {} : { reason }) },
          ),
        context,
      );
      return c.json(agent);
    } catch (error) {
      if (error instanceof TeamError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });

  // Takes a specialist off the team and stops whatever it was doing.
  scoped.delete("/agents/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    const context = withAbortSignal(c.req.raw.signal, BACKGROUND_CONTEXT);
    const workspace = c.var.workspace;
    if (id === undefined || (await workspace.agent(id, context)) === undefined) {
      return c.json({ error: "Agent not found" }, 404);
    }
    try {
      await workspace.harness.commit((tx) => workspace.team.removeAgent(tx, id), context);
    } catch (error) {
      if (error instanceof TeamError) return c.json({ error: error.message }, 400);
      throw error;
    }
    await (await workspace.harness.conversation(id, BACKGROUND_CONTEXT))?.abort(BACKGROUND_CONTEXT);
    await workspace.skills.removeAgent(id);
    await workspace.routines.forgetAgent(id);
    await workspace.connectors?.forgetAgent(id);
    return c.json({ ok: true });
  });

  scoped.post("/agents/:id/messages", async (c) => {
    const id = parseId(c.req.param("id"));
    const body = await c.req
      .json<{ content?: unknown; requestId?: unknown }>()
      .catch(() => ({}) as { content?: unknown; requestId?: unknown });
    if (typeof body.content !== "string" || body.content.length === 0) {
      return c.json({ error: "Expected non-empty `content`" }, 400);
    }
    const context = withAbortSignal(c.req.raw.signal, BACKGROUND_CONTEXT);
    const workspace = c.var.workspace;
    if (id === undefined || (await workspace.agent(id, context)) === undefined) {
      return c.json({ error: "Agent not found" }, 404);
    }
    const conversation = (await workspace.harness.conversation(id, context))!;
    // Admission is durable: the run continues even if this request or the process goes away.
    const submission = await conversation.submit(
      {
        type: "input",
        content: body.content,
        ...(typeof body.requestId === "string" ? { requestId: body.requestId } : {}),
      },
      BACKGROUND_CONTEXT,
    );
    return c.json({ submissionId: submission.id }, 202);
  });

  // Stops the agent's current run.
  scoped.post("/agents/:id/abort", async (c) => {
    const id = parseId(c.req.param("id"));
    const workspace = c.var.workspace;
    if (id === undefined || (await workspace.agent(id, BACKGROUND_CONTEXT)) === undefined) {
      return c.json({ error: "Agent not found" }, 404);
    }
    await (await workspace.harness.conversation(id, BACKGROUND_CONTEXT))?.abort(BACKGROUND_CONTEXT);
    return c.json({ ok: true });
  });

  // Streams the agent's conversation view (transcript, live generation, inbox, usage) on every commit.
  scoped.get("/agents/:id/view", async (c) => {
    const id = parseId(c.req.param("id"));
    const workspace = c.var.workspace;
    if (id === undefined || (await workspace.agent(id, BACKGROUND_CONTEXT)) === undefined) {
      return c.json({ error: "Agent not found" }, 404);
    }
    const conversation = (await workspace.harness.conversation(id, BACKGROUND_CONTEXT))!;

    return streamSSE(c, async (stream) => {
      const view = await conversation.watch(BACKGROUND_CONTEXT, WHOLE_TRANSCRIPT);
      // Delivers the current view first, then the newest one after each batch of commits that touch it.
      await stream.writeSSE({ event: "view", data: JSON.stringify(view.value) });
      view.start(async (call) => {
        if (call.kind !== "value") return;
        await stream.writeSSE({ event: "view", data: JSON.stringify(call.value) });
      });
      await new Promise<void>((resolve) => stream.onAbort(resolve));
      await view.stop();
    });
  });

  // Skills: the person's under /skills, for every agent, and one agent's own under /agents/:id/skills.
  const skillScope = async (c: HonoContext<Env>): Promise<SkillScope | undefined> => {
    const raw = c.req.param("id");
    if (raw === undefined) return { kind: "person" };
    const id = parseId(raw);
    if (id === undefined || (await c.var.workspace.agent(id, BACKGROUND_CONTEXT)) === undefined) {
      return undefined;
    }
    return { kind: "agent", agentId: id };
  };

  /** An uploaded skill folder: a zip archive, or JSON `{ files: { [path]: text } }`. */
  const uploadedSkill = async (c: HonoContext<Env>): Promise<SkillFiles> => {
    const type = c.req.header("content-type") ?? "";
    if (type.startsWith("application/zip") || type.startsWith("application/octet-stream")) {
      return unzip(new Uint8Array(await c.req.arrayBuffer()));
    }
    const body = await c.req.json<{ files?: unknown }>().catch(() => ({}) as { files?: unknown });
    const files = body.files;
    if (
      typeof files !== "object" ||
      files === null ||
      Object.values(files).some((content) => typeof content !== "string")
    ) {
      throw new SkillError("Expected a zip file or `{ files: { [path]: text } }`.");
    }
    return files as SkillFiles;
  };

  for (const base of ["/skills", "/agents/:id/skills"]) {
    scoped.get(base, async (c) => {
      const scope = await skillScope(c);
      if (scope === undefined) return c.json({ error: "Agent not found" }, 404);
      return c.json(await c.var.workspace.skills.list(scope));
    });

    // Installs a skill folder, replacing the skill of the same name.
    scoped.post(
      base,
      bodyLimit({
        maxSize: MAX_SKILL_BYTES * 2,
        onError: (c) => c.json({ error: "That skill is too large." }, 413),
      }),
      async (c) => {
        const scope = await skillScope(c);
        if (scope === undefined) return c.json({ error: "Agent not found" }, 404);
        try {
          return c.json(await c.var.workspace.skills.install(scope, await uploadedSkill(c)), 201);
        } catch (error) {
          if (error instanceof SkillError) return c.json({ error: error.message }, 400);
          throw error;
        }
      },
    );

    // The skill with all its files.
    scoped.get(`${base}/:name`, async (c) => {
      const scope = await skillScope(c);
      if (scope === undefined) return c.json({ error: "Agent not found" }, 404);
      const skill = await c.var.workspace.skills.read(scope, c.req.param("name"));
      return skill === undefined ? c.json({ error: "Skill not found" }, 404) : c.json(skill);
    });

    scoped.delete(`${base}/:name`, async (c) => {
      const scope = await skillScope(c);
      if (scope === undefined) return c.json({ error: "Agent not found" }, 404);
      const removed = await c.var.workspace.skills.remove(scope, c.req.param("name"));
      return removed ? c.json({ ok: true }) : c.json({ error: "Skill not found" }, 404);
    });
  }

  // Routines: prompts agents receive on a schedule. Agents can set them up too, with the routines tools.
  const routineRoute =
    (handler: (workspace: Workspace, c: HonoContext<Env>) => Promise<Response>) =>
    async (c: HonoContext<Env>) => {
      try {
        return await handler(c.var.workspace, c);
      } catch (error) {
        if (error instanceof RoutineError) return c.json({ error: error.message }, 400);
        throw error;
      }
    };

  /** The fields of a routine in a request body that are present and of the right type. */
  const routineFields = (body: Record<string, unknown>): RoutineChanges => {
    const fields: RoutineChanges = {};
    for (const key of ["name", "prompt", "schedule", "timeZone"] as const) {
      const value = optionalString(body[key]);
      if (value !== undefined) fields[key] = value;
    }
    if (typeof body.enabled === "boolean") fields.enabled = body.enabled;
    return fields;
  };

  scoped.get(
    "/routines",
    routineRoute(async (workspace, c) =>
      c.json(await workspace.routines.list(workspace.harness, BACKGROUND_CONTEXT)),
    ),
  );

  // `{ agentId, name, prompt, schedule, timeZone, enabled? }`.
  scoped.post(
    "/routines",
    routineRoute(async (workspace, c) => {
      const body = await c.req
        .json<Record<string, unknown>>()
        .catch((): Record<string, unknown> => ({}));
      const agentId = parseId(
        typeof body.agentId === "number"
          ? String(body.agentId)
          : (optionalString(body.agentId) ?? ""),
      );
      if (
        agentId === undefined ||
        (await workspace.agent(agentId, BACKGROUND_CONTEXT)) === undefined
      ) {
        return c.json({ error: "Agent not found" }, 404);
      }
      const { name, prompt, schedule, timeZone, enabled } = routineFields(body);
      if (
        name === undefined ||
        prompt === undefined ||
        schedule === undefined ||
        timeZone === undefined
      ) {
        return c.json({ error: "Expected `name`, `prompt`, `schedule`, and `timeZone`" }, 400);
      }
      const created = await workspace.harness.commit(
        (tx) =>
          workspace.routines.create(
            tx,
            {
              agentId,
              name,
              prompt,
              schedule,
              timeZone,
              ...(enabled === undefined ? {} : { enabled }),
            },
            { by: "person" },
          ),
        BACKGROUND_CONTEXT,
      );
      await workspace.routines.tick();
      return c.json(workspace.routines.summary(created), 201);
    }),
  );

  // `{ name?, prompt?, schedule?, timeZone?, enabled? }`; omitted fields stay.
  scoped.patch(
    "/routines/:id",
    routineRoute(async (workspace, c) => {
      const body = await c.req
        .json<Record<string, unknown>>()
        .catch((): Record<string, unknown> => ({}));
      const updated = await workspace.harness.commit(
        (tx) =>
          workspace.routines.update(tx, c.req.param("id") ?? "", routineFields(body), {
            by: "person",
          }),
        BACKGROUND_CONTEXT,
      );
      await workspace.routines.tick();
      return c.json(workspace.routines.summary(updated));
    }),
  );

  scoped.delete(
    "/routines/:id",
    routineRoute(async (workspace, c) => {
      await workspace.harness.commit(
        (tx) => workspace.routines.remove(tx, c.req.param("id") ?? ""),
        BACKGROUND_CONTEXT,
      );
      await workspace.routines.tick();
      return c.json({ ok: true });
    }),
  );

  // Runs a routine now, whatever its schedule; its answer arrives in the agent's conversation.
  scoped.post(
    "/routines/:id/run",
    routineRoute(async (workspace, c) =>
      c.json(await workspace.routines.runNow(c.req.param("id") ?? ""), 202),
    ),
  );

  // Memory: the team's facts and pages. Agents change it with the memory tools; the person here.
  const PERSON = { by: "person", trigger: "person" } as const;
  const memoryRoute =
    (handler: (workspace: Workspace, c: HonoContext<Env>) => Promise<Response>) =>
    async (c: HonoContext<Env>) => {
      try {
        return await handler(c.var.workspace, c);
      } catch (error) {
        if (error instanceof MemoryError) return c.json({ error: error.message }, 400);
        throw error;
      }
    };
  const pageFields = (body: Record<string, unknown>): PageChanges => {
    const fields: PageChanges = {};
    for (const key of ["path", "title", "summary", "body"] as const) {
      const value = optionalString(body[key]);
      if (value !== undefined) fields[key] = value;
    }
    if (typeof body.revision === "number") fields.revision = body.revision;
    return fields;
  };
  /** The page with this ID, with its index entry and the pages linking to it. */
  const fullPage = async (workspace: Workspace, id: string) => {
    const info = (await memory.index(workspace.harness, BACKGROUND_CONTEXT)).find(
      (page) => page.id === id,
    );
    const page = await memory.page(workspace.harness, id, BACKGROUND_CONTEXT);
    if (info === undefined || page === undefined) return undefined;
    const backlinks = await memory.backlinks(workspace.harness, page.path, BACKGROUND_CONTEXT);
    return {
      ...page,
      ...info,
      backlinks: backlinks.map(({ id, path, title }) => ({ id, path, title })),
    };
  };
  const pageResponse = async (workspace: Workspace, c: HonoContext<Env>, id: string) => {
    const page = await fullPage(workspace, id);
    return page === undefined ? c.json({ error: "Page not found" }, 404) : c.json(page);
  };

  // `{ facts, pages, trash }`: pages without their content, by path.
  scoped.get(
    "/memory",
    memoryRoute(async (workspace, c) => {
      const doc = await workspace.harness.snapshot(Memory, BACKGROUND_CONTEXT);
      const pages = [...(doc?.pages ?? [])].sort((a, b) => a.path.localeCompare(b.path));
      return c.json({
        facts: doc?.facts ?? [],
        pages: pages.filter((page) => page.deletedAt === undefined),
        trash: pages.filter((page) => page.deletedAt !== undefined),
      });
    }),
  );

  // `{ text, agentId? }`: a team fact, or one agent's own.
  scoped.post(
    "/memory/facts",
    memoryRoute(async (workspace, c) => {
      const fields = await body(c);
      const text = optionalString(fields.text);
      if (text === undefined) return c.json({ error: "Expected `text`" }, 400);
      let owner: FactOwner = "team";
      if (fields.agentId !== undefined && fields.agentId !== null) {
        const raw = fields.agentId;
        const id = parseId(typeof raw === "number" ? String(raw) : (optionalString(raw) ?? ""));
        if (id === undefined || (await workspace.agent(id, BACKGROUND_CONTEXT)) === undefined) {
          return c.json({ error: "Agent not found" }, 404);
        }
        owner = id;
      }
      const fact = await workspace.harness.commit(
        (tx) => memory.addFact(tx, { text, owner }, PERSON),
        BACKGROUND_CONTEXT,
      );
      return c.json(fact, 201);
    }),
  );

  scoped.patch(
    "/memory/facts/:id",
    memoryRoute(async (workspace, c) => {
      const text = optionalString((await body(c)).text);
      if (text === undefined) return c.json({ error: "Expected `text`" }, 400);
      const fact = await workspace.harness.commit(
        (tx) => memory.updateFact(tx, c.req.param("id") ?? "", text, PERSON),
        BACKGROUND_CONTEXT,
      );
      return c.json(fact);
    }),
  );

  scoped.delete(
    "/memory/facts/:id",
    memoryRoute(async (workspace, c) => {
      const removed = await workspace.harness.commit(
        (tx) => memory.removeFact(tx, c.req.param("id") ?? ""),
        BACKGROUND_CONTEXT,
      );
      return removed === undefined
        ? c.json({ error: "Fact not found" }, 404)
        : c.json({ ok: true });
    }),
  );

  // `{ path, title, summary, body }`.
  scoped.post(
    "/memory/pages",
    memoryRoute(async (workspace, c) => {
      const { path, title, summary, body: content = "" } = pageFields(await body(c));
      if (path === undefined || title === undefined || summary === undefined) {
        return c.json({ error: "Expected `path`, `title`, and `summary`" }, 400);
      }
      const page = await workspace.harness.commit(
        (tx) => memory.createPage(tx, { path, title, summary, body: content }, PERSON),
        BACKGROUND_CONTEXT,
      );
      c.status(201);
      return pageResponse(workspace, c, page.id);
    }),
  );

  // The page with its content, history, earlier versions, and the pages linking to it.
  scoped.get(
    "/memory/pages/:id",
    memoryRoute((workspace, c) => pageResponse(workspace, c, c.req.param("id") ?? "")),
  );

  // `{ path?, title?, summary?, body?, revision?, reason? }`; with `revision`, a page changed since is refused.
  scoped.patch(
    "/memory/pages/:id",
    memoryRoute(async (workspace, c) => {
      const id = c.req.param("id") ?? "";
      const fields = await body(c);
      const reason = optionalString(fields.reason);
      await workspace.harness.commit(
        (tx) =>
          memory.updatePage(tx, id, pageFields(fields), {
            ...PERSON,
            ...(reason === undefined ? {} : { reason }),
          }),
        BACKGROUND_CONTEXT,
      );
      return pageResponse(workspace, c, id);
    }),
  );

  // Puts the page back as it was at `{ revision }`, as a new revision.
  scoped.post(
    "/memory/pages/:id/revert",
    memoryRoute(async (workspace, c) => {
      const id = c.req.param("id") ?? "";
      const revision = (await body(c)).revision;
      if (typeof revision !== "number") return c.json({ error: "Expected `revision`" }, 400);
      await workspace.harness.commit(
        (tx) => memory.revertPage(tx, id, revision, PERSON),
        BACKGROUND_CONTEXT,
      );
      return pageResponse(workspace, c, id);
    }),
  );

  // Moves a page to the trash; `?purge=1` removes it for good.
  scoped.delete(
    "/memory/pages/:id",
    memoryRoute(async (workspace, c) => {
      const id = c.req.param("id") ?? "";
      await workspace.harness.commit(
        (tx) =>
          c.req.query("purge") === undefined
            ? memory.trashPage(tx, id, PERSON).then(() => {})
            : memory.purgePage(tx, id),
        BACKGROUND_CONTEXT,
      );
      return c.json({ ok: true });
    }),
  );

  scoped.post(
    "/memory/pages/:id/restore",
    memoryRoute(async (workspace, c) => {
      const id = c.req.param("id") ?? "";
      await workspace.harness.commit(
        (tx) => memory.restorePage(tx, id, PERSON),
        BACKGROUND_CONTEXT,
      );
      return pageResponse(workspace, c, id);
    }),
  );

  // Tasks: work with an owner agent, a status, and an end. Every change delivers the notices it queued.
  const taskRoute =
    (handler: (workspace: Workspace, c: HonoContext<Env>) => Promise<Response>) =>
    async (c: HonoContext<Env>) => {
      try {
        const response = await handler(c.var.workspace, c);
        void c.var.workspace.tasks.deliver();
        return response;
      } catch (error) {
        if (error instanceof TaskError || error instanceof MemoryError) {
          return c.json({ error: error.message }, 400);
        }
        throw error;
      }
    };
  const PERSON_TASK = { by: "person" } as const;
  /** An agent ID from a request body, if it is on the team. */
  const teamAgent = async (workspace: Workspace, raw: unknown) => {
    const id = parseId(typeof raw === "number" ? String(raw) : (optionalString(raw) ?? ""));
    return id !== undefined && (await workspace.agent(id, BACKGROUND_CONTEXT)) !== undefined
      ? id
      : undefined;
  };
  const strings = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : undefined;
  const fullTask = async (workspace: Workspace, c: HonoContext<Env>, id: string) => {
    const task = await workspace.tasks.get(workspace.harness, id, BACKGROUND_CONTEXT);
    return task === undefined ? c.json({ error: "Task not found" }, 404) : c.json(task);
  };

  scoped.get(
    "/tasks",
    taskRoute(async (workspace, c) =>
      c.json({ tasks: await workspace.tasks.list(workspace.harness, BACKGROUND_CONTEXT) }),
    ),
  );

  // `{ title, brief, ownerId, dependsOn?, parent?, pages?, review? }`.
  scoped.post(
    "/tasks",
    taskRoute(async (workspace, c) => {
      const fields = await body(c);
      const title = optionalString(fields.title);
      const brief = optionalString(fields.brief);
      const owner = await teamAgent(workspace, fields.ownerId);
      if (title === undefined || brief === undefined) {
        return c.json({ error: "Expected `title`, `brief`, and `ownerId`" }, 400);
      }
      if (owner === undefined) return c.json({ error: "Agent not found" }, 404);
      const dependsOn = strings(fields.dependsOn);
      const pages = strings(fields.pages);
      const parent = optionalString(fields.parent);
      const created = await workspace.harness.commit(
        (tx) =>
          workspace.tasks.create(
            tx,
            {
              title,
              brief,
              owner,
              ...(dependsOn === undefined ? {} : { dependsOn }),
              ...(pages === undefined ? {} : { pages }),
              ...(parent === undefined ? {} : { parent }),
              ...(typeof fields.review === "boolean" ? { review: fields.review } : {}),
            },
            PERSON_TASK,
          ),
        BACKGROUND_CONTEXT,
      );
      c.status(201);
      return fullTask(workspace, c, created.id);
    }),
  );

  // The task with its brief, comments, history, and artifacts.
  scoped.get(
    "/tasks/:id",
    taskRoute((workspace, c) => fullTask(workspace, c, c.req.param("id") ?? "")),
  );

  // `{ status?, ownerId?, note? }`: accept, send back, reopen, cancel, or reassign.
  scoped.patch(
    "/tasks/:id",
    taskRoute(async (workspace, c) => {
      const id = c.req.param("id") ?? "";
      const fields = await body(c);
      const status = optionalString(fields.status);
      if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) {
        return c.json({ error: `Expected a status: ${STATUSES.join(", ")}` }, 400);
      }
      let owner: ConversationId | undefined;
      if (fields.ownerId !== undefined) {
        owner = await teamAgent(workspace, fields.ownerId);
        if (owner === undefined) return c.json({ error: "Agent not found" }, 404);
      }
      const note = optionalString(fields.note);
      await workspace.harness.commit(
        (tx) =>
          workspace.tasks.update(
            tx,
            id,
            {
              ...(status === undefined ? {} : { status: status as TaskStatus }),
              ...(owner === undefined ? {} : { owner }),
              ...(note === undefined ? {} : { note }),
            },
            PERSON_TASK,
          ),
        BACKGROUND_CONTEXT,
      );
      return fullTask(workspace, c, id);
    }),
  );

  // `{ text }`; the task's owner hears about it.
  scoped.post(
    "/tasks/:id/comments",
    taskRoute(async (workspace, c) => {
      const id = c.req.param("id") ?? "";
      const text = optionalString((await body(c)).text);
      if (text === undefined) return c.json({ error: "Expected `text`" }, 400);
      await workspace.harness.commit(
        (tx) => workspace.tasks.comment(tx, id, text, PERSON_TASK),
        BACKGROUND_CONTEXT,
      );
      return fullTask(workspace, c, id);
    }),
  );

  // `{ path, title, summary, revision? }`: keeps the artifact in memory as a page.
  scoped.post(
    "/tasks/:id/artifacts/:name/promote",
    taskRoute(async (workspace, c) => {
      const id = c.req.param("id") ?? "";
      const fields = await body(c);
      const path = optionalString(fields.path);
      const title = optionalString(fields.title);
      const summary = optionalString(fields.summary);
      if (path === undefined || title === undefined || summary === undefined) {
        return c.json({ error: "Expected `path`, `title`, and `summary`" }, 400);
      }
      await workspace.harness.commit(
        (tx) =>
          workspace.tasks.promote(
            tx,
            id,
            c.req.param("name") ?? "",
            {
              path,
              title,
              summary,
              ...(typeof fields.revision === "number" ? { revision: fields.revision } : {}),
            },
            PERSON,
          ),
        BACKGROUND_CONTEXT,
      );
      return fullTask(workspace, c, id);
    }),
  );

  // Connectors: MCP servers, HTTP APIs, and inbound messages, which the person adds and grants to agents.
  const connectorsOf = (c: HonoContext<Env>): Connectors | undefined => c.var.workspace.connectors;
  const connectorRoute =
    (handler: (connectors: Connectors, c: HonoContext<Env>) => Promise<Response> | Response) =>
    async (c: HonoContext<Env>) => {
      const connectors = connectorsOf(c);
      if (connectors === undefined) return c.json({ error: "Connectors are not available" }, 404);
      try {
        return await handler(connectors, c);
      } catch (error) {
        if (error instanceof ConnectorError) return c.json({ error: error.message }, 400);
        throw error;
      }
    };

  scoped.get(
    "/connectors",
    connectorRoute((connectors, c) =>
      c.json({ connectors: connectors.list(), presets: connectors.presets() }),
    ),
  );
  // `{ preset }`, or `{ kind, name, config, headers? }`.
  scoped.post(
    "/connectors",
    connectorRoute(async (connectors, c) => c.json(await connectors.create(await body(c)), 201)),
  );
  // `{ name?, config?, headers?, grants? }`; `grants` maps agent IDs to "read" or "write" and replaces all grants.
  scoped.patch(
    "/connectors/:id",
    connectorRoute(async (connectors, c) =>
      c.json(await connectors.update(c.req.param("id") ?? "", await body(c))),
    ),
  );
  scoped.delete(
    "/connectors/:id",
    connectorRoute(async (connectors, c) => {
      await connectors.remove(c.req.param("id") ?? "");
      return c.json({ ok: true });
    }),
  );
  // Connects an MCP server, or returns status `authorizing` with the `authorizationUrl` to open.
  scoped.post(
    "/connectors/:id/connect",
    connectorRoute(async (connectors, c) =>
      c.json(await connectors.connect(c.req.param("id") ?? "")),
    ),
  );
  // Disconnects an MCP server and forgets its sign-in.
  scoped.post(
    "/connectors/:id/disconnect",
    connectorRoute(async (connectors, c) =>
      c.json(await connectors.disconnect(c.req.param("id") ?? "")),
    ),
  );

  app.route("/w/:workspaceId", scoped);
  return app;
}
