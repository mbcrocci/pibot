import { expect, test } from "vite-plus/test";
import { isWorkspaceId, workspaceIdOf, workspacePath } from "./WorkspaceId.ts";

test("a workspace's ID leads its URLs", () => {
  expect(isWorkspaceId("w-3f9a1c0d2e4b")).toBe(true);
  expect(isWorkspaceId("tasks")).toBe(false);
  expect(isWorkspaceId("w-3F9A1C0D2E4B")).toBe(false);
  expect(workspaceIdOf("/w-3f9a1c0d2e4b/tasks")).toBe("w-3f9a1c0d2e4b");
  expect(workspaceIdOf("/w-3f9a1c0d2e4b")).toBe("w-3f9a1c0d2e4b");
  expect(workspaceIdOf("/tasks")).toBeNull();
  expect(workspaceIdOf("/")).toBeNull();
  expect(workspacePath("w-3f9a1c0d2e4b")).toBe("/w-3f9a1c0d2e4b/");
  expect(workspacePath("w-3f9a1c0d2e4b", "/memory?view=facts")).toBe(
    "/w-3f9a1c0d2e4b/memory?view=facts",
  );
});
