/**
 * A workspace's URLs start with its ID, as in `/w-3f9a1c0d2e4b/tasks`, so each tab stays in the workspace it opened
 * and a link names the workspace it belongs to. The IDs come from apps/server/src/db.ts: `w-` and 12 hex digits.
 */
export const isWorkspaceId = (segment: string) => /^w-[0-9a-f]{12}$/.test(segment);

/** The workspace a URL path is in, or null for a path outside any workspace, such as `/`. */
export const workspaceIdOf = (pathname: string) => {
  const segment = pathname.split("/")[1] ?? "";
  return isWorkspaceId(segment) ? segment : null;
};

/** The same place in another workspace: `path` is the part after the workspace, such as `/tasks?task=t1`. */
export const workspacePath = (workspaceId: string, path = "/") =>
  `/${workspaceId}${path.startsWith("/") ? path : `/${path}`}`;
