import { ApiError, Me, MeTag } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";
import { Schema } from "effect";

/** The signed-in person, or null when signed out. A sign-in or sign-out invalidates it. */
export class GetMe extends Query.Service<GetMe>()("pibot/GetMe", {
  success: Schema.NullOr(Me),
  error: ApiError,
  staleTime: "Infinity",
  tags: [MeTag],
}) {
  static readonly layer = this.toLayer(Api.useSync((api) => () => api.me));
}
