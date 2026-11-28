import { Route } from "@effect/ui";
import { Schema } from "effect";

/** What the memory page shows when no page is picked. */
export const MemoryView = Schema.Literals(["facts", "trash"]);
export type MemoryView = typeof MemoryView.Type;

export const AppRoute = Route.union({
  /** The workspace; `a` picks the agent, and without it the Chief of Staff shows. */
  Home: Route.make("/", { search: { a: Schema.optional(Schema.Int) } }),
  /** The team's tasks; `task` picks the one shown beside the list. */
  Tasks: Route.make("/tasks", { search: { task: Schema.optional(Schema.String) } }),
  /** The team's memory; `page` picks a page, or `view` the facts or the trash. */
  Memory: Route.make("/memory", {
    search: { page: Schema.optional(Schema.String), view: Schema.optional(MemoryView) },
  }),
  NotFound: Route.make("/*"),
});
export type AppRoute = typeof AppRoute.Type;

/** The workspace showing one agent, or the Chief of Staff for `undefined`. */
export const agentRoute = (id: number | undefined) =>
  AppRoute.Home({ search: id === undefined ? {} : { a: id } });

/** The tasks page, with one task open beside the list. */
export const tasksRoute = (task?: string) =>
  AppRoute.Tasks({ search: task === undefined ? {} : { task } });

/** The memory page, showing a page, the facts, or the trash. */
export const memoryRoute = (show?: { readonly page: string } | { readonly view: MemoryView }) =>
  AppRoute.Memory({ search: show ?? {} });
