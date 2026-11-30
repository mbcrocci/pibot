//! A signed-in person in one workspace: what the app knows, the streams that keep it current,
//! and `request`, which runs an API call off the UI thread and lands its answer.

use std::collections::HashMap;
use std::time::Duration;

use rune::{TextEdit, Tx};

use crate::api::{Agent, Api, ApiError, Me, Workspace};
use crate::types::ModelCatalog;
use crate::{Screen, State, auth, chat, memory, spawn, tasks};

const RECONNECT: Duration = Duration::from_secs(2);
/// How often the tasks and memory pages refetch while they show, so agents' work appears.
const REFRESH: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Page {
    Chat,
    Tasks,
    Memory,
}

/// The dialog over the window, if any.
pub enum Panel {
    Agent(Box<crate::agent_form::AgentForm>),
    Skills(Box<crate::skills::SkillsPanel>),
    Routines(Box<crate::routines::RoutinesPanel>),
    Prompt,
    Connectors(Box<crate::connectors::ConnectorsPanel>),
    Workspace(Box<crate::workspace_form::WorkspaceForm>),
}

pub struct Session {
    pub api: Api,
    pub person: String,
    pub email: Option<String>,
    pub workspaces: Vec<Workspace>,
    pub workspace: String,
    pub agents: Vec<Agent>,
    pub seen: HashMap<u64, u64>,
    pub page: Page,
    pub chat: chat::Chat,
    pub tasks: tasks::Tasks,
    pub memory: memory::Memory,
    pub panel: Option<Panel>,
    /// The key of the open select menu, if any; one is open at a time.
    pub select: Option<String>,
    pub models: Option<ModelCatalog>,
    /// The last error a request met, shown at the top of the window until dismissed.
    pub notice: Option<String>,
}

impl Session {
    fn mark_seen(&mut self) {
        for agent in &self.agents {
            let seen = self.seen.entry(agent.id).or_insert(agent.last_entry_id);
            if self.page == Page::Chat && self.chat.agent == Some(agent.id) {
                *seen = (*seen).max(agent.last_entry_id);
            }
        }
    }

    pub fn agent(&self, id: u64) -> Option<&Agent> {
        self.agents.iter().find(|a| a.id == id)
    }

    pub fn agent_name(&self, id: u64) -> String {
        self.agent(id)
            .map_or_else(|| "a removed agent".into(), |a| a.name.clone())
    }

    pub fn actor_name(&self, actor: crate::types::Actor) -> String {
        match actor {
            crate::types::Actor::Agent(id) => self.agent_name(id),
            crate::types::Actor::Person(_) => "you".into(),
        }
    }

    pub fn workspace_name(&self) -> &str {
        self.workspaces
            .iter()
            .find(|w| w.id == self.workspace)
            .map_or("", |w| w.name.as_str())
    }
}

pub fn active(s: &mut State) -> Option<&mut Session> {
    match &mut s.screen {
        Screen::Ready(session) => Some(session),
        _ => None,
    }
}

pub fn active_ref(s: &State) -> Option<&Session> {
    match &s.screen {
        Screen::Ready(session) => Some(session),
        _ => None,
    }
}

pub fn enter(s: &mut State, api: Api, me: Me, tx: &mut Tx) {
    let person = me
        .name
        .or_else(|| me.email.clone())
        .unwrap_or_else(|| "Signed in".into());
    let workspace = me
        .workspaces
        .first()
        .map(|w| w.id.clone())
        .unwrap_or_default();
    s.screen = Screen::Ready(Box::new(Session {
        api,
        person,
        email: me.email,
        workspaces: me.workspaces,
        workspace: String::new(),
        agents: Vec::new(),
        seen: HashMap::new(),
        page: Page::Chat,
        chat: chat::Chat::default(),
        tasks: tasks::Tasks::default(),
        memory: memory::Memory::default(),
        panel: None,
        select: None,
        models: None,
        notice: None,
    }));
    tx.instant();
    select_workspace(s, workspace);
}

// ── Requests ──────────────────────────────────────────────────────────────────────────────

/// Runs `work` with the API and the workspace ID on a background thread. Its answer reaches
/// `done` on the UI thread, if the person is still in that workspace; an error reaches `failed`.
/// A lost session signs out.
pub fn request_or<T: Send + 'static>(
    s: &mut State,
    work: impl FnOnce(&mut Api, &str) -> crate::api::Result<T> + Send + 'static,
    done: impl FnOnce(&mut State, T, &mut Tx) + Send + 'static,
    failed: impl FnOnce(&mut State, String) + Send + 'static,
) {
    let handle = s.handle.clone();
    let Some(session) = active(s) else { return };
    let (mut api, workspace) = (session.api.clone(), session.workspace.clone());
    spawn(move || {
        let result = work(&mut api, &workspace);
        handle.update(move |s, tx| {
            let current = active_ref(s).is_some_and(|session| session.workspace == workspace);
            match result {
                Err(ApiError::SignedOut) => auth::signed_out(s),
                _ if !current => {}
                Ok(value) => done(s, value, tx),
                Err(error) => failed(s, error.to_string()),
            }
        });
    });
}

/// `request_or`, with errors shown as the window's notice.
pub fn request<T: Send + 'static>(
    s: &mut State,
    work: impl FnOnce(&mut Api, &str) -> crate::api::Result<T> + Send + 'static,
    done: impl FnOnce(&mut State, T, &mut Tx) + Send + 'static,
) {
    request_or(s, work, done, notify);
}

pub fn notify(s: &mut State, message: String) {
    if let Some(session) = active(s) {
        session.notice = Some(message);
    }
}

/// The model catalog, fetched once per workspace.
pub fn load_models(s: &mut State) {
    if active_ref(s).is_some_and(|session| session.models.is_some()) {
        return;
    }
    request(
        s,
        |api, ws| api.call::<ModelCatalog>("GET", &format!("/w/{ws}/models"), None),
        |s, catalog, _| {
            if let Some(session) = active(s) {
                session.models = Some(catalog);
            }
        },
    );
}

// ── Navigation ────────────────────────────────────────────────────────────────────────────

pub fn open_page(s: &mut State, page: Page) {
    let Some(session) = active(s) else { return };
    session.page = page;
    session.mark_seen();
    session.select = None;
    let generation = s.poll.next();
    match page {
        Page::Chat => return,
        Page::Tasks => tasks::refresh(s),
        Page::Memory => memory::refresh(s),
    }
    // Refetch while the page shows, so the team's progress appears.
    let (handle, poll) = (s.handle.clone(), s.poll.clone());
    spawn(move || {
        loop {
            std::thread::sleep(REFRESH);
            if !poll.is(generation) {
                return;
            }
            let poll = poll.clone();
            handle.update(move |s, _| {
                if !poll.is(generation) {
                    return;
                }
                match active_ref(s).map(|session| session.page) {
                    Some(Page::Tasks) => tasks::refresh(s),
                    Some(Page::Memory) => memory::refresh(s),
                    _ => {}
                }
            });
        }
    });
}

pub fn open_panel(s: &mut State, panel: Panel) {
    if let Some(session) = active(s) {
        session.select = None;
        session.panel = Some(panel);
    }
}

pub fn close_panel(s: &mut State) {
    if let Some(session) = active(s) {
        session.select = None;
        session.panel = None;
    }
}

// ── Streams ───────────────────────────────────────────────────────────────────────────────

/// Switches to a workspace and follows its agent list, reconnecting until another workspace
/// replaces it.
pub fn select_workspace(s: &mut State, workspace: String) {
    let generation = s.agents_stream.next();
    s.view_stream.next();
    let Some(session) = active(s) else { return };
    session.workspace = workspace.clone();
    session.agents.clear();
    session.seen.clear();
    session.chat = chat::Chat::default();
    session.tasks = tasks::Tasks::default();
    session.memory = memory::Memory::default();
    session.panel = None;
    session.select = None;
    session.models = None;
    session.notice = None;
    let page = session.page;
    let api = session.api.clone();
    open_page(s, page);
    let (handle, stream) = (s.handle.clone(), s.agents_stream.clone());
    spawn(move || {
        while stream.is(generation) {
            let result = api.watch_agents(&workspace, |agents| {
                if !stream.is(generation) {
                    return false;
                }
                let stream = stream.clone();
                handle.update(move |s, _| {
                    if stream.is(generation) {
                        agents_arrived(s, agents);
                    }
                });
                true
            });
            if let Err(ApiError::SignedOut) = result {
                return handle.update(|s, _| auth::signed_out(s));
            }
            std::thread::sleep(RECONNECT);
        }
    });
}

fn agents_arrived(s: &mut State, agents: Vec<Agent>) {
    let Some(session) = active(s) else { return };
    let selected = session.chat.agent;
    let chief = agents
        .iter()
        .find(|a| a.is_chief())
        .or(agents.first())
        .map(|a| a.id);
    let still_there = selected.is_some_and(|id| agents.iter().any(|a| a.id == id));
    session.agents = agents;
    session.mark_seen();
    if !still_there && let Some(id) = chief {
        select_agent(s, id);
    }
}

/// Shows an agent's conversation and follows it.
pub fn select_agent(s: &mut State, agent: u64) {
    let generation = s.view_stream.next();
    let Some(session) = active(s) else { return };
    session.chat.agent = Some(agent);
    session.mark_seen();
    session.chat.view = None;
    session.chat.error = None;
    session.chat.draft = TextEdit::new("");
    session.chat.draft.focused = true;
    let (api, workspace) = (session.api.clone(), session.workspace.clone());
    let (handle, stream) = (s.handle.clone(), s.view_stream.clone());
    spawn(move || {
        while stream.is(generation) {
            let result = api.watch_view(&workspace, agent, |view| {
                if !stream.is(generation) {
                    return false;
                }
                let folded = crate::transcript::agent_view(&view);
                let stream = stream.clone();
                handle.update(move |s, _| {
                    if stream.is(generation)
                        && let Some(session) = active(s)
                    {
                        session.chat.view = Some(folded);
                    }
                });
                true
            });
            if let Err(ApiError::SignedOut) = result {
                return handle.update(|s, _| auth::signed_out(s));
            }
            std::thread::sleep(RECONNECT);
        }
    });
}

/// Shows an agent: its chat, and the page switches to it.
pub fn show_agent(s: &mut State, agent: u64) {
    let current = active_ref(s).is_some_and(|session| session.chat.agent == Some(agent));
    if !current {
        select_agent(s, agent);
    }
    open_page(s, Page::Chat);
}

/// Refetches the person's workspaces (after one is added, renamed or removed).
pub fn reload_workspaces(s: &mut State, then_select: Option<String>) {
    request(
        s,
        |api, _| api.me(),
        move |s, me, _| {
            let Some(session) = active(s) else { return };
            session.workspaces = me.workspaces;
            let target = then_select
                .filter(|id| session.workspaces.iter().any(|w| &w.id == id))
                .or_else(|| {
                    let current = &session.workspace;
                    (!session.workspaces.iter().any(|w| &w.id == current))
                        .then(|| session.workspaces.first().map(|w| w.id.clone()))
                        .flatten()
                });
            if let Some(id) = target
                && id != session.workspace
            {
                select_workspace(s, id);
            }
        },
    );
}
