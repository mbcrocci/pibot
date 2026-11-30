# TODO

Gaps found by comparing pibot with xAI's Grok Bot (November 2026), connectors aside.

## Reaching the person, and agents speaking first

Nothing reaches the person yet: a routine's answer stays in its agent's conversation. Grok's primary Bot checks in on
its own, sends a morning briefing, follows up on unfinished work, and nudges stalled handoffs.

- Turn **Needs you** on the Tasks board into an inbox for everything waiting on the person: tasks to review, blocked
  work, routine results, questions from agents.
- Notify the person outside the app (push, email).
- A built-in daily briefing routine for the Chief of Staff: what was finished, what is in progress, what needs a
  decision.
- Let agents follow up on stalled work and handoffs without being asked.

## Routines that start on events, not only on a clock

Routines only run on a cron schedule. Grok's also start on events: a Slack message, a GitHub event, an email to the
Bot's own address, or a webhook with a bearer secret.

- Let an inbound connector start a routine, not only message an agent.
- Consider an email address per workspace or agent whose mail starts a routine.

## Files in and out

- Attachments in chat (PDF, Office, CSV, images).
- Rendered pages for reports, dashboards, and trackers, beyond markdown artifacts and memory pages.
- Sharing a page with someone outside the workspace.
- A per-agent library of what it made: artifacts, files, links.

## Agents saving skills

Agents can only `read_skill`; the person uploads every skill. Let an agent save a process it just ran as a skill
("save what we just did as a skill called X"), for itself or the workspace, recorded with who and why.

## Secure secret input

A masked form an agent can ask the person to fill mid-conversation, for a password or an API key, whose value never
enters the conversation or reaches a model. Matters most once agents can sign in to sites.

## Duplicate an agent

Copy an agent's profile, instructions, model, skills, and routines, without its conversation or private memory. A first
step towards sharing an agent as a template.

## Group chats between agents

Agents only talk one to one through `message_agent`. Let several agents, and the person, share one conversation so a
piece of work can be discussed in one place.
