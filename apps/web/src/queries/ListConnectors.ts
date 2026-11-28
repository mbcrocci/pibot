import { ApiError, Connectors, ConnectorsTag } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";

/** The person's connectors, with their status and grants, and the presets they can add. */
export class ListConnectors extends Query.Service<ListConnectors>()("pibot/ListConnectors", {
  success: Connectors,
  error: ApiError,
  staleTime: 0,
  tags: [ConnectorsTag],
  // Follow sign-ins and connections in progress.
  refetchInterval: (result) =>
    result._tag === "Success" &&
    result.value.connectors.some(
      (item) => item.status.state === "authorizing" || item.status.state === "connecting",
    )
      ? "2 seconds"
      : undefined,
}) {
  static readonly layer = this.toLayer(Api.useSync((api) => () => api.connectors));
}
