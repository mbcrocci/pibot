import { expect, test } from "vite-plus/test";
import { knownArtifacts, resolveArtifact } from "./ArtifactRef.ts";
import type { Turn } from "./Transcript.ts";

const saved = (task: string, name: string, status: "done" | "error" = "done"): Turn => ({
  role: "assistant",
  id: `${task}/${name}`,
  streaming: false,
  parts: [
    {
      type: "steps",
      steps: [{ kind: "tool", id: "1", name: "save_artifact", args: { task, name }, status }],
    },
  ],
});

test("the transcript's tool calls come first, then the tasks'", () => {
  const known = knownArtifacts(
    [saved("T2", "Draft"), saved("t9", "broken", "error")],
    [
      { taskId: "t1", name: "draft" },
      { taskId: "t2", name: "draft" },
    ],
  );
  expect(known).toEqual([
    { taskId: "t2", name: "draft" },
    { taskId: "t1", name: "draft" },
  ]);
});

test("inline code resolves to an artifact by qualified or bare name", () => {
  const known = [
    { taskId: "t5", name: "plan" },
    { taskId: "t3", name: "plan" },
    { taskId: "t4", name: "ficha-rota" },
  ];
  expect(resolveArtifact("t3/plan", "", known)).toEqual({ taskId: "t3", name: "plan" });
  expect(resolveArtifact("t7/plan", "", known)).toBeUndefined();
  expect(resolveArtifact("ficha-rota", "", known)).toEqual({ taskId: "t4", name: "ficha-rota" });
  // Several tasks share it: the one the text mentions, else the newest.
  expect(resolveArtifact("plan", "Saved on task `t3`.", known)).toEqual({
    taskId: "t3",
    name: "plan",
  });
  expect(resolveArtifact("plan", "Saved.", known)).toEqual({ taskId: "t5", name: "plan" });
  expect(resolveArtifact("npm install", "", known)).toBeUndefined();
});
