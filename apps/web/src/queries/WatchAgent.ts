import { LiveAgentView } from "#domain/Transcript";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";
import { Schema } from "effect";

/** One agent's conversation, its system prompt and its stored settings, on every commit. */
export class WatchAgent extends Query.StreamService<WatchAgent>()("pibot/WatchAgent", {
  args: { id: Schema.Number },
  success: LiveAgentView,
  // Switching back to an agent seen a moment ago shows it at once.
  idleTimeToLive: "1 minute",
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ id }) =>
          api.watchAgent(id),
    ),
  );
}
