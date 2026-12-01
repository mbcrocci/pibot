# pibot desktop

A native desktop client for pibot, built with [Rune](https://github.com/anomalyco/rune), a GPU-rendered Rust UI
framework. It talks to the server's HTTP API like the web client does:

- **Sign in with ChatGPT**: starts the server's sign-in, opens the browser and waits for it to finish. If the browser
  can't reach the callback, paste the address it ends on. The session token is kept in the system keychain
  (`rune::credentials`), so the next launch skips sign-in.
- **Workspaces**: switch between them, add one, rename or remove it (`workspace_form.rs`).
- **The team**: the sidebar follows the agent list over `/agents/watch`, with a dot on agents that are working. Add a
  specialist or edit any agent: name, description, instructions, icon, model and thinking level, with a reason for
  the change; remove specialists (`agent_form.rs`).
- **Chat** (`chat.rs`): follows the selected agent's conversation over `/agents/:id/view`, folded into turns by
  [`transcript.rs`](src/transcript.rs) (a port of `apps/web/src/domain/Transcript.ts`; keep the two in step). Enter
  sends, Shift+Enter adds a line, and Stop aborts the run. The header opens the agent's skills, routines, system
  prompt (`prompt.rs`) and settings.
- **Tasks** (`tasks.rs`): the list grouped into Needs you, In progress and Finished, with a filter; a task's brief,
  owner (reassign), status actions (accept, send back, unblock, reopen, cancel, with an optional note), artifacts
  (show, keep in memory as a page), comments and history; and a form to hand out a new task.
- **Memory** (`memory.rs`): team and agent facts (add, edit, delete), pages (view, add, edit, move to trash, history
  with revert, backlinks) and the trash (restore, delete for good).
- **Skills** (`skills.rs`): the workspace's or one agent's; view, remove, and install from a folder or a `.zip`.
- **Routines** (`routines.rs`): an agent's scheduled prompts; add, edit, enable or disable, run now, remove.
- **Connectors** (`connectors.rs`): presets and custom MCP servers, HTTP APIs and inbound URLs; connect (opening the
  OAuth sign-in), disconnect, edit, remove, and set each agent's access.

The tasks and memory pages refetch every five seconds while they show, so the team's work appears. A failed request
shows its error at the top of the window.

## Run

Needs Rust (the toolchain in `rust-toolchain.toml` installs on first build). `cargo run` alone needs the server running; until it answers, the app shows "Waiting for the server" and keeps retrying. To try the bundled server as releases run it, build it with `vp run build:exe` in `apps/server` and set `PIBOT_SERVER_BIN=../server/build/pibot-server`.

```sh
vp run dev:desktop                       # from the repo root: the server and this app
PIBOT_SERVER=http://host:8787 cargo run  # another server
cargo test
```

The first build compiles Rune and takes a few minutes.

## Checking screens headless

[`scenes.rs`](src/scenes.rs) holds sample data for each screen, so it renders without a server:

```sh
cargo run -- --scene chat --snap target/chat.png   # also: signed-out, signing-in, tasks, memory,
                                                    # memory-facts, agent-dialog, routines, connectors
cargo run -- --scene chat --tree                   # the element tree as JSON
```

## Bumping Rune

Rune is pinned to a `dev` revision. Its `[patch.crates-io]` entries must use the same `rev`, and live in this crate's
`Cargo.toml` because the crate is its own Cargo workspace. When bumping, copy the patch list from Rune's root
`Cargo.toml` at the new revision.

## Downloads

Get the archive for your platform from [GitHub Releases](https://github.com/mbcrocci/pibot/releases).

| Platform                            | Archive                  | Launch              |
| ----------------------------------- | ------------------------ | ------------------- |
| macOS, Apple silicon                | `pibot-macos-arm64.zip`  | Open `pibot.app`    |
| Linux x86-64, built on Ubuntu 24.04 | `pibot-linux-x64.tar.gz` | Run `./pibot/pibot` |
| Windows x64                         | `pibot-windows-x64.zip`  | Open `pibot.exe`    |

Extract the archive before launching. The macOS app uses ad hoc signing and has no Apple notarization. Windows builds are unsigned.
On Linux, Rune needs a desktop session, a Vulkan driver, and `libxkbcommon`.

Each archive bundles the pibot server, `pibot-server` next to the app's executable (a Node single executable built
with `vp run build:exe` in `apps/server`). On launch the app starts it on `http://localhost:8787`, unless a server
already answers there, and stops it on quit ([`server.rs`](src/server.rs)). The server keeps its data, and its log
`server.log`, in:

| Platform | Data folder                                               |
| -------- | --------------------------------------------------------- |
| macOS    | `~/Library/Application Support/pibot`                     |
| Linux    | `$XDG_DATA_HOME/pibot`, by default `~/.local/share/pibot` |
| Windows  | `%APPDATA%\pibot`                                         |

`PIBOT_DATA_DIR` picks another folder. To use another server instead, set `PIBOT_SERVER` when launching the
executable; the app then starts nothing. On macOS, the executable is inside the app at
`pibot.app/Contents/MacOS/pibot`. In PowerShell, set the variable with
`$env:PIBOT_SERVER = 'https://your-server.example'` before running `.\pibot.exe` from the extracted folder.

## Cutting a desktop release

Push a tag such as `desktop-v0.1.0` on the commit to release. GitHub Actions builds the server executable and the app,
tests the app on each platform, then creates a draft GitHub release with the archives and a `SHA256SUMS` file. Review the draft there before publishing it.
Run the Desktop release workflow manually to build downloadable Actions artifacts without creating a release.
