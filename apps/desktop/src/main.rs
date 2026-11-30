//! pibot's desktop client, drawn with Rune (github.com/anomalyco/rune): sign in with ChatGPT
//! through the server, then work with a workspace's team: chat with agents, set them up, and look
//! after tasks, memory, skills, routines and connectors.
//!
//! `cargo run` opens the window against `http://localhost:8787` (set `PIBOT_SERVER` for another
//! server). Network work runs on background threads and lands in state through `AppHandle`.

#![forbid(unsafe_code)]

mod agent_form;
mod api;
mod auth;
mod chat;
mod connectors;
mod icons;
mod memory;
mod prompt;
mod routines;
mod scenes;
mod session;
mod shell;
mod skills;
mod tasks;
mod transcript;
mod types;
mod ui;
mod workspace_form;

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use rune::{App, AppHandle, AppSpec, Cx, El, TextEdit};
use rune_kit::Kit;

pub use session::Session;

const DEFAULT_SERVER: &str = "http://localhost:8787";

/// Each background loop checks its generation and stops once a newer one replaces it.
#[derive(Clone, Default)]
pub struct Generation(Arc<AtomicU64>);

impl Generation {
    pub fn next(&self) -> u64 {
        self.0.fetch_add(1, Ordering::SeqCst) + 1
    }
    pub fn is(&self, generation: u64) -> bool {
        self.0.load(Ordering::SeqCst) == generation
    }
}

pub enum Screen {
    Starting,
    /// The server can't be reached yet; `auth::start` keeps retrying.
    Unreachable(String),
    SignedOut {
        error: Option<String>,
    },
    SigningIn(Box<auth::SigningIn>),
    Ready(Box<Session>),
}

pub struct State {
    pub handle: AppHandle<State>,
    pub server: String,
    pub screen: Screen,
    pub login: Generation,
    pub agents_stream: Generation,
    pub view_stream: Generation,
    /// The page refresh loop (tasks, memory) while one of those pages shows.
    pub poll: Generation,
    /// A field's edits land here when the form that showed it has gone (see `ui::edit_at`).
    pub scratch: TextEdit,
}

pub fn spawn(f: impl FnOnce() + Send + 'static) {
    std::thread::spawn(f);
}

fn view(s: &State, cx: &mut Cx<State>) -> El {
    let k = Kit::neutral(cx.system_dark());
    let mut layer = Vec::new();
    let body = match &s.screen {
        Screen::Ready(session) => shell::view(&k, session, &mut layer),
        _ => auth::view(&k, s),
    };
    rune_kit::root(body, layer)
}

fn main() {
    let server = std::env::var("PIBOT_SERVER").unwrap_or_else(|_| DEFAULT_SERVER.into());
    let app = App::new(AppSpec {
        scenes: scenes::SCENES,
        ..AppSpec::new("pibot", (1180.0, 760.0), || unreachable!(), view)
    });
    let handle = app.handle();
    let ready = handle.clone();
    app.init(move || State {
        handle,
        server,
        screen: Screen::Starting,
        login: Generation::default(),
        agents_stream: Generation::default(),
        view_stream: Generation::default(),
        poll: Generation::default(),
        scratch: TextEdit::new(""),
    })
    .on_ready(move |_| ready.update(|s, _| auth::start(s)))
    .run();
}
