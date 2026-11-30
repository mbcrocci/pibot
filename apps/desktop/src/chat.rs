//! One agent's conversation: the transcript, the composer, and the agent's actions.

use rune::{El, Key, ScrollSpec, TextEdit, Tx, col, row, text};
use rune_kit::{Button, ButtonVariant, ControlSize, Kit, Markdown, TextArea};

use crate::session::{Panel, Session, active, open_panel, request};
use crate::transcript::{AgentView, Part, Step, StepStatus, Turn};
use crate::ui::{self, edit_at};
use crate::{State, agent_form, routines, skills};

#[derive(Default)]
pub struct Chat {
    pub agent: Option<u64>,
    /// `None` until the selected agent's first view arrives.
    pub view: Option<AgentView>,
    pub draft: TextEdit,
    pub error: Option<String>,
}

fn send(s: &mut State, _: &mut Tx) {
    let Some(session) = active(s) else { return };
    let Some(agent) = session.chat.agent else {
        return;
    };
    let content = session.chat.draft.text.trim().to_owned();
    if content.is_empty() {
        return;
    }
    session.chat.draft.clear();
    session.chat.error = None;
    let body = serde_json::json!({ "content": content });
    crate::session::request_or(
        s,
        move |api, ws| {
            api.call::<serde_json::Value>(
                "POST",
                &format!("/w/{ws}/agents/{agent}/messages"),
                Some(body),
            )
        },
        |_, _, _| {},
        move |s, error| {
            if let Some(session) = active(s) {
                // Give the message back so it isn't lost.
                if session.chat.draft.text.is_empty() {
                    session.chat.draft.replace_text(&content);
                }
                session.chat.error = Some(error);
            }
        },
    );
}

fn stop(s: &mut State, _: &mut Tx) {
    let Some(agent) = active(s).and_then(|session| session.chat.agent) else {
        return;
    };
    request(
        s,
        move |api, ws| {
            api.call::<serde_json::Value>("POST", &format!("/w/{ws}/agents/{agent}/abort"), None)
        },
        |_, _, _| {},
    );
}

fn header_button(k: &Kit, label: &str, f: impl Fn(&mut State, &mut Tx) + 'static) -> El {
    Button::new(label.to_owned())
        .variant(ButtonVariant::Ghost)
        .control_size(ControlSize::Small)
        .on_press_tx(f)
        .build(k)
}

pub fn view(k: &Kit, session: &Session) -> El {
    let chat = &session.chat;
    let agent = chat.agent.and_then(|id| session.agent(id));
    let busy = chat.view.as_ref().is_some_and(|v| v.transcript.busy);

    let mut header = row()
        .key("header")
        .w_full()
        .h(52.0)
        .px(20.0)
        .gap(4.0)
        .center_y();
    if let Some(agent) = agent {
        let id = agent.id;
        header = header
            .child(
                col()
                    .grow(1.0)
                    .shrink()
                    .child(
                        text(agent.name.clone())
                            .font(k.ty.ui_medium)
                            .color(k.c.text_base)
                            .truncate(),
                    )
                    .child(
                        text(agent.description.clone())
                            .font(k.ty.small)
                            .color(k.c.text_muted)
                            .truncate(),
                    ),
            )
            .child(header_button(k, "Skills", move |s, _| {
                open_panel(s, Panel::Skills(Box::new(skills::SkillsPanel::agent(id))));
                skills::refresh(s);
            }))
            .child(header_button(k, "Routines", move |s, _| {
                open_panel(
                    s,
                    Panel::Routines(Box::new(routines::RoutinesPanel::new(id))),
                );
                routines::refresh(s);
            }))
            .child(header_button(k, "Prompt", |s, _| {
                open_panel(s, Panel::Prompt)
            }))
            .child(header_button(k, "Edit", move |s, _| {
                agent_form::open_edit(s, id)
            }));
        if busy {
            header = header.child(
                Button::new("Stop")
                    .variant(ButtonVariant::Outline)
                    .control_size(ControlSize::Small)
                    .on_press_tx(stop)
                    .build(k)
                    .key("stop"),
            );
        }
    }

    let messages = match &chat.view {
        None if chat.agent.is_some() => {
            col().w_full().padding(20.0).child(ui::muted(k, "Loading…"))
        }
        None => col(),
        Some(v) if v.transcript.turns.is_empty() => col()
            .w_full()
            .padding(20.0)
            .child(ui::muted(k, "Say hello to start the conversation.")),
        Some(v) => {
            let mut list = col().w_full().gap(16.0).padding(20.0);
            for turn in &v.transcript.turns {
                list = list.child(turn_view(k, turn));
            }
            list
        }
    };

    let can_send = chat.agent.is_some() && !chat.draft.text.trim().is_empty();
    let composer = TextArea::new(&chat.draft)
        .label("Message")
        .placeholder(agent.map_or("Message".into(), |a| format!("Message {}", a.name)))
        .width(None)
        .auto_grow(1, 8)
        .on_edit(|s: &mut State| edit_at(s, |session| Some(&mut session.chat.draft)))
        .on_key(|s: &mut State, key, tx| {
            // Enter sends; Shift+Enter is a new line.
            if key.key == Key::Enter && !key.mods.shift {
                send(s, tx);
                return true;
            }
            false
        })
        .on_submit(send)
        .build(k)
        .key("composer");
    let send_button = Button::new("Send").variant(ButtonVariant::Contrast);
    let send_button = if can_send {
        send_button.on_press_tx(send)
    } else {
        send_button
    };

    let mut footer = col().w_full().px(20.0).pb(16.0).gap(6.0);
    if let Some(error) = &chat.error {
        footer = footer.child(
            text(error.clone())
                .key("send-error")
                .font(k.ty.small)
                .color(k.c.danger.fg),
        );
    }
    footer = footer.child(
        row()
            .w_full()
            .gap(8.0)
            .items_end()
            .child(col().grow(1.0).shrink().child(composer))
            .child(send_button.build(k).key("send")),
    );

    col()
        .key("conversation")
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .h_full()
        .child(header)
        .child(ui::divider(k))
        .child(
            col()
                .key(format!(
                    "transcript-{}-{}",
                    session.workspace,
                    chat.agent.unwrap_or(0)
                ))
                .w_full()
                .grow(1.0)
                .shrink()
                .min_h(0.0)
                .scroll(ScrollSpec::stick_bottom())
                .child(messages),
        )
        .child(footer)
}

fn turn_view(k: &Kit, turn: &Turn) -> El {
    match turn {
        Turn::User {
            id,
            text: body,
            from,
        } => {
            let mut bubble = col()
                .key(format!("turn-{id}"))
                .max_w(560.0)
                .padding(12.0)
                .gap(4.0)
                .radius(k.radius.md)
                .fill(k.c.layer_02);
            if let Some(from) = from {
                bubble = bubble.child(
                    text(from.clone())
                        .font(k.ty.small_medium)
                        .color(k.c.text_muted),
                );
            }
            bubble = bubble.child(
                text(body.clone())
                    .font(k.ty.body)
                    .color(k.c.text_base)
                    .selectable(true),
            );
            row()
                .key(format!("row-{id}"))
                .w_full()
                .justify_end()
                .child(bubble)
        }
        Turn::Assistant {
            id,
            parts,
            streaming,
            error,
        } => {
            let mut turn = col().key(format!("turn-{id}")).w_full().gap(8.0);
            let last = parts.len().saturating_sub(1);
            for (i, part) in parts.iter().enumerate() {
                turn = turn.child(match part {
                    Part::Text(body) => Markdown::new(body.clone())
                        .streaming(*streaming && i == last)
                        .selectable(true)
                        .build(k)
                        .key(format!("text-{i}")),
                    Part::Steps(steps) => steps_view(k, steps).key(format!("steps-{i}")),
                });
            }
            if *streaming && parts.is_empty() {
                turn = turn.child(text("Working…").font(k.ty.ui).color(k.c.text_faint));
            }
            if let Some(error) = error {
                turn = turn.child(ui::error(k, error.clone()));
            }
            turn
        }
    }
}

fn steps_view(k: &Kit, steps: &[Step]) -> El {
    let mut list = col().w_full().gap(2.0);
    for (i, step) in steps.iter().enumerate() {
        let (label, color) = match step {
            Step::Thinking { running: true } => ("Thinking…".to_owned(), k.c.text_muted),
            Step::Thinking { running: false } => ("Thought".to_owned(), k.c.text_faint),
            Step::Tool { name, status } => {
                let (mark, color) = match status {
                    StepStatus::Pending => ("·", k.c.text_faint),
                    StepStatus::Running => ("…", k.c.text_muted),
                    StepStatus::Done => ("✓", k.c.text_faint),
                    StepStatus::Error => ("✕", k.c.danger.fg),
                };
                (format!("{mark} {name}"), color)
            }
        };
        list = list.child(
            text(label)
                .key(format!("step-{i}"))
                .font(k.ty.mono)
                .color(color),
        );
    }
    list
}
