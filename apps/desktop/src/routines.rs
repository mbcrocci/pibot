//! One agent's routines: prompts it receives on a cron schedule. Mirrors `RoutinesPanel.ts`.

use rune::{El, TextEdit, Tx, col, row, text};
use rune_kit::{ButtonVariant, Kit, Switch};
use serde_json::{Value, json};

use crate::State;
use crate::session::{Panel, Session, active, active_ref, request, request_or};
use crate::types::{Routine, short_time};
use crate::ui::{self, area, field, field_help, input};

pub struct RoutinesPanel {
    pub agent: u64,
    pub list: Option<Vec<Routine>>,
    pub form: Option<RoutineForm>,
    pub confirm: Option<String>,
}

pub struct RoutineForm {
    /// The routine being changed; `None` adds one.
    pub editing: Option<String>,
    pub name: TextEdit,
    pub prompt: TextEdit,
    pub schedule: TextEdit,
    pub time_zone: TextEdit,
    pub saving: bool,
    pub error: Option<String>,
}

impl RoutinesPanel {
    pub fn new(agent: u64) -> RoutinesPanel {
        RoutinesPanel {
            agent,
            list: None,
            form: None,
            confirm: None,
        }
    }
}

fn panel_mut(session: &mut Session) -> Option<&mut RoutinesPanel> {
    match &mut session.panel {
        Some(Panel::Routines(panel)) => Some(panel),
        _ => None,
    }
}

fn panel_of(s: &mut State) -> Option<&mut RoutinesPanel> {
    active(s).and_then(panel_mut)
}

fn form_of(s: &mut Session) -> Option<&mut RoutineForm> {
    panel_mut(s).and_then(|p| p.form.as_mut())
}

pub fn refresh(s: &mut State) {
    let agent = match active_ref(s).and_then(|session| session.panel.as_ref()) {
        Some(Panel::Routines(panel)) => panel.agent,
        _ => return,
    };
    request(
        s,
        |api, ws| api.call::<Vec<Routine>>("GET", &format!("/w/{ws}/routines"), None),
        move |s, all, _| {
            if let Some(panel) = panel_of(s).filter(|p| p.agent == agent) {
                panel.list = Some(all.into_iter().filter(|r| r.agent_id == agent).collect());
            }
        },
    );
}

fn local_time_zone() -> String {
    iana_time_zone::get_timezone().unwrap_or_else(|_| "UTC".into())
}

fn start_form(s: &mut State, routine: Option<&Routine>) {
    let Some(panel) = panel_of(s) else { return };
    let mut name = TextEdit::new(routine.map_or("", |r| r.name.as_str()));
    name.focused = true;
    panel.confirm = None;
    panel.form = Some(RoutineForm {
        editing: routine.map(|r| r.id.clone()),
        name,
        prompt: TextEdit::new(routine.map_or("", |r| r.prompt.as_str())),
        schedule: TextEdit::new(routine.map_or("0 9 * * 1-5", |r| r.schedule.as_str())),
        time_zone: TextEdit::new(routine.map_or_else(local_time_zone, |r| r.time_zone.clone())),
        saving: false,
        error: None,
    });
}

fn save(s: &mut State, _: &mut Tx) {
    let Some(panel) = panel_of(s) else { return };
    let agent = panel.agent;
    let Some(form) = panel.form.as_mut() else {
        return;
    };
    form.saving = true;
    form.error = None;
    let mut body = json!({
        "name": form.name.text.trim(),
        "prompt": form.prompt.text.trim(),
        "schedule": form.schedule.text.trim(),
        "timeZone": form.time_zone.text.trim(),
    });
    let editing = form.editing.clone();
    if editing.is_none() {
        body["agentId"] = json!(agent);
    }
    request_or(
        s,
        move |api, ws| match &editing {
            Some(id) => api.call::<Value>("PATCH", &format!("/w/{ws}/routines/{id}"), Some(body)),
            None => api.call::<Value>("POST", &format!("/w/{ws}/routines"), Some(body)),
        },
        |s, _, _| {
            if let Some(panel) = panel_of(s) {
                panel.form = None;
            }
            refresh(s);
        },
        |s, error| {
            if let Some(form) = panel_of(s).and_then(|p| p.form.as_mut()) {
                form.saving = false;
                form.error = Some(error);
            }
        },
    );
}

fn act(s: &mut State, method: &'static str, path: String, body: Option<Value>) {
    request(
        s,
        move |api, ws| api.call::<Value>(method, &format!("/w/{ws}/routines{path}"), body),
        |s, _, _| {
            if let Some(panel) = panel_of(s) {
                panel.confirm = None;
            }
            refresh(s);
        },
    );
}

pub fn view(k: &Kit, session: &Session, panel: &RoutinesPanel, layer: &mut Vec<El>) {
    let mut body = col().w_full().gap(12.0);
    if let Some(form) = &panel.form {
        body = body.child(form_view(k, form));
    } else {
        body = body.child(ui::actions([ui::button(
            k,
            "New routine",
            ButtonVariant::Contrast,
            |s, _| start_form(s, None),
        )]));
        match &panel.list {
            None => body = body.child(ui::muted(k, "Loading…")),
            Some(list) if list.is_empty() => {
                body = body.child(ui::muted(k, "No routines yet. A routine sends this agent a prompt on a schedule, such as a morning briefing."))
            }
            Some(list) => {
                for routine in list {
                    body = body.child(routine_view(k, panel, routine));
                }
            }
        }
    }
    ui::dialog(
        k,
        layer,
        "routines-dialog",
        format!("{}'s routines", session.agent_name(panel.agent)),
        Some("Prompts this agent receives on a schedule; its answers arrive in its conversation."),
        680.0,
        body,
    );
}

fn routine_view(k: &Kit, panel: &RoutinesPanel, routine: &Routine) -> El {
    let id = routine.id.clone();
    let enabled = routine.enabled;
    let (toggle_id, run_id, remove_id) = (id.clone(), id.clone(), id.clone());
    let edit = routine.clone();
    let key = format!("remove-{id}");
    let mut card = ui::card(k)
        .key(format!("routine-{id}"))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    text(routine.name.clone())
                        .font(k.ty.ui_medium)
                        .color(k.c.text_base)
                        .grow(1.0)
                        .shrink(),
                )
                .child(
                    Switch::new(enabled)
                        .label("Enabled")
                        .on_toggle(move |s: &mut State| {
                            act(
                                s,
                                "PATCH",
                                format!("/{toggle_id}"),
                                Some(json!({ "enabled": !enabled })),
                            )
                        })
                        .build(k),
                ),
        )
        .child(ui::small(
            k,
            format!(
                "{} · {}{}",
                routine.schedule,
                routine.time_zone,
                routine
                    .next_run_at
                    .as_deref()
                    .map(|n| format!(" · next {}", short_time(n)))
                    .unwrap_or_default()
            ),
        ))
        .child(
            text(routine.prompt.clone())
                .font(k.ty.ui)
                .color(k.c.text_muted)
                .max_lines(4),
        );
    if let Some(run) = routine.runs.last() {
        let mut line = format!(
            "Last run {} ({}, {})",
            short_time(&run.fired_at),
            run.trigger,
            run.status
        );
        if let Some(reason) = &run.reason {
            line.push_str(&format!(": {reason}"));
        }
        card = card.child(ui::small(k, line));
    }
    card.child(ui::actions([
        ui::button(k, "Run now", ButtonVariant::Outline, move |s, _| {
            act(s, "POST", format!("/{run_id}/run"), None)
        }),
        ui::button(k, "Edit", ButtonVariant::Ghost, move |s, _| {
            start_form(s, Some(&edit))
        }),
        ui::confirm_button(
            k,
            "Remove",
            panel.confirm.as_ref() == Some(&key),
            {
                let key = key.clone();
                move |s| {
                    if let Some(panel) = panel_of(s) {
                        panel.confirm = Some(key.clone());
                    }
                }
            },
            move |s, _| act(s, "DELETE", format!("/{remove_id}"), None),
        ),
    ]))
}

fn form_view(k: &Kit, form: &RoutineForm) -> El {
    let mut body = col()
        .w_full()
        .gap(14.0)
        .child(field(
            k,
            "Name",
            input(&form.name, "Name", "Morning briefing", |s| {
                form_of(s).map(|f| &mut f.name)
            })
            .build(k),
        ))
        .child(field_help(
            k,
            "Prompt",
            "What the agent receives each time.",
            area(
                &form.prompt,
                "Prompt",
                "Summarise what changed overnight and what needs me today.",
                |s| form_of(s).map(|f| &mut f.prompt),
            )
            .auto_grow(3, 10)
            .build(k),
        ))
        .child(
            row()
                .w_full()
                .gap(12.0)
                .child(
                    col().grow(1.0).shrink().child(field_help(
                        k,
                        "Schedule",
                        "Cron: minute hour day month weekday. 0 9 * * 1-5 is weekdays at 9:00.",
                        input(&form.schedule, "Schedule", "0 9 * * 1-5", |s| {
                            form_of(s).map(|f| &mut f.schedule)
                        })
                        .build(k),
                    )),
                )
                .child(
                    col().grow(1.0).shrink().child(field_help(
                        k,
                        "Time zone",
                        "An IANA name, such as Europe/Lisbon.",
                        input(&form.time_zone, "Time zone", "UTC", |s| {
                            form_of(s).map(|f| &mut f.time_zone)
                        })
                        .build(k),
                    )),
                ),
        );
    if let Some(error) = &form.error {
        body = body.child(ui::error(k, error.clone()));
    }
    body.child(ui::actions([
        ui::button_if(
            k,
            if form.saving {
                "Saving…"
            } else if form.editing.is_some() {
                "Save"
            } else {
                "Add routine"
            },
            ButtonVariant::Contrast,
            !form.saving,
            save,
        ),
        ui::button(k, "Cancel", ButtonVariant::Ghost, |s, _| {
            if let Some(panel) = panel_of(s) {
                panel.form = None;
            }
        }),
    ]))
}
