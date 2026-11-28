import { errorText, LoginStatus } from "#domain/Api";
import { GetLoginStatus } from "#queries/GetLoginStatus";
import { Api } from "#services/Api";
import { Browser } from "#services/Browser";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { Bot, ExternalLink } from "lucide";
import { Button, buttonClass, ErrorText, Icon, inputClass, Spinner } from "./ui.ts";

const SignInMessage = UiSchema.TaggedEnum({
  ClickedContinue: {},
  SucceededStartLogin: { url: Schema.String },
  FailedStartLogin: { error: Schema.String },
  PolledLoginStatus: { status: Schema.NullOr(LoginStatus), error: Schema.NullOr(Schema.String) },
  UpdatedRedirect: { value: Schema.String },
  SubmittedRedirect: {},
  FailedSubmitLoginRedirect: { error: Schema.String },
  ClickedCancel: {},
  CompletedCancelLogin: {},
});

const SignInEvents = UiSchema.TaggedEnum({ SignedIn: {} });

/** Opens the sign-in tab inside the click, so popup blockers allow it, and points it at the URL once there is one. */
class StartLogin extends Command.Service<StartLogin>()("auth/StartLogin", {
  success: SignInMessage,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api;
      const browser = yield* Browser;
      return () =>
        Effect.gen(function* () {
          const tab = yield* browser.openBlankTab;
          return yield* api.startLogin.pipe(
            Effect.map(({ url }) => {
              tab?.navigate(url);
              return SignInMessage.SucceededStartLogin({ url });
            }),
            Effect.catch((error) =>
              Effect.sync(() => {
                tab?.close();
                return SignInMessage.FailedStartLogin({ error: error.message });
              }),
            ),
          );
        });
    }),
  );
}

class SubmitLoginRedirect extends Command.Service<SubmitLoginRedirect>()(
  "auth/SubmitLoginRedirect",
  { args: { url: Schema.String }, success: Schema.Union([SignInMessage, Component.Noop]) },
) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) =>
        ({ url }) =>
          api.submitLoginRedirect(url).pipe(
            Effect.match({
              // The poll notices the sign-in.
              onSuccess: () => Component.noop,
              onFailure: (error) =>
                SignInMessage.FailedSubmitLoginRedirect({ error: error.message }),
            }),
          ),
    ),
  );
}

class CancelLogin extends Command.Service<CancelLogin>()("auth/CancelLogin", {
  success: SignInMessage,
}) {
  static readonly layer = this.toLayer(
    Api.useSync(
      (api) => () =>
        api.cancelLogin.pipe(Effect.ignore, Effect.as(SignInMessage.CompletedCancelLogin())),
    ),
  );
}

/** The signed-out page: Sign in with ChatGPT is the only way in, and creates the account on first use. */
export const SignInNoDeps = Html.component({
  name: "SignIn",
  model: Schema.Struct({
    /** `starting` until the server has a sign-in URL, then `waiting` while the person signs in, in the other tab. */
    phase: Schema.Literals(["idle", "starting", "waiting"]),
    url: Schema.NullOr(Schema.String),
    /** Each sign-in polls its own status entry, so an earlier attempt's answer never shows. */
    attempt: Schema.Number,
    redirect: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: SignInMessage,
  events: SignInEvents,
  queries: {
    status: {
      query: GetLoginStatus,
      args: ({ model }) => (model.phase === "waiting" ? { attempt: model.attempt } : undefined),
      onChange: (result) =>
        result._tag === "Success"
          ? SignInMessage.PolledLoginStatus({ status: result.value, error: null })
          : result._tag === "Failure"
            ? SignInMessage.PolledLoginStatus({ status: null, error: errorText(result.cause) })
            : SignInMessage.PolledLoginStatus({ status: null, error: null }),
    },
  },
  restore: false,
}).make({
  init: () => ({ phase: "idle", url: null, attempt: 0, redirect: "", error: null }),
  update: {
    ClickedContinue: ($) =>
      $.evolve({
        phase: "starting",
        url: null,
        error: null,
        redirect: "",
        attempt: (n) => n + 1,
      }).run(StartLogin.make()),
    SucceededStartLogin: ($, { url }) => $.evolve({ phase: "waiting", url }),
    FailedStartLogin: ($, { error }) => $.evolve({ phase: "idle", error }),
    PolledLoginStatus: ($, { status, error }) => {
      if (error !== null) return $.evolve({ error });
      if (status === null || $.model.phase !== "waiting") return $.model;
      switch (status.status) {
        case "signed_in":
          return $.evolve({ phase: "idle" }).emit(SignInEvents.SignedIn());
        case "error":
          return $.evolve({ phase: "idle", error: status.error });
        case "idle":
          return $.evolve({ phase: "idle" });
        case "pending":
          return status.url === undefined ? $.model : $.evolve({ url: status.url });
      }
    },
    UpdatedRedirect: ($, { value }) => $.evolve({ redirect: value }),
    SubmittedRedirect: ($) =>
      $.model.redirect.trim() === ""
        ? $.model
        : $.evolve({ error: null }).run(SubmitLoginRedirect.make({ url: $.model.redirect.trim() })),
    FailedSubmitLoginRedirect: ($, { error }) => $.evolve({ error }),
    ClickedCancel: ($) => $.run(CancelLogin.make()),
    CompletedCancelLogin: ($) => $.evolve({ phase: "idle", url: null }),
  },
  view: (h, model) =>
    h.main
      .class("relative isolate grid min-h-dvh place-items-center overflow-hidden bg-background p-6")
      .children(
        h.div
          .attr("aria-hidden", "true")
          .class("pointer-events-none absolute inset-0 -z-10 bg-field"),
        h.div
          .attr("aria-hidden", "true")
          .class(
            "pointer-events-none absolute top-1/2 left-1/2 -z-10 size-[32rem] -translate-x-1/2 -translate-y-[60%] rounded-full bg-signal/6 blur-3xl",
          ),
        h.div
          .class(
            "flex w-full max-w-sm flex-col gap-8 animate-in fade-in-0 slide-in-from-bottom-2 duration-400 ease-out motion-reduce:animate-none",
          )
          .children(
            h.div
              .class("flex flex-col items-center gap-4 text-center")
              .children(
                h.div
                  .class(
                    "flex size-12 items-center justify-center rounded-2xl bg-signal text-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.35),0_0_40px_-8px_var(--signal)]",
                  )
                  .children(Icon(h, Bot, "size-6")),
                h.div
                  .class("flex flex-col items-center gap-2")
                  .children(
                    h.span.class("label-mono text-muted-foreground/70").children("Agent workspace"),
                    h.h1.class("font-mono text-3xl font-semibold tracking-tight").children("pibot"),
                  ),
                h.p
                  .class("text-sm/relaxed text-balance text-muted-foreground")
                  .children(
                    "Your Chief of Staff and a team of agents that work together for you. They run on your ChatGPT subscription.",
                  ),
              ),
            model.phase === "idle"
              ? Button(h, "default", "lg")
                  .class("h-10 rounded-xl")
                  .on("click", SignInMessage.ClickedContinue())
                  .children("Continue with ChatGPT")
              : h.div.class("flex flex-col gap-4 text-sm").children(
                  h.div
                    .class("flex items-center gap-2 text-muted-foreground")
                    .children(Spinner(h, "size-4"), "Waiting for you to finish signing in…"),
                  model.url !== null &&
                    h.a
                      .attrs({ href: model.url, target: "_blank", rel: "noreferrer" })
                      .class(buttonClass("outline", "sm"), "self-start")
                      .children(Icon(h, ExternalLink), "Open the sign-in page"),
                  h.form
                    .class("flex flex-col gap-2")
                    .on("submit", SignInMessage.SubmittedRedirect())
                    .children(
                      h.label
                        .attr("for", "chatgpt-redirect")
                        .class("text-muted-foreground")
                        .children(
                          "If the page doesn't finish on its own, paste the address it ended on:",
                        ),
                      h.div.class("flex gap-2").children(
                        h.input
                          .attrs({
                            id: "chatgpt-redirect",
                            placeholder: "http://127.0.0.1:1455/auth/callback?code=…",
                          })
                          .class(inputClass)
                          .value(model.redirect)
                          .on("input", ({ value }) => SignInMessage.UpdatedRedirect({ value })),
                        h.button
                          .attr("type", "submit")
                          .class(buttonClass("secondary"))
                          .disabled(model.redirect.trim() === "")
                          .children("Submit"),
                      ),
                    ),
                  Button(h, "ghost")
                    .class("self-start")
                    .on("click", SignInMessage.ClickedCancel())
                    .children("Cancel"),
                ),
            ErrorText(h, model.error, "text-center"),
          ),
      ),
});

export const SignIn = SignInNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      StartLogin.layer,
      SubmitLoginRedirect.layer,
      CancelLogin.layer,
      GetLoginStatus.layer,
    ).pipe(Layer.provide([Api.layer, Browser.layer])),
  ),
);
