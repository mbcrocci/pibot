import { ApiError, ModelCatalog } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";

/** The models an agent can run, their thinking levels, and the default. */
export class GetModels extends Query.Service<GetModels>()("pibot/GetModels", {
  success: ModelCatalog,
  error: ApiError,
  staleTime: "10 minutes",
}) {
  static readonly layer = this.toLayer(Api.useSync((api) => () => api.models));
}
