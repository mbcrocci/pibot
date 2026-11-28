import { ApiError, TaskSummary, TasksTag } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";
import { Schema } from "effect";

/** The team's tasks, without their briefs, comments, and artifacts. */
export class ListTasks extends Query.Service<ListTasks>()("pibot/ListTasks", {
  success: Schema.Array(TaskSummary),
  error: ApiError,
  staleTime: "5 seconds",
  tags: [TasksTag],
}) {
  static readonly layer = this.toLayer(Api.useSync((api) => () => api.tasks));
}
