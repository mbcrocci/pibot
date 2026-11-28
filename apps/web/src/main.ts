import "./styles.css";
import { Router } from "@effect/ui";
import { BrowserHost, BrowserRouter } from "@effect/ui/html";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { isWorkspaceId, workspaceIdOf } from "#domain/WorkspaceId";
import { App } from "./App.ts";
import { AppRoute } from "./routes.ts";

// The routes sit under the workspace's ID, as in `/w-3f9a1c0d2e4b/tasks`; switching workspaces loads the page again.
const props = Effect.map(Router.props(AppRoute), ({ route }) => ({
  route,
  workspaceId: workspaceIdOf(window.location.pathname),
}));

const Main = BrowserHost.mount(App, props, document.getElementById("root")!).pipe(
  Layer.provide([
    BrowserRouter.layer({ routes: AppRoute, base: isWorkspaceId }),
    FetchHttpClient.layer,
  ]),
);

Layer.launch(Main).pipe(Effect.runFork);
