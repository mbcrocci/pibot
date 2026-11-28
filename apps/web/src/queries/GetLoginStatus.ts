import { ApiError, LoginStatus } from "#domain/Api";
import { Api } from "#services/Api";
import { Query } from "@effect/ui";
import { Schema } from "effect";

/** The sign-in in progress, polled every second while the sign-in page watches it; one entry per attempt. */
export class GetLoginStatus extends Query.Service<GetLoginStatus>()("pibot/GetLoginStatus", {
  args: { attempt: Schema.Number },
  success: LoginStatus,
  error: ApiError,
  staleTime: 0,
  refetchInterval: "1 second",
}) {
  static readonly layer = this.toLayer(Api.useSync((api) => () => api.loginStatus));
}
