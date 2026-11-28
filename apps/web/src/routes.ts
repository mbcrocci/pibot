import { Route } from "@effect/ui";
import { Schema } from "effect";

export const AppRoute = Route.union({
  /** The workspace; `a` picks the agent, and without it the Chief of Staff shows. */
  Home: Route.make("/", { search: { a: Schema.optional(Schema.Int) } }),
  NotFound: Route.make("/*"),
});
export type AppRoute = typeof AppRoute.Type;

/** The workspace showing one agent, or the Chief of Staff for `undefined`. */
export const agentRoute = (id: number | undefined) =>
  AppRoute.Home({ search: id === undefined ? {} : { a: id } });
