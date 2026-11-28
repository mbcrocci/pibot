# Team memory is facts and free-form pages in pi-durable, and any agent can change it

Agents need to learn things that outlast a conversation, from a single preference to a whole business profile, set of
customer avatars, or document templates. Memory has two layers: **facts**, short statements that every prompt carries
(team-wide, or private to one agent), and **pages**, free-form markdown documents in folders (`business/profile`,
`avatars/busy-parent`) that the prompt lists by path, title, and summary, and that agents read on demand. Pages have no
types or schemas, because nobody knows yet what structure people and their agents will need. They can link to each
other with `[[path]]`. Skills stay separate: a skill describes how to do something, and the person installs it.

Memory lives in each person's pi-durable database: a `pibot.memory` document with the facts and the page index, and a
`pibot.memory-page` document per page. It does not live in markdown files on disk the way skills do. That way a memory
change commits together with the tool call that makes it, so a rerun after a crash is a no-op, and two agents writing
at once cannot interleave half-written files.

Any agent can change any team memory, without asking the person. Collaboration is protected by safeguards instead of
approvals:

- Replacing a page whole needs the revision the agent read, so a teammate's change since then is never lost silently.
  `edit_page` makes exact-text edits and leaves the rest of the page alone.
- Every change records who made it, why, and what started the run (the person, a teammate, a routine, or an outside
  source). A change made on an outside source's word, such as an inbound message, is marked as unverified.
- A page keeps its last 10 versions, so a bad edit can be reverted. Deleted pages go to a trash, which only the person
  can empty or restore from.

## Considered options

- **Markdown files on disk, like skills.** People could edit them by hand, but writes would not be atomic with tool
  calls and there would be no revision checks. Import and export can come later.
- **The person approves agent changes.** Safer, but it makes the person a bottleneck for routine learning. We may add
  locked pages if shared pages turn out to need protection.
- **Typed pages (profile, avatar, template).** Rejected for now. A page's folder and title carry its kind, and a
  template can itself be a page that other pages follow.
