import { ApiError, Skill, SkillOwner, SkillsTag } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";
import { Schema } from "effect";

/** A skill with the contents of all its files. */
export class GetSkill extends Query.Service<GetSkill>()("pibot/GetSkill", {
  args: { owner: SkillOwner, name: Schema.String },
  success: Skill,
  error: ApiError,
  staleTime: "30 seconds",
  tags: [SkillsTag],
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ owner, name }) =>
          api.skill(owner, name),
    ),
  );
}
