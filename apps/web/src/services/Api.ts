import {
  AgentDraft,
  AgentSummary,
  ApiError,
  Connector,
  type ConnectorChanges,
  Connectors,
  LoginStatus,
  Fact,
  FullTask,
  Me,
  MemoryIndex,
  ModelCatalog,
  Page,
  type PageDraft,
  type ModelChoice,
  type NewConnector,
  Routine,
  type RoutineDraft,
  RoutineRun,
  Skill,
  type SkillOwner,
  SkillSummary,
  type TaskDraft,
  type TaskStatus,
  TaskSummary,
  WorkspaceInfo,
} from "#domain/Api";
import { workspaceIdOf } from "#domain/WorkspaceId";
import { type AgentView, type LiveAgentView, toAgentView } from "#domain/Transcript";
import type { ConversationView } from "@earendil-works/pi-durable";
import { Context, Effect, Layer, Queue, Result, Schema, Stream } from "effect";
import { HttpBody, HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";

const Ok = Schema.Struct({ ok: Schema.Literal(true) });

/**
 * Every call the page makes to apps/server, under `/api`. Commands and queries capture it, so a component's `update`
 * and `view` never name it. Everything but sign-in and the list of workspaces works in the workspace the page's URL
 * names, under `/api/w/:workspaceId`; switching workspaces loads the page again, so one page never mixes two.
 */
export class Api extends Context.Service<
  Api,
  {
    /** The workspace this page works in, from its URL; null outside any workspace. */
    readonly workspaceId: string | null;
    readonly me: Effect.Effect<Me | null, ApiError>;
    readonly createWorkspace: (name: string) => Effect.Effect<WorkspaceInfo, ApiError>;
    readonly renameWorkspace: (id: string, name: string) => Effect.Effect<WorkspaceInfo, ApiError>;
    /** Stops the workspace's agents and deletes everything in it. */
    readonly removeWorkspace: (id: string) => Effect.Effect<void, ApiError>;
    readonly models: Effect.Effect<ModelCatalog, ApiError>;
    readonly startLogin: Effect.Effect<{ readonly url: string }, ApiError>;
    readonly loginStatus: Effect.Effect<LoginStatus, ApiError>;
    readonly submitLoginRedirect: (url: string) => Effect.Effect<LoginStatus, ApiError>;
    readonly cancelLogin: Effect.Effect<LoginStatus, ApiError>;
    readonly signOut: Effect.Effect<void, ApiError>;
    readonly createAgent: (draft: AgentDraft) => Effect.Effect<AgentSummary, ApiError>;
    readonly updateAgent: (
      id: number,
      changes: Partial<AgentDraft> | ModelChoice,
    ) => Effect.Effect<AgentSummary, ApiError>;
    readonly removeAgent: (id: number) => Effect.Effect<void, ApiError>;
    readonly stopAgent: (id: number) => Effect.Effect<void, ApiError>;
    readonly sendMessage: (id: number, content: string) => Effect.Effect<void, ApiError>;
    readonly skills: (owner: SkillOwner) => Effect.Effect<ReadonlyArray<SkillSummary>, ApiError>;
    readonly skill: (owner: SkillOwner, name: string) => Effect.Effect<Skill, ApiError>;
    readonly uploadSkill: (
      owner: SkillOwner,
      upload: Blob | Readonly<Record<string, string>>,
    ) => Effect.Effect<SkillSummary, ApiError>;
    readonly removeSkill: (owner: SkillOwner, name: string) => Effect.Effect<void, ApiError>;
    readonly routines: Effect.Effect<ReadonlyArray<Routine>, ApiError>;
    readonly createRoutine: (
      agentId: number,
      draft: RoutineDraft,
    ) => Effect.Effect<Routine, ApiError>;
    readonly updateRoutine: (
      id: string,
      changes: Partial<RoutineDraft & { enabled: boolean }>,
    ) => Effect.Effect<Routine, ApiError>;
    readonly removeRoutine: (id: string) => Effect.Effect<void, ApiError>;
    readonly runRoutine: (id: string) => Effect.Effect<RoutineRun, ApiError>;
    readonly memory: Effect.Effect<MemoryIndex, ApiError>;
    readonly addFact: (text: string) => Effect.Effect<Fact, ApiError>;
    readonly removeFact: (id: string) => Effect.Effect<void, ApiError>;
    readonly page: (id: string) => Effect.Effect<Page, ApiError>;
    readonly createPage: (draft: PageDraft) => Effect.Effect<Page, ApiError>;
    readonly updatePage: (
      id: string,
      changes: Partial<PageDraft> & { readonly revision: number },
    ) => Effect.Effect<Page, ApiError>;
    readonly revertPage: (id: string, revision: number) => Effect.Effect<Page, ApiError>;
    /** To the trash, or with `purge` for good. */
    readonly removePage: (id: string, purge: boolean) => Effect.Effect<void, ApiError>;
    readonly restorePage: (id: string) => Effect.Effect<Page, ApiError>;
    readonly tasks: Effect.Effect<ReadonlyArray<TaskSummary>, ApiError>;
    readonly task: (id: string) => Effect.Effect<FullTask, ApiError>;
    readonly createTask: (draft: TaskDraft) => Effect.Effect<FullTask, ApiError>;
    readonly updateTask: (
      id: string,
      changes: { readonly status?: TaskStatus; readonly ownerId?: number; readonly note?: string },
    ) => Effect.Effect<FullTask, ApiError>;
    readonly commentTask: (id: string, text: string) => Effect.Effect<FullTask, ApiError>;
    readonly promoteArtifact: (
      id: string,
      name: string,
      page: { readonly path: string; readonly title: string; readonly summary: string },
    ) => Effect.Effect<FullTask, ApiError>;
    readonly connectors: Effect.Effect<Connectors, ApiError>;
    readonly createConnector: (input: NewConnector) => Effect.Effect<Connector, ApiError>;
    readonly updateConnector: (
      id: string,
      changes: ConnectorChanges,
    ) => Effect.Effect<Connector, ApiError>;
    readonly removeConnector: (id: string) => Effect.Effect<void, ApiError>;
    readonly connectConnector: (id: string) => Effect.Effect<Connector, ApiError>;
    readonly disconnectConnector: (id: string) => Effect.Effect<Connector, ApiError>;
    /** The team, the Chief of Staff first, on every change; EventSource reconnects on its own. */
    readonly watchAgents: Stream.Stream<ReadonlyArray<AgentSummary>>;
    /** One agent's conversation on every commit. */
    readonly watchAgent: (id: number) => Stream.Stream<LiveAgentView>;
  }
>()("pibot/Api") {
  static readonly layer = Layer.effect(
    Api,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const workspaceId = workspaceIdOf(window.location.pathname);
      // Outside any workspace nothing asks for workspace routes, and the server would refuse this prefix.
      const workspaceBase = `/api/w/${workspaceId ?? "none"}`;
      const rootClient = http.pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")),
      );
      const workspaceClient = http.pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl(workspaceBase)),
      );

      // A failed request reads the server's `{ error }`; a 401 means the session is gone.
      const sendWith =
        (client: HttpClient.HttpClient) =>
        <A, I>(request: HttpClientRequest.HttpClientRequest, schema: Schema.Codec<A, I>) =>
          client.execute(request).pipe(
            Effect.mapError((cause) => new ApiError({ message: cause.message, signedOut: false })),
            Effect.flatMap((response: HttpClientResponse.HttpClientResponse) =>
              response.status >= 200 && response.status < 300
                ? response.json.pipe(
                    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
                    Effect.mapError(
                      (cause) => new ApiError({ message: cause.message, signedOut: false }),
                    ),
                  )
                : response.json.pipe(
                    Effect.orElseSucceed(() => undefined),
                    Effect.flatMap((body) =>
                      Effect.fail(
                        new ApiError({
                          message:
                            typeof body === "object" &&
                            body !== null &&
                            "error" in body &&
                            typeof body.error === "string"
                              ? body.error
                              : `Request failed with ${response.status}`,
                          signedOut: response.status === 401,
                        }),
                      ),
                    ),
                  ),
            ),
          );

      const send = sendWith(workspaceClient);
      const sendRoot = sendWith(rootClient);

      const get = <A, I>(path: string, schema: Schema.Codec<A, I>) =>
        send(HttpClientRequest.get(path), schema);
      const getRoot = <A, I>(path: string, schema: Schema.Codec<A, I>) =>
        sendRoot(HttpClientRequest.get(path), schema);
      const postRoot = <A, I>(path: string, schema: Schema.Codec<A, I>, body?: unknown) =>
        sendRoot(
          body === undefined
            ? HttpClientRequest.post(path)
            : HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
          schema,
        );
      const post = <A, I>(path: string, schema: Schema.Codec<A, I>, body?: unknown) =>
        send(
          body === undefined
            ? HttpClientRequest.post(path)
            : HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
          schema,
        );
      const patch = <A, I>(path: string, schema: Schema.Codec<A, I>, body: unknown) =>
        send(HttpClientRequest.patch(path).pipe(HttpClientRequest.bodyJsonUnsafe(body)), schema);
      const remove = (path: string) => send(HttpClientRequest.delete(path), Ok).pipe(Effect.asVoid);

      const skillsPath = (owner: SkillOwner) =>
        owner.kind === "person" ? "/skills" : `/agents/${owner.agentId}/skills`;

      /** Follows one server-sent event type, decoded as JSON. */
      const events = <A>(path: string, type: string, decode: (data: unknown) => A) =>
        Stream.callback<{ readonly data: A } | { readonly error: true }>(
          Effect.fnUntraced(function* (queue) {
            const source = yield* Effect.acquireRelease(
              Effect.sync(() => new EventSource(`${workspaceBase}${path}`)),
              (source) => Effect.sync(() => source.close()),
            );
            source.addEventListener(type, (event) => {
              Queue.offerUnsafe(queue, { data: decode(JSON.parse((event as MessageEvent).data)) });
            });
            source.onerror = () => {
              Queue.offerUnsafe(queue, { error: true });
            };
          }),
        );

      const decodeAgents = Schema.decodeUnknownSync(Schema.Array(AgentSummary));

      return Api.of({
        workspaceId,
        me: getRoot("/me", Me).pipe(
          Effect.catchIf(
            (error) => error.signedOut,
            () => Effect.succeed(null),
          ),
        ),
        createWorkspace: (name) => postRoot("/workspaces", WorkspaceInfo, { name }),
        renameWorkspace: (id, name) =>
          sendRoot(
            HttpClientRequest.patch(`/workspaces/${id}`).pipe(
              HttpClientRequest.bodyJsonUnsafe({ name }),
            ),
            WorkspaceInfo,
          ),
        removeWorkspace: (id) =>
          sendRoot(HttpClientRequest.delete(`/workspaces/${id}`), Ok).pipe(Effect.asVoid),
        models: get("/models", ModelCatalog),
        startLogin: postRoot("/auth/login", Schema.Struct({ url: Schema.String })),
        loginStatus: getRoot("/auth/login", LoginStatus),
        submitLoginRedirect: (url) => postRoot("/auth/login/redirect", LoginStatus, { url }),
        cancelLogin: postRoot("/auth/login/cancel", LoginStatus),
        signOut: postRoot("/auth/logout", Ok).pipe(Effect.asVoid),
        createAgent: (draft) => post("/agents", AgentSummary, draft),
        updateAgent: (id, changes) => patch(`/agents/${id}`, AgentSummary, changes),
        removeAgent: (id) => remove(`/agents/${id}`),
        stopAgent: (id) => post(`/agents/${id}/abort`, Ok).pipe(Effect.asVoid),
        sendMessage: (id, content) =>
          post(`/agents/${id}/messages`, Schema.Struct({ submissionId: Schema.Number }), {
            content,
            requestId: crypto.randomUUID(),
          }).pipe(Effect.asVoid),
        skills: (owner) => get(skillsPath(owner), Schema.Array(SkillSummary)),
        skill: (owner, name) => get(`${skillsPath(owner)}/${encodeURIComponent(name)}`, Skill),
        uploadSkill: (owner, upload) =>
          send(
            upload instanceof Blob
              ? HttpClientRequest.post(skillsPath(owner)).pipe(
                  HttpClientRequest.setBody(
                    HttpBody.raw(upload, { contentType: "application/zip" }),
                  ),
                )
              : HttpClientRequest.post(skillsPath(owner)).pipe(
                  HttpClientRequest.bodyJsonUnsafe({ files: upload }),
                ),
            SkillSummary,
          ),
        removeSkill: (owner, name) => remove(`${skillsPath(owner)}/${encodeURIComponent(name)}`),
        routines: get("/routines", Schema.Array(Routine)),
        createRoutine: (agentId, draft) => post("/routines", Routine, { agentId, ...draft }),
        updateRoutine: (id, changes) => patch(`/routines/${id}`, Routine, changes),
        removeRoutine: (id) => remove(`/routines/${id}`),
        runRoutine: (id) => post(`/routines/${id}/run`, RoutineRun),
        memory: get("/memory", MemoryIndex),
        addFact: (text) => post("/memory/facts", Fact, { text }),
        removeFact: (id) => remove(`/memory/facts/${encodeURIComponent(id)}`),
        page: (id) => get(`/memory/pages/${id}`, Page),
        createPage: (draft) => post("/memory/pages", Page, draft),
        updatePage: (id, changes) => patch(`/memory/pages/${id}`, Page, changes),
        revertPage: (id, revision) => post(`/memory/pages/${id}/revert`, Page, { revision }),
        removePage: (id, purge) => remove(`/memory/pages/${id}${purge ? "?purge=1" : ""}`),
        restorePage: (id) => post(`/memory/pages/${id}/restore`, Page),
        tasks: get("/tasks", Schema.Struct({ tasks: Schema.Array(TaskSummary) })).pipe(
          Effect.map((body) => body.tasks),
        ),
        task: (id) => get(`/tasks/${id}`, FullTask),
        createTask: (draft) => post("/tasks", FullTask, draft),
        updateTask: (id, changes) => patch(`/tasks/${id}`, FullTask, changes),
        commentTask: (id, text) => post(`/tasks/${id}/comments`, FullTask, { text }),
        promoteArtifact: (id, name, page) =>
          post(`/tasks/${id}/artifacts/${encodeURIComponent(name)}/promote`, FullTask, page),
        connectors: get("/connectors", Connectors),
        createConnector: (input) => post("/connectors", Connector, input),
        updateConnector: (id, changes) => patch(`/connectors/${id}`, Connector, changes),
        removeConnector: (id) => remove(`/connectors/${id}`),
        connectConnector: (id) => post(`/connectors/${id}/connect`, Connector),
        disconnectConnector: (id) => post(`/connectors/${id}/disconnect`, Connector),
        watchAgents: events("/agents/watch", "agents", decodeAgents).pipe(
          Stream.filterMap((event) =>
            "data" in event ? Result.succeed(event.data) : Result.failVoid,
          ),
        ),
        watchAgent: (id) =>
          events(`/agents/${id}/view`, "view", (data) =>
            toAgentView(data as ConversationView),
          ).pipe(
            Stream.mapAccum(
              (): AgentView | null => null,
              (last, event) => {
                const view = "data" in event ? event.data : last;
                const live: LiveAgentView = { connected: "data" in event, view };
                return [view, [live]];
              },
            ),
            // Nothing until the first event, so the view isn't shown as reconnecting before it connects.
            Stream.dropWhile((live) => !live.connected && live.view === null),
          ),
      });
    }),
  );
}
