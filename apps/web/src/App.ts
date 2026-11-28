import { type Me, MeTag } from "#domain/Api";
import { workspacePath } from "#domain/WorkspaceId";
import { GetMe } from "#queries/GetMe";
import { Api } from "#services/Api";
import { Browser } from "#services/Browser";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { SignIn } from "./components/SignIn.ts";
import { Workspace } from "./components/Workspace.ts";
import { agentRoute, AppRoute } from "./routes.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ChangedMe: {},
  SignedInSignIn: {},
  RequestedSignOutWorkspace: {},
});

/** Checks who is signed in again, as after a sign-in completes. */
class RefreshMe extends Command.Service<RefreshMe>()("auth/RefreshMe", {
  invalidates: () => [MeTag],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

/** Ends this browser's session; the person's agents keep working. */
class SignOut extends Command.Service<SignOut>()("auth/SignOut", { invalidates: () => [MeTag] }) {
  static readonly layer = this.toLayer(Api.useSync((api) => () => Effect.ignore(api.signOut)));
}

/**
 * Loads the page in one of the person's workspaces: the one this browser was last in, or their first. `path` is
 * where to land in it.
 */
class EnterWorkspace extends Command.Service<EnterWorkspace>()("auth/EnterWorkspace", {
  args: { ids: Schema.Array(Schema.String), path: Schema.String },
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Browser.useSync(
      (browser) =>
        ({ ids, path }) =>
          Effect.flatMap(browser.loadLastWorkspace, (last) => {
            const id = last !== null && ids.includes(last) ? last : ids[0];
            return id === undefined ? Effect.void : browser.load(workspacePath(id, path), true);
          }),
    ),
  );
}

/** The person's workspace the page's URL names, if it is one of theirs. */
const currentOf = (me: Me, workspaceId: string | null) =>
  me.workspaces.find((workspace) => workspace.id === workspaceId);

/** An unknown path goes to the workspace's home. */
const knownOf = (route: AppRoute) => (route._tag === "NotFound" ? agentRoute(undefined) : route);

export const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({
    route: AppRoute,
    /** The workspace the page's URL names; null outside any. */
    workspaceId: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage,
  queries: {
    me: { query: GetMe, args: () => ({}), onChange: () => AppMessage.ChangedMe() },
  },
}).make({
  init: ($) =>
    $.props.route._tag !== "NotFound"
      ? { route: $.props.route }
      : $.set({ route: knownOf($.props.route) }).run(
          Router.replace(AppRoute, knownOf($.props.route)).pipe(Command.asNoop),
        ),
  update: {
    ChangedRoute: ($, { route }) =>
      route._tag !== "NotFound"
        ? $.evolve({ route })
        : $.evolve({ route: knownOf(route) }).run(
            Router.replace(AppRoute, knownOf(route)).pipe(Command.asNoop),
          ),
    // Outside any of the person's workspaces, as at `/` or in a removed workspace, the page moves into one.
    ChangedMe: ($) => {
      const me = AsyncResult.isSuccess($.queries.me) ? $.queries.me.value : null;
      if (me === null || currentOf(me, $.props.workspaceId) !== undefined) return $.model;
      // A path without a workspace keeps its place; one in a workspace that is gone starts over.
      const path = AppRoute.print(
        $.props.workspaceId === null ? $.model.route : agentRoute(undefined),
      );
      return $.run(EnterWorkspace.make({ ids: me.workspaces.map((item) => item.id), path }));
    },
    SignedInSignIn: ($) => $.run(RefreshMe.make()),
    RequestedSignOutWorkspace: ($) => $.run(SignOut.make()),
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
  ],
  head: () => [Head.title("pibot")],
  view: (h, model) => {
    const me = h.queries.me;
    // Waiting for the first answer shows nothing; a failure other than a sign-out shows the sign-in page too.
    if (AsyncResult.isInitial(me)) return h.div;
    const person = AsyncResult.isSuccess(me) ? me.value : null;
    if (person === null) {
      return SignIn(h, { onEmit: { SignedIn: () => AppMessage.SignedInSignIn() } });
    }
    const workspace = currentOf(person, h.props.workspaceId);
    // Nothing while the page moves into a workspace.
    return workspace === undefined
      ? h.div
      : Workspace(h, {
          props: { me: person, workspace, route: model.route },
          onEmit: { RequestedSignOut: () => AppMessage.RequestedSignOutWorkspace() },
        });
  },
});

export const App = AppNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetMe.layer, RefreshMe.layer, SignOut.layer, EnterWorkspace.layer).pipe(
      Layer.provide([Api.layer, Browser.layer]),
    ),
  ),
);
