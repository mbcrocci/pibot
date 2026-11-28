import type {
  AssistantMessage,
  Message,
  SystemMessage,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai";
import type { ConversationView, LiveState, ToolSlot } from "@earendil-works/pi-durable";
import { Schema } from "effect";
import { ModelRef, ThinkingLevel } from "./Api.ts";

/** One step the agent takes inside a turn, rendered as a trace row. */
export const Step = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("thinking"),
    id: Schema.String,
    text: Schema.String,
    running: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    id: Schema.String,
    name: Schema.String,
    args: Schema.Unknown,
    status: Schema.Literals(["pending", "running", "done", "error"]),
    output: Schema.optional(Schema.String),
  }),
]);
export type Step = typeof Step.Type;
export type ThinkingStep = Extract<Step, { kind: "thinking" }>;
export type ToolStep = Extract<Step, { kind: "tool" }>;

export const AssistantPart = Schema.Union([
  Schema.Struct({ type: Schema.Literal("steps"), steps: Schema.Array(Step) }),
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
]);
export type AssistantPart = typeof AssistantPart.Type;

export const UserTurn = Schema.Struct({
  role: Schema.Literal("user"),
  id: Schema.String,
  text: Schema.String,
  /** A teammate, a connector for messages from outside, a routine, or a task; absent for the person's own messages. */
  from: Schema.optional(Schema.Struct({ id: Schema.optional(Schema.Number), name: Schema.String })),
});
export type UserTurn = typeof UserTurn.Type;

export const AssistantTurn = Schema.Struct({
  role: Schema.Literal("assistant"),
  id: Schema.String,
  parts: Schema.Array(AssistantPart),
  /** The turn still receives the live generation. */
  streaming: Schema.Boolean,
  error: Schema.optional(Schema.String),
});
export type AssistantTurn = typeof AssistantTurn.Type;

export const Turn = Schema.Union([UserTurn, AssistantTurn]);
export type Turn = typeof Turn.Type;

export const Transcript = Schema.Struct({
  turns: Schema.Array(Turn),
  /** A run is in progress: the agent is generating or running tools. */
  busy: Schema.Boolean,
  retry: Schema.optional(Schema.Struct({ at: Schema.Number, error: Schema.String })),
});
export type Transcript = typeof Transcript.Type;

export const PromptSection = Schema.Struct({ name: Schema.String, text: Schema.String });
export const PromptTool = Schema.Struct({ name: Schema.String, description: Schema.String });

/** The system prompt in effect for a conversation's next request, as the model receives it. */
export const SystemPrompt = Schema.Struct({
  /** Named sections in prompt order; the base content, if any, comes first as `content`. */
  sections: Schema.Array(PromptSection),
  tools: Schema.Array(PromptTool),
  /** The complete prompt text: the sections joined as pi-ai's `getSystemMessageText` does. */
  text: Schema.String,
});
export type SystemPrompt = typeof SystemPrompt.Type;

/** What the agent stores about itself in its `pi.agent` document. */
export const AgentDoc = Schema.Struct({
  model: Schema.optional(ModelRef),
  thinkingLevel: Schema.optional(ThinkingLevel),
  instructions: Schema.optional(Schema.String),
});
export type AgentDoc = typeof AgentDoc.Type;

/** One agent's conversation, folded from the server's view into what the page shows. */
export const AgentView = Schema.Struct({
  transcript: Transcript,
  systemPrompt: Schema.NullOr(SystemPrompt),
  doc: AgentDoc,
});
export type AgentView = typeof AgentView.Type;

/** An agent's conversation as the page follows it: `connected` is false while the stream reconnects. */
export const LiveAgentView = Schema.Struct({
  connected: Schema.Boolean,
  view: Schema.NullOr(AgentView),
});
export type LiveAgentView = typeof LiveAgentView.Type;

export const emptyTranscript: Transcript = { turns: [], busy: false };

const textOf = (content: UserMessage["content"] | ToolResultMessage["content"]) =>
  typeof content === "string"
    ? content
    : content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");

/** Mirrors `AGENT_MESSAGE` in apps/server/src/team.ts: a message from a teammate. */
const AGENT_MESSAGE = "pibot.agent-message";

/** Mirrors `INBOUND_MESSAGE` in apps/server/src/connectors.ts: a message posted to an inbound connector. */
const INBOUND_MESSAGE = "pibot.inbound-message";

/** Mirrors `ROUTINE_MESSAGE` in apps/server/src/team.ts: a routine's prompt, sent on its schedule. */
const ROUTINE_MESSAGE = "pibot.routine-message";

/** Mirrors `TASK_MESSAGE` in apps/server/src/team.ts: a task assigned to the agent, or news about one. */
const TASK_MESSAGE = "pibot.task-message";

const first = (entry: { model?: readonly Message[] }) => entry.model?.[0];

type MutableAssistantTurn = {
  role: "assistant";
  id: string;
  parts: Array<{ type: "steps"; steps: Array<Step> } | { type: "text"; text: string }>;
  streaming: boolean;
  error?: string;
};

/** Folds the server's conversation view into chat turns. */
export function toTranscript(view: ConversationView): Transcript {
  const live = (view.docs["pi.live"] ?? {}) as LiveState;
  const busy = live.run !== undefined;

  const results = new Map<string, ToolResultMessage>();
  for (const entry of view.entries) {
    const message = first(entry);
    if (entry.kind === "pi.tool-result" && message?.role === "toolResult") {
      results.set(message.toolCallId, message as ToolResultMessage);
    }
  }
  const slots = new Map<string, ToolSlot>((live.tools ?? []).map((slot) => [slot.callId, slot]));

  const turns: Array<UserTurn | MutableAssistantTurn> = [];
  const assistantTurn = (id: string) => {
    const last = turns.at(-1);
    if (last?.role === "assistant") return last;
    const turn: MutableAssistantTurn = { role: "assistant", id, parts: [], streaming: false };
    turns.push(turn);
    return turn;
  };

  const addMessage = (id: string, message: AssistantMessage, partial: boolean) => {
    const turn = assistantTurn(id);
    if (partial) turn.streaming = true;
    message.content.forEach((block, index) => {
      if (block.type === "text") {
        if (block.text.length > 0) turn.parts.push({ type: "text", text: block.text });
        return;
      }
      let group = turn.parts.at(-1);
      if (group?.type !== "steps") {
        group = { type: "steps", steps: [] };
        turn.parts.push(group);
      }
      if (block.type === "thinking") {
        if (block.redacted || block.thinking.length === 0) return;
        group.steps.push({
          kind: "thinking",
          id: `${id}:${index}`,
          text: block.thinking,
          running: partial && index === message.content.length - 1,
        });
        return;
      }
      const result = results.get(block.id);
      const slot = slots.get(block.id);
      const output = result ? textOf(result.content) : slot?.output;
      group.steps.push({
        kind: "tool",
        id: block.id,
        name: block.name,
        args: block.arguments,
        status: result
          ? result.isError
            ? "error"
            : "done"
          : busy
            ? slot?.status === "running" || partial
              ? "running"
              : "pending"
            : "error",
        ...(output === undefined ? {} : { output }),
      });
    });
    if (message.stopReason === "error" && message.errorMessage) turn.error = message.errorMessage;
  };

  for (const entry of view.entries) {
    const message = first(entry);
    if (entry.kind === "pi.user" && message?.role === "user") {
      turns.push({ role: "user", id: String(entry.id), text: textOf(message.content) });
    } else if (entry.kind === AGENT_MESSAGE) {
      const { from, fromName, text } = entry.data as {
        from: number;
        fromName: string;
        text: string;
      };
      turns.push({ role: "user", id: String(entry.id), text, from: { id: from, name: fromName } });
    } else if (entry.kind === INBOUND_MESSAGE) {
      const { connectorName, text } = entry.data as { connectorName: string; text: string };
      turns.push({ role: "user", id: String(entry.id), text, from: { name: connectorName } });
    } else if (entry.kind === ROUTINE_MESSAGE) {
      const { routineName, text } = entry.data as { routineName: string; text: string };
      turns.push({
        role: "user",
        id: String(entry.id),
        text,
        from: { name: `routine ${routineName}` },
      });
    } else if (entry.kind === TASK_MESSAGE) {
      const { taskId, from, fromName, text } = entry.data as {
        taskId: string;
        from: number | "person";
        fromName: string;
        text: string;
      };
      turns.push({
        role: "user",
        id: String(entry.id),
        text,
        from: {
          ...(typeof from === "number" ? { id: from } : {}),
          name: `task ${taskId} · ${from === "person" ? "you" : fromName}`,
        },
      });
    } else if (entry.kind === "pi.assistant" && message?.role === "assistant") {
      addMessage(String(entry.id), message, false);
    }
  }

  const partial = live.generation?.message as AssistantMessage | undefined;
  if (partial !== undefined) addMessage("live", partial, true);
  // Busy with nothing streamed yet: show an empty reply that is working.
  if (busy && turns.at(-1)?.role !== "assistant") assistantTurn("live").streaming = true;
  const last = turns.at(-1);
  if (busy && last?.role === "assistant") last.streaming = true;

  return { turns, busy, ...(live.generation?.retry ? { retry: live.generation.retry } : {}) };
}

const systemTextOf = (content: SystemMessage["content"]) =>
  typeof content === "string" ? content : content.map((block) => block.text).join("\n");

/**
 * Replays the view's `pi.system` entries, mirroring pi-ai's `getCurrentSystemMessage`: content accumulates, sections
 * are patched by name (`null` removes one, re-adding appends), and tools are added and removed by name.
 */
export function toSystemPrompt(view: ConversationView): SystemPrompt | null {
  const content: string[] = [];
  const sections = new Map<string, string>();
  const tools = new Map<string, { name: string; description: string }>();
  let found = false;

  for (const entry of view.entries) {
    for (const message of entry.model ?? []) {
      if (message.role !== "system") continue;
      found = true;
      const text = systemTextOf(message.content);
      if (text.length > 0) content.push(text);
      for (const [name, value] of Object.entries(message.sections ?? {})) {
        if (value === null) sections.delete(name);
        else sections.set(name, value);
      }
      for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
      for (const tool of message.toolsAdded ?? []) {
        tools.set(tool.name, { name: tool.name, description: tool.description });
      }
    }
  }
  if (!found) return null;

  const parts = [
    ...(content.length > 0 ? [{ name: "content", text: content.join("\n\n") }] : []),
    ...[...sections].map(([name, text]) => ({ name, text })),
  ].filter((part) => part.text.length > 0);
  return {
    sections: parts,
    tools: [...tools.values()],
    text: parts.map((part) => part.text).join("\n\n"),
  };
}

const agentDocOf = (view: ConversationView): AgentDoc => {
  const doc = (view.docs["pi.agent"] ?? {}) as Partial<AgentDoc>;
  return {
    ...(doc.model ? { model: { provider: doc.model.provider, modelId: doc.model.modelId } } : {}),
    ...(doc.thinkingLevel ? { thinkingLevel: doc.thinkingLevel } : {}),
    ...(typeof doc.instructions === "string" ? { instructions: doc.instructions } : {}),
  };
};

export const toAgentView = (view: ConversationView): AgentView => ({
  transcript: toTranscript(view),
  systemPrompt: toSystemPrompt(view),
  doc: agentDocOf(view),
});

export const hasRunningStep = (turn: AssistantTurn) =>
  turn.parts.some(
    (part) =>
      part.type === "steps" &&
      part.steps.some((step) =>
        step.kind === "thinking" ? step.running : step.status === "running",
      ),
  );
