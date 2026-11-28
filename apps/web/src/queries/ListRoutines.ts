import { ApiError, Routine, RoutinesTag } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";
import { Schema } from "effect";

/** The person's routines with `nextRunAt` and their latest runs. */
export class ListRoutines extends Query.Service<ListRoutines>()("pibot/ListRoutines", {
  success: Schema.Array(Routine),
  error: ApiError,
  staleTime: "5 seconds",
  tags: [RoutinesTag],
}) {
  static readonly layer = this.toLayer(Api.useSync((api) => () => api.routines));
}
