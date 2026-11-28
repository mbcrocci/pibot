import type { CatalogModel, ModelChoice, ThinkingLevel } from "#domain/Api";
import { Menu } from "@effect/ui-kit";
import type { Html } from "@effect/ui/html";
import { Check, ChevronDown } from "lucide";
import { buttonClass, Icon, menuItemClass, menuLabelClass, menuPopupClass } from "./ui.ts";

const levelNames: Record<ThinkingLevel, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

const keyOf = (model: { provider: string; modelId: string }) =>
  `${model.provider}/${model.modelId}`;

/** Keeps the thinking level when the new model supports it, else medium, else its lowest level. */
const levelFor = (model: CatalogModel, current: ThinkingLevel): ThinkingLevel => {
  if (model.thinkingLevels.includes(current)) return current;
  if (model.thinkingLevels.includes("medium")) return "medium";
  return model.thinkingLevels[0] ?? "off";
};

const triggerClass = `${buttonClass("outline", "xs")} shadow-none`;

const radioItemClass = `${menuItemClass} pr-8`;

/** Two menus: one picks the model the agent runs, the other how hard it thinks. */
export const ModelSelector = <M>(
  h: Html.H<M>,
  options: {
    readonly models: ReadonlyArray<CatalogModel>;
    readonly value: ModelChoice;
    readonly modelMenuOpen: boolean;
    readonly levelMenuOpen: boolean;
    readonly onModelMenu: (open: boolean) => M;
    readonly onLevelMenu: (open: boolean) => M;
    readonly onChange: (choice: ModelChoice) => M;
  },
) => {
  const { models, value } = options;
  const current = models.find((model) => keyOf(model) === keyOf(value.model));
  // An agent may run a model outside the menu.
  const levels = current?.thinkingLevels ?? [value.thinkingLevel];
  const quiet = {
    Highlighted: () => undefined,
    RequestedQuery: () => undefined,
    Settled: () => undefined,
  };

  return [
    Menu(h, {
      key: "model",
      props: {
        open: options.modelMenuOpen,
        side: "top",
        align: "start",
        sideOffset: 4,
        items: models.map((model) => ({
          value: keyOf(model),
          label: model.name,
          disabled: !model.available,
          checked: keyOf(model) === keyOf(value.model),
        })),
      },
      onEmit: {
        ...quiet,
        RequestedOpen: () => options.onModelMenu(true),
        RequestedClose: () => options.onModelMenu(false),
        Picked: ({ value: key }) => {
          const model = models.find((item) => keyOf(item) === key);
          return model === undefined
            ? undefined
            : options.onChange({
                model: { provider: model.provider, modelId: model.modelId },
                thinkingLevel: levelFor(model, value.thinkingLevel),
              });
        },
      },
      view: (modelMenu) =>
        h.div.class("contents").children(
          modelMenu
            .trigger({ element: h.button.attr("type", "button") })
            .class(triggerClass)
            .attr("aria-label", `Model: ${current?.name ?? value.model.modelId}`)
            .children(current?.name ?? value.model.modelId, Icon(h, ChevronDown)),
          modelMenu.positioner(h.div.class("z-50 outline-none")).children(
            modelMenu.popup(h.div.class(menuPopupClass, "w-56")).children(
              h.div.class(menuLabelClass).children("OpenAI"),
              modelMenu.radioGroup(h.div).children(
                models.map((model) =>
                  modelMenu
                    .radioItem({
                      element: h.div.key(keyOf(model)),
                      value: keyOf(model),
                      closeOnClick: true,
                    })
                    .class(radioItemClass)
                    .children(
                      model.name,
                      h.span
                        .class(
                          "pointer-events-none absolute right-2 flex items-center justify-center",
                        )
                        .children(
                          modelMenu
                            .radioItemIndicator({ element: h.span, value: keyOf(model) })
                            ?.children(Icon(h, Check)),
                        ),
                    ),
                ),
              ),
              models.some((model) => !model.available) &&
                h.p
                  .class("px-2 py-1.5 text-xs text-muted-foreground")
                  .children("Sign in with ChatGPT to use these models."),
            ),
          ),
        ),
    }),
    Menu(h, {
      key: "thinking",
      props: {
        open: options.levelMenuOpen,
        disabled: levels.length < 2,
        side: "top",
        align: "start",
        sideOffset: 4,
        items: levels.map((level) => ({
          value: level,
          label: levelNames[level],
          checked: level === value.thinkingLevel,
        })),
      },
      onEmit: {
        ...quiet,
        RequestedOpen: () => options.onLevelMenu(true),
        RequestedClose: () => options.onLevelMenu(false),
        Picked: ({ value: level }) =>
          options.onChange({ model: value.model, thinkingLevel: level as ThinkingLevel }),
      },
      view: (levelMenu) =>
        h.div.class("contents").children(
          levelMenu
            .trigger({ element: h.button.attr("type", "button") })
            .class(triggerClass)
            .attr("aria-label", `Thinking: ${levelNames[value.thinkingLevel]}`)
            .children(
              h.span.class("text-muted-foreground").children("Thinking"),
              levelNames[value.thinkingLevel],
              Icon(h, ChevronDown),
            ),
          levelMenu.positioner(h.div.class("z-50 outline-none")).children(
            levelMenu.popup(h.div.class(menuPopupClass, "w-40")).children(
              h.div.class(menuLabelClass).children("Thinking"),
              levelMenu.radioGroup(h.div).children(
                levels.map((level) =>
                  levelMenu
                    .radioItem({ element: h.div.key(level), value: level, closeOnClick: true })
                    .class(radioItemClass)
                    .children(
                      levelNames[level],
                      h.span
                        .class(
                          "pointer-events-none absolute right-2 flex items-center justify-center",
                        )
                        .children(
                          levelMenu
                            .radioItemIndicator({ element: h.span, value: level })
                            ?.children(Icon(h, Check)),
                        ),
                    ),
                ),
              ),
            ),
          ),
        ),
    }),
  ];
};
