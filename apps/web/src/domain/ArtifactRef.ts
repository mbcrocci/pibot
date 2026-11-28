import { Schema } from "effect";
import type { TaskSummary } from "./Api.ts";
import type { Turn } from "./Transcript.ts";

/** One artifact of one task, as chat names it. */
export const ArtifactRef = Schema.Struct({ taskId: Schema.String, name: Schema.String });
export type ArtifactRef = typeof ArtifactRef.Type;

/** The artifact tools, whose `task` and `name` arguments say which artifacts a conversation touched. */
const ARTIFACT_TOOLS = new Set(["save_artifact", "read_artifact", "promote_artifact"]);

const taskId = (raw: string) => raw.trim().toLowerCase().replace(/^#/, "");
const artifactName = (raw: string) => raw.trim().toLowerCase().replace(/\s+/g, "-");

/** The artifacts of the team's tasks, those of the most recently updated task first. */
export const taskArtifacts = (tasks: ReadonlyArray<TaskSummary>): ReadonlyArray<ArtifactRef> =>
  tasks
    .slice()
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .flatMap((task) => task.artifacts.map((name) => ({ taskId: task.id, name })));

/**
 * The artifacts chat can link to, newest first: those the transcript's tool calls touched, which are known as soon
 * as they are saved, then `fromTasks`.
 */
export const knownArtifacts = (
  turns: ReadonlyArray<Turn>,
  fromTasks: ReadonlyArray<ArtifactRef>,
): ReadonlyArray<ArtifactRef> => {
  const found: ArtifactRef[] = [];
  for (const turn of turns) {
    if (turn.role !== "assistant") continue;
    for (const part of turn.parts) {
      if (part.type !== "steps") continue;
      for (const step of part.steps) {
        if (step.kind !== "tool" || !ARTIFACT_TOOLS.has(step.name) || step.status === "error") {
          continue;
        }
        const args = step.args as { task?: unknown; name?: unknown } | null;
        if (typeof args?.task === "string" && typeof args.name === "string") {
          found.push({ taskId: taskId(args.task), name: artifactName(args.name) });
        }
      }
    }
  }
  const seen = new Set<string>();
  return [...found.reverse(), ...fromTasks].filter((ref) => {
    const key = `${ref.taskId}/${ref.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const qualified = /^#?(t\d+)\s*[/:]\s*(\S+)$/i;
const mentionedTask = /(?<![\p{L}\p{N}])t\d+(?![\p{L}\p{N}])/giu;

/**
 * Finds the artifact that inline code names, as `t3/draft` or as a bare `draft`. A bare name that several tasks
 * share goes to the task the surrounding text mentions, then to the newest of `known`.
 */
export const resolveArtifact = (
  code: string,
  context: string,
  known: ReadonlyArray<ArtifactRef>,
): ArtifactRef | undefined => {
  const match = qualified.exec(code.trim());
  if (match !== null) {
    const ref = { taskId: taskId(match[1]!), name: artifactName(match[2]!) };
    return known.some((item) => item.taskId === ref.taskId && item.name === ref.name)
      ? ref
      : undefined;
  }
  const name = artifactName(code);
  const candidates = known.filter((item) => item.name === name);
  if (candidates.length <= 1) return candidates[0];
  const mentioned = new Set(Array.from(context.matchAll(mentionedTask), (m) => taskId(m[0])));
  return candidates.find((item) => mentioned.has(item.taskId)) ?? candidates[0];
};
