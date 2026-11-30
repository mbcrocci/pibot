# pibot

A team of agents that works for one person. Each person has one or more workspaces, each with its own team, memory,
and work.

## Language

### Workspaces

**Workspace**:
One of a person's teams, with its own Chief of Staff, memory, tasks, skills, connectors, and routines. Workspaces share
only the person's sign-in.
_Avoid_: project, account, organization

### The team

**Chief of Staff**:
The agent the person talks to first. It coordinates the other agents and shapes the team.
_Avoid_: main agent, orchestrator

**Specialist**:
Any agent on the team besides the Chief of Staff, created for one lasting purpose.
_Avoid_: sub-agent, worker

**Skill**:
Instructions for how to do something, which the person installs for every agent or for one.
_Avoid_: memory, playbook (when meaning an installed skill)

### Memory

**Memory**:
What the team has learned, kept across conversations and shared by every agent and the person.
_Avoid_: knowledge base, context

**Fact**:
A short, standalone statement in memory that every prompt carries, for the whole team or for one agent.
_Avoid_: note, learning

**Page**:
A free-form markdown document in memory, found by its path in folders, such as `business/profile`.
_Avoid_: document, doc, note

**Revision**:
The count of changes to a page. A change based on an outdated revision is refused.

**Trash**:
Where deleted pages wait until the person restores them or removes them for good.

**Outside source**:
Anything that is neither the person nor a teammate, such as an inbound message or a web page. What it says is unverified.

### Work

**Task**:
A larger piece of work in the team's queue, with an owner agent, a status, and an end. It is not part of memory, and it is not a way for agents to talk; they use messages for that.
_Avoid_: job, ticket

**Artifact**:
What a task produced. An artifact stays with the task, and can also be promoted into a page once the task is done.
_Avoid_: output, deliverable

**Promote**:
To turn an accepted artifact into a page, so that it becomes part of memory.
