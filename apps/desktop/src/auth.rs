//! Startup, Sign in with ChatGPT, and signing out. The session token lives in the system keychain
//! (`rune::credentials`), keyed by the server, so the next launch skips sign-in.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use rune::credentials::Credentials;
use rune::{El, TextEdit, Tx, col, text};
use rune_kit::{Button, ButtonVariant, Kit, TextInput};

use crate::api::{Api, ApiError, LoginStatus};
use crate::{Screen, State, session, spawn};

const RETRY: Duration = Duration::from_secs(2);

pub struct SigningIn {
    pub url: Option<String>,
    /// The browser's redirect URL, pasted when it couldn't reach the server's callback.
    pub redirect: TextEdit,
    /// Handed to the polling thread, which submits it on its next tick.
    pub pending_redirect: Arc<Mutex<Option<String>>>,
    pub error: Option<String>,
}

fn keychain_service(server: &str) -> String {
    format!("pibot.desktop {server}")
}

/// Waits for the server, then reads the stored session and checks it with the server. While
/// the server can't be reached (not started yet, or restarting), it retries every few seconds.
pub fn start(s: &mut State) {
    s.screen = Screen::Starting;
    let (handle, server) = (s.handle.clone(), s.server.clone());
    let note = s.server_note.clone();
    spawn(move || {
        let service = keychain_service(&server);
        let token = Credentials::system()
            .read(&service)
            .ok()
            .flatten()
            .and_then(|c| String::from_utf8(c.secret().to_vec()).ok());
        let mut api = Api::new(server.clone(), token.clone());
        loop {
            let checked = match api.health() {
                Ok(()) if token.is_some() => api.me().map(Some),
                Ok(()) => Ok(None),
                Err(error) => Err(error),
            };
            match checked {
                Ok(Some(me)) => return handle.update(move |s, tx| session::enter(s, api, me, tx)),
                Ok(None) => {
                    return handle.update(|s, _| s.screen = Screen::SignedOut { error: None });
                }
                Err(ApiError::SignedOut) => {
                    let _ = Credentials::system().delete(&service);
                    return handle.update(|s, _| s.screen = Screen::SignedOut { error: None });
                }
                Err(error) => {
                    let mut message = format!("Waiting for the server at {server}…\n{error}");
                    if let Some(note) = &note {
                        message = format!("{message}\n{note}");
                    }
                    handle.update(move |s, _| s.screen = Screen::Unreachable(message));
                    std::thread::sleep(RETRY);
                }
            }
        }
    });
}

pub fn sign_in(s: &mut State) {
    let generation = s.login.next();
    let pending = Arc::new(Mutex::new(None));
    s.screen = Screen::SigningIn(Box::new(SigningIn {
        url: None,
        redirect: TextEdit::new(""),
        pending_redirect: pending.clone(),
        error: None,
    }));
    let (handle, server, login) = (s.handle.clone(), s.server.clone(), s.login.clone());
    spawn(move || {
        let mut api = Api::new(server.clone(), None);
        let url = match api.start_login() {
            Ok(url) => url,
            Err(error) => {
                let error = Some(error.to_string());
                return handle.update(move |s, _| s.screen = Screen::SignedOut { error });
            }
        };
        handle.update(move |s, tx| {
            if let Screen::SigningIn(signing) = &mut s.screen {
                let _ = tx.open_url(&url);
                signing.url = Some(url);
            }
        });
        loop {
            std::thread::sleep(Duration::from_secs(1));
            if !login.is(generation) {
                api.cancel_login();
                return;
            }
            let redirect = pending.lock().ok().and_then(|mut p| p.take());
            if let Some(redirect) = redirect
                && let Err(error) = api.submit_redirect(&redirect)
            {
                let message = error.to_string();
                handle.update(move |s, _| {
                    if let Screen::SigningIn(signing) = &mut s.screen {
                        signing.error = Some(message);
                    }
                });
            }
            let error = match api.login_status() {
                Ok(LoginStatus::Pending { .. }) => continue,
                Ok(LoginStatus::SignedIn) => {
                    let token = api.session.clone().unwrap_or_default();
                    let _ = Credentials::system().write(
                        &keychain_service(&server),
                        "session",
                        token.as_bytes(),
                    );
                    match api.me() {
                        Ok(me) => {
                            return handle.update(move |s, tx| {
                                if login.is(generation) {
                                    session::enter(s, api, me, tx);
                                }
                            });
                        }
                        Err(error) => error.to_string(),
                    }
                }
                Ok(LoginStatus::Error { error }) => error,
                Ok(LoginStatus::Idle) => "The sign-in expired. Try again.".into(),
                Err(error) => error.to_string(),
            };
            return handle.update(move |s, _| {
                if login.is(generation) {
                    s.screen = Screen::SignedOut { error: Some(error) };
                }
            });
        }
    });
}

fn cancel_sign_in(s: &mut State) {
    s.login.next();
    s.screen = Screen::SignedOut { error: None };
}

fn stop_streams(s: &mut State) {
    s.agents_stream.next();
    s.view_stream.next();
    s.poll.next();
}

pub fn sign_out(s: &mut State) {
    stop_streams(s);
    let previous = std::mem::replace(&mut s.screen, Screen::SignedOut { error: None });
    let server = s.server.clone();
    if let Screen::Ready(session) = previous {
        let mut api = session.api;
        spawn(move || {
            api.logout();
            let _ = Credentials::system().delete(&keychain_service(&server));
        });
    }
}

/// A request found the session gone: back to the sign-in screen.
pub fn signed_out(s: &mut State) {
    stop_streams(s);
    s.screen = Screen::SignedOut {
        error: Some("Your session ended. Sign in again.".into()),
    };
    let server = s.server.clone();
    spawn(move || {
        let _ = Credentials::system().delete(&keychain_service(&server));
    });
}

// ── View ──────────────────────────────────────────────────────────────────────────────────

pub fn view(k: &Kit, s: &State) -> El {
    match &s.screen {
        Screen::Starting => centered(
            k,
            col().child(text("Connecting…").font(k.ty.ui).color(k.c.text_muted)),
        ),
        Screen::Unreachable(error) => centered(
            k,
            col()
                .gap(12.0)
                .child(text("pibot").font(k.ty.body_medium).color(k.c.text_base))
                .child(
                    text(error.clone())
                        .font(k.ty.ui)
                        .color(k.c.text_muted)
                        .max_w(360.0),
                ),
        ),
        Screen::SignedOut { error } => signed_out_view(k, s, error.as_deref()),
        Screen::SigningIn(signing) => signing_in_view(k, signing),
        Screen::Ready(_) => col(),
    }
}

fn centered(k: &Kit, content: El) -> El {
    col()
        .w_full()
        .h_full()
        .center()
        .padding(24.0)
        .fill(k.c.bg_base)
        .child(content)
}

fn signed_out_view(k: &Kit, s: &State, error: Option<&str>) -> El {
    let mut card = col()
        .gap(12.0)
        .max_w(360.0)
        .child(text("pibot").font(k.ty.body_medium).color(k.c.text_base))
        .child(
            text("A team of agents that work together for you. Sign in with your ChatGPT account to continue.")
                .font(k.ty.ui)
                .color(k.c.text_muted),
        )
        .child(
            Button::new("Continue with ChatGPT")
                .variant(ButtonVariant::Contrast)
                .on_press(sign_in)
                .build(k)
                .key("sign-in"),
        )
        .child(text(format!("Server: {}", s.server)).font(k.ty.small).color(k.c.text_faint));
    if let Some(error) = error {
        card = card.child(
            text(error.to_owned())
                .key("error")
                .font(k.ty.ui)
                .color(k.c.danger.fg),
        );
    }
    centered(k, card)
}

fn signing_in_view(k: &Kit, signing: &SigningIn) -> El {
    let mut card = col().gap(12.0).max_w(420.0).child(
        text("Continue in your browser")
            .font(k.ty.body_medium)
            .color(k.c.text_base),
    );
    match &signing.url {
        None => {
            card = card.child(
                text("Starting sign-in…")
                    .font(k.ty.ui)
                    .color(k.c.text_muted),
            )
        }
        Some(url) => {
            let url = url.clone();
            card = card
                .child(
                    text("If the browser didn't open, open this link:")
                        .font(k.ty.ui)
                        .color(k.c.text_muted),
                )
                .child(
                    text(url.clone())
                        .key("login-url")
                        .font(k.ty.mono)
                        .color(k.c.text_accent)
                        .max_lines(3)
                        .selectable(true)
                        .on_press_tx(move |_: &mut State, tx| {
                            let _ = tx.open_url(&url);
                        }),
                )
                .child(
                    text("If the browser ends on a page that won't load, paste its address here:")
                        .font(k.ty.ui)
                        .color(k.c.text_muted),
                )
                .child(
                    TextInput::new(&signing.redirect)
                        .label("Redirect URL")
                        .placeholder("http://localhost:1455/auth/callback?code=…")
                        .width(None)
                        .on_edit(|s: &mut State| match &mut s.screen {
                            Screen::SigningIn(signing) => &mut signing.redirect,
                            _ => &mut s.scratch,
                        })
                        .on_submit(|s: &mut State, _: &mut Tx| {
                            if let Screen::SigningIn(signing) = &mut s.screen {
                                let url = signing.redirect.text.trim().to_owned();
                                if let Ok(mut pending) = signing.pending_redirect.lock() {
                                    *pending = Some(url);
                                }
                                signing.redirect.clear();
                            }
                        })
                        .build(k)
                        .key("redirect"),
                );
        }
    }
    if let Some(error) = &signing.error {
        card = card.child(text(error.clone()).font(k.ty.ui).color(k.c.danger.fg));
    }
    card = card.child(
        Button::new("Cancel")
            .variant(ButtonVariant::Ghost)
            .on_press(cancel_sign_in)
            .build(k)
            .key("cancel"),
    );
    centered(k, card)
}
