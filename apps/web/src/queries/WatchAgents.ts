import { AgentSummary, AgentsTag } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";
import { Schema } from "effect";

/** The person's agents, the Chief of Staff first, following the server as runs start and finish. */
export class WatchAgents extends Query.StreamService<WatchAgents>()("pibot/WatchAgents", {
  success: Schema.Array(AgentSummary),
  tags: [AgentsTag],
}) {
  static readonly layer = this.toLayer(Api.useSync((api) => () => api.watchAgents));
}
