import { ApiError, SkillOwner, SkillSummary, SkillsTag } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";
import { Schema } from "effect";

/** The person's skills, which every agent shares, or one agent's own. */
export class ListSkills extends Query.Service<ListSkills>()("pibot/ListSkills", {
  args: { owner: SkillOwner },
  success: Schema.Array(SkillSummary),
  error: ApiError,
  staleTime: "30 seconds",
  tags: [SkillsTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ owner }) =>
          api.skills(owner),
    ),
  );
}
