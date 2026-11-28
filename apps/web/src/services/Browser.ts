import { workspaceIdOf } from "#domain/WorkspaceId";
import { Context, Effect, Layer, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";

/** A tab the page opened, to point somewhere once the address is known. */
export interface Tab {
  readonly navigate: (url: string) => void;
  readonly close: () => void;
}

/** Agent IDs repeat across workspaces, so each workspace keeps its own. */
const seenKey = () => `pibot:seen:${workspaceIdOf(window.location.pathname) ?? ""}`;

const LAST_WORKSPACE_KEY = "pibot:workspace";

/** The newest entry the person has seen of each agent, by agent ID. */
export const Seen = Schema.Record(Schema.String, Schema.Number);
export type Seen = typeof Seen.Type;

/**
 * What the page asks of the browser outside its own document: the clipboard, tabs, local storage, and loading
 * another workspace.
 */
export class Browser extends Context.Service<
  Browser,
  {
    readonly copy: (text: string) => Effect.Effect<void>;
    /** Opens a blank tab, inside the click so popup blockers allow it, to navigate once there's an address. */
    readonly openBlankTab: Effect.Effect<Tab | null>;
    readonly openTab: (url: string) => Effect.Effect<void>;
    readonly loadSeen: Effect.Effect<Seen>;
    readonly saveSeen: (seen: Seen) => Effect.Effect<void>;
    /** The workspace this browser was last in, to land there again. */
    readonly loadLastWorkspace: Effect.Effect<string | null>;
    readonly saveLastWorkspace: (id: string) => Effect.Effect<void>;
    /**
     * Loads the page again at `url`, as switching workspaces does, so nothing from the last workspace carries over.
     * `replace` leaves no history entry for the page it leaves.
     */
    readonly load: (url: string, replace: boolean) => Effect.Effect<void>;
  }
>()("pibot/Browser") {
  static readonly layer = Layer.effect(
    Browser,
    Effect.gen(function* () {
      const keyValues = yield* KeyValueStore.KeyValueStore;
      const store = KeyValueStore.toSchemaStore(keyValues, Seen);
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
        loadSeen: Effect.suspend(() => store.get(seenKey())).pipe(
          Effect.map((seen) => (seen._tag === "Some" ? seen.value : {})),
          Effect.orElseSucceed(() => ({})),
        ),
        saveSeen: (seen) => Effect.suspend(() => store.set(seenKey(), seen)).pipe(Effect.ignore),
        loadLastWorkspace: keyValues.get(LAST_WORKSPACE_KEY).pipe(
          Effect.map((id) => id ?? null),
          Effect.orElseSucceed(() => null),
        ),
        saveLastWorkspace: (id) => keyValues.set(LAST_WORKSPACE_KEY, id).pipe(Effect.ignore),
        load: (url, replace) =>
          Effect.sync(() => {
            if (replace) window.location.replace(url);
            else window.location.assign(url);
          }),
      });
    }),
  ).pipe(Layer.provide(KeyValueStore.layerStorage(() => localStorage)));
}
