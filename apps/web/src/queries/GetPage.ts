import { ApiError, MemoryTag, Page } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";
import { Schema } from "effect";

/** A page with its content, history, and the pages linking to it. */
export class GetPage extends Query.Service<GetPage>()("pibot/GetPage", {
  args: { id: Schema.String },
  success: Page,
  error: ApiError,
  staleTime: "5 seconds",
  tags: [MemoryTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id }) =>
          api.page(id),
    ),
  );
}
