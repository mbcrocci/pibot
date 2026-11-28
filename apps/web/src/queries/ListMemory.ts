import { ApiError, MemoryIndex, MemoryTag } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";

/** The team's facts, its pages without their content, and the trash. */
export class ListMemory extends Query.Service<ListMemory>()("pibot/ListMemory", {
  success: MemoryIndex,
  error: ApiError,
  staleTime: "5 seconds",
  tags: [MemoryTag],
}) {
  static readonly layer = this.toLayer(Api.useSync((api) => () => api.memory));
}
