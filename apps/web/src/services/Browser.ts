import { Context, Effect, Layer, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";

/** A tab the page opened, to point somewhere once the address is known. */
export interface Tab {
  readonly navigate: (url: string) => void;
  readonly close: () => void;
}

const SEEN_KEY = "pibot:seen";

/** The newest entry the person has seen of each agent, by agent ID. */
export const Seen = Schema.Record(Schema.String, Schema.Number);
export type Seen = typeof Seen.Type;

/** What the page asks of the browser outside its own document: the clipboard, tabs and local storage. */
export class Browser extends Context.Service<
  Browser,
  {
    readonly copy: (text: string) => Effect.Effect<void>;
    /** Opens a blank tab, inside the click so popup blockers allow it, to navigate once there's an address. */
    readonly openBlankTab: Effect.Effect<Tab | null>;
    readonly openTab: (url: string) => Effect.Effect<void>;
    readonly loadSeen: Effect.Effect<Seen>;
    readonly saveSeen: (seen: Seen) => Effect.Effect<void>;
  }
>()("pibot/Browser") {
  static readonly layer = Layer.effect(
    Browser,
    Effect.gen(function* () {
      const store = KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, Seen);
      return Browser.of({
        copy: (text) => Effect.promise(() => navigator.clipboard.writeText(text).catch(() => {})),
        openBlankTab: Effect.sync(() => {
          const tab = window.open("about:blank", "_blank");
          return tab === null
            ? null
            : {
                navigate: (url: string) => {
                  tab.location.href = url;
                },
                close: () => tab.close(),
              };
        }),
        openTab: (url) =>
          Effect.sync(() => {
            window.open(url, "_blank");
          }),
        loadSeen: store.get(SEEN_KEY).pipe(
          Effect.map((seen) => (seen._tag === "Some" ? seen.value : {})),
          Effect.orElseSucceed(() => ({})),
        ),
        saveSeen: (seen) => store.set(SEEN_KEY, seen).pipe(Effect.ignore),
      });
    }),
  ).pipe(Layer.provide(KeyValueStore.layerStorage(() => localStorage)));
}
