---
status: accepted
---

# Tasks are their own system, linked to memory through artifacts

Memory ([ADR 0001](0001-team-memory.md)) is what the team knows: it lasts, agents consult it, and it changes slowly.
Tasks are what the team is doing: each one has an owner and a status, and it ends. Their lifecycles differ, so they are
separate systems. A task points to the pages it needs as context, and its results, called **artifacts**, live with the
task until they are **promoted** into a page. Drafts and half-finished work therefore never clutter memory or every
agent's prompt.

## Shape

- A **task** has a title, a self-contained brief, a creator (the person or an agent), an owner agent, a status
  (`open`, `in_progress`, `blocked`, `review`, `done`, `cancelled`), an optional parent task, the tasks it depends on,
  the pages it uses as context, a comment thread, and its artifacts. It is stored in a `pibot.tasks` index document
  plus one document per task, in the person's pi-durable database, like memory.
- **Assigning** a task delivers it to the owner as a durable input, like a routine's prompt. The owner works on it in
  its own conversation and reports through task tools (`update_task`, `comment_task`, `save_artifact`), not through
  its reply. A task's notices are queued in the same commit as the change; the dispatcher admits each notice and
  removes it from the queue atomically. It resumes after a restart.
- **Status notices** go to the agent creator when its task is blocked, ready for review, or done. A dependent task is
  assigned when all its dependencies are done. Owners hear about comments from others, but not their own replies.
  These are queued follow-ups, not calls that wait for another agent to finish.
- **Talking stays in messages.** Tasks are a work queue, not a channel. Agents ask, answer, and check in with
  `message_agent`, even about a task. A task's comments keep notes its record needs, such as decisions or context,
  and the person's remarks from the board. Agents do not reply to each other there, and they do not create tasks to
  ask or tell a teammate something.
- **Review:** requested work stops at `review` until the creator, the Chief of Staff, or the person accepts it.
  Once the task is done, an artifact can be promoted separately, with the task in the memory page's change history.
- **Limits:** subtasks nest at most three deep, each agent can own 25 unfinished tasks, and a task stops sending
  notices after 30. Older finished tasks are pruned, but dependencies of unfinished tasks are retained.
- **The person** uses the Tasks board to assign, comment, reassign, cancel, or review work. The board groups blocked
  work and tasks awaiting the person's review under **Needs you**; there are no separate push notifications.

## Considered options

- **Tasks as memory pages** (a `tasks/` folder). Rejected: status, ownership, and notifications would turn into prose
  conventions that agents must keep consistent by hand, and finished work would pile up in the prompt's page index.
- **More `message_agent` instead** (longer waits, more hops). Rejected: a conversation is the wrong place to keep the
  state of shared work. The answer ends up in one agent's transcript, and nobody can see who is doing what.
