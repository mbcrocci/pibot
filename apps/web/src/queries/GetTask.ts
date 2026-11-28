import { ApiError, FullTask, TasksTag } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";
import { Schema } from "effect";

/** A task with its brief, comments, history, and artifacts. */
export class GetTask extends Query.Service<GetTask>()("pibot/GetTask", {
  args: { id: Schema.String },
  success: FullTask,
  error: ApiError,
  staleTime: "5 seconds",
  tags: [TasksTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id }) =>
          api.task(id),
    ),
  );
}
