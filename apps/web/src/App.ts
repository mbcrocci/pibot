import { MeTag } from "#domain/Api";
import { GetMe } from "#queries/GetMe";
import { Api } from "#services/Api";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { SignIn } from "./components/SignIn.ts";
import { Workspace } from "./components/Workspace.ts";
import { agentRoute, AppRoute } from "./routes.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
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

const homeOf = (route: AppRoute) => (route._tag === "Home" ? route : agentRoute(undefined));

export const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage,
  queries: { me: { query: GetMe, args: () => ({}) } },
}).make({
  init: ($) =>
    $.props.route._tag === "Home"
      ? { route: $.props.route }
      : $.set({ route: homeOf($.props.route) }).run(
          Router.replace(AppRoute, homeOf($.props.route)).pipe(Command.asNoop),
        ),
  update: {
    ChangedRoute: ($, { route }) =>
      route._tag === "Home"
        ? $.evolve({ route })
        : $.evolve({ route: homeOf(route) }).run(
            Router.replace(AppRoute, homeOf(route)).pipe(Command.asNoop),
          ),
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
    return person === null
      ? SignIn(h, { onEmit: { SignedIn: () => AppMessage.SignedInSignIn() } })
      : Workspace(h, {
          props: {
            me: person,
            selected: model.route._tag === "Home" ? (model.route.search.a ?? null) : null,
          },
          onEmit: { RequestedSignOut: () => AppMessage.RequestedSignOutWorkspace() },
        });
  },
});

export const App = AppNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetMe.layer, RefreshMe.layer, SignOut.layer).pipe(Layer.provide(Api.layer)),
  ),
);
