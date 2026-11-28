---
status: accepted
---

# A person has several workspaces, each a separate team

A person may run pibot for more than one thing, such as their own business and a client's. One team for all of it
mixes their memory, tasks, and connectors, and every agent's prompt carries facts that belong to the other. So a
person has **workspaces**: each is a separate team with its own Chief of Staff, memory, tasks, skills, connectors, and
routines. The only thing workspaces share is the person's ChatGPT sign-in, which every workspace's agents run on.

## Shape

- **Storage:** `app.sqlite` lists each person's workspaces (`workspaces`), and connectors belong to one workspace.
  Each workspace keeps its own pi-durable database and skills in `data/users/<userId>/workspaces/<workspaceId>/`.
  Every workspace opens at startup and keeps its routines and unfinished runs going, so a person has at most 20.
- **A first workspace** named "Main" comes with the person on their first sign-in. A database from before workspaces
  gives every person one on start, with their connectors, and that workspace takes over their old
  `data/users/<userId>/` files the first time it opens, so nothing they had is lost.
- **The API** works in one workspace under `/api/w/:workspaceId/`, which must be one of the signed-in person's; an
  agent ID from another workspace is simply not found, as one from another person's was before. `/api/workspaces`
  lists, creates, renames, and removes them. Removing one stops its agents and deletes everything it holds; a
  person's last workspace stays.
- **The web client** puts the workspace's ID first in its URLs, as in `/w-3f9a1c0d2e4b/tasks`, so each tab stays in
  the workspace it opened and a link names its workspace. Switching workspaces loads the page again, so no cached
  query or open stream from one workspace reaches another. `/` goes to the workspace this browser was last in.

## Considered options

- **Share skills or connectors across workspaces.** Rejected for now: connector grants name agents, which belong to
  one workspace, and a shared skill would change behaviour in a workspace the person is not looking at. Copying
  between workspaces can come later if people ask for it.
- **The current workspace in the session or a cookie.** Rejected: two tabs on different workspaces would send each
  other's messages to the wrong team, since agent IDs repeat across workspaces.
- **The workspace in every query's arguments, switching without a reload.** Rejected as more change than it buys:
  every query, command, and stream would carry the ID, and a missed one would show another workspace's data.
