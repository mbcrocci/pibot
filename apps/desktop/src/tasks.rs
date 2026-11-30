//! The team's work: tasks in a list, those waiting on the person first, and the one picked
//! beside them. Mirrors `TasksPage.ts`.

use rune::{Color, El, ScrollSpec, TextEdit, Tx, col, row, text};
use rune_kit::{ButtonVariant, Kit, Markdown, Switch};
use serde_json::{Value, json};

use crate::State;
use crate::session::{Session, active, active_ref, request, request_or, show_agent};
use crate::types::{FullTask, TaskList, TaskSummary, short_time, status_label};
use crate::ui::{self, area, field, field_help, input};

/// How many finished tasks show before "Show all".
const FINISHED_SHOWN: usize = 10;

#[derive(Default)]
pub struct Tasks {
    pub list: Option<Vec<TaskSummary>>,
    pub filter: TextEdit,
    pub show_all_finished: bool,
    pub selected: Option<String>,
    pub detail: Option<FullTask>,
    pub comment: TextEdit,
    pub note: TextEdit,
    pub new_task: Option<NewTask>,
    pub open_artifact: Option<String>,
    pub promote: Option<Promote>,
    pub busy: bool,
}

pub struct NewTask {
    pub title: TextEdit,
    pub brief: TextEdit,
    pub owner: Option<u64>,
    pub review: bool,
    pub saving: bool,
    pub error: Option<String>,
}

/// Keeping an artifact in memory as a page.
pub struct Promote {
    pub artifact: String,
    pub revision: u64,
    pub path: TextEdit,
    pub title: TextEdit,
    pub summary: TextEdit,
}

fn tasks_of(s: &mut State) -> Option<&mut Tasks> {
    active(s).map(|session| &mut session.tasks)
}

/// Refetches the list, and the open task.
pub fn refresh(s: &mut State) {
    request(
        s,
        |api, ws| api.call::<TaskList>("GET", &format!("/w/{ws}/tasks"), None),
        |s, list, _| {
            if let Some(tasks) = tasks_of(s) {
                tasks.list = Some(list.tasks);
            }
        },
    );
    if let Some(id) = active_ref(s).and_then(|session| session.tasks.selected.clone()) {
        load_task(s, id);
    }
}

fn load_task(s: &mut State, id: String) {
    let wanted = id.clone();
    request(
        s,
        move |api, ws| api.call::<FullTask>("GET", &format!("/w/{ws}/tasks/{id}"), None),
        move |s, task, _| {
            if let Some(tasks) = tasks_of(s)
                && tasks.selected.as_ref() == Some(&wanted)
            {
                tasks.detail = Some(task);
            }
        },
    );
}

fn select(s: &mut State, id: String) {
    let Some(tasks) = tasks_of(s) else { return };
    if tasks.selected.as_ref() != Some(&id) {
        tasks.detail = None;
        tasks.comment = TextEdit::new("");
        tasks.note = TextEdit::new("");
        tasks.open_artifact = None;
        tasks.promote = None;
    }
    tasks.selected = Some(id.clone());
    tasks.new_task = None;
    load_task(s, id);
}

/// Runs a change to the open task; the server answers with the task as it now is.
fn change_task(
    s: &mut State,
    method: &'static str,
    suffix: String,
    body: Value,
    then: fn(&mut Tasks),
) {
    let Some(id) = active_ref(s).and_then(|session| session.tasks.selected.clone()) else {
        return;
    };
    if let Some(tasks) = tasks_of(s) {
        tasks.busy = true;
    }
    let path_id = id.clone();
    request_or(
        s,
        move |api, ws| {
            api.call::<FullTask>(
                method,
                &format!("/w/{ws}/tasks/{path_id}{suffix}"),
                Some(body),
            )
        },
        move |s, task, _| {
            if let Some(tasks) = tasks_of(s) {
                tasks.busy = false;
                if tasks.selected.as_ref() == Some(&id) {
                    tasks.detail = Some(task);
                    then(tasks);
                }
            }
            refresh(s);
        },
        |s, error| {
            if let Some(session) = active(s) {
                session.tasks.busy = false;
                session.notice = Some(error);
            }
        },
    );
}

fn set_status(s: &mut State, status: &'static str) {
    let note = active_ref(s)
        .map(|session| session.tasks.note.text.trim().to_owned())
        .unwrap_or_default();
    let mut body = json!({ "status": status });
    if !note.is_empty() {
        body["note"] = json!(note);
    }
    change_task(s, "PATCH", String::new(), body, |tasks| {
        tasks.note = TextEdit::new("")
    });
}

fn reassign(s: &mut State, owner: u64) {
    change_task(
        s,
        "PATCH",
        String::new(),
        json!({ "ownerId": owner }),
        |_| {},
    );
}

fn comment(s: &mut State, _: &mut Tx) {
    let text = active_ref(s)
        .map(|session| session.tasks.comment.text.trim().to_owned())
        .unwrap_or_default();
    if text.is_empty() {
        return;
    }
    change_task(
        s,
        "POST",
        "/comments".into(),
        json!({ "text": text }),
        |tasks| tasks.comment = TextEdit::new(""),
    );
}

fn start_new(s: &mut State) {
    let Some(session) = active(s) else { return };
    let owner = session.agents.iter().find(|a| a.is_chief()).map(|a| a.id);
    let mut title = TextEdit::new("");
    title.focused = true;
    session.tasks.new_task = Some(NewTask {
        title,
        brief: TextEdit::new(""),
        owner,
        review: true,
        saving: false,
        error: None,
    });
}

fn create(s: &mut State, _: &mut Tx) {
    let Some(form) = tasks_of(s).and_then(|t| t.new_task.as_mut()) else {
        return;
    };
    let (title, brief) = (
        form.title.text.trim().to_owned(),
        form.brief.text.trim().to_owned(),
    );
    let Some(owner) = form.owner else {
        form.error = Some("Choose who does it.".into());
        return;
    };
    if title.is_empty() || brief.is_empty() {
        form.error = Some("Give the task a title and a brief.".into());
        return;
    }
    form.saving = true;
    form.error = None;
    let body = json!({ "title": title, "brief": brief, "ownerId": owner, "review": form.review });
    request_or(
        s,
        move |api, ws| api.call::<FullTask>("POST", &format!("/w/{ws}/tasks"), Some(body)),
        |s, task, _| {
            if let Some(tasks) = tasks_of(s) {
                tasks.new_task = None;
            }
            select(s, task.id);
            refresh(s);
        },
        |s, error| {
            if let Some(form) = tasks_of(s).and_then(|t| t.new_task.as_mut()) {
                form.saving = false;
                form.error = Some(error);
            }
        },
    );
}

fn promote(s: &mut State, _: &mut Tx) {
    let Some(promote) = tasks_of(s).and_then(|t| t.promote.as_ref()) else {
        return;
    };
    let body = json!({
        "path": promote.path.text.trim(),
        "title": promote.title.text.trim(),
        "summary": promote.summary.text.trim(),
        "revision": promote.revision,
    });
    let name = promote.artifact.clone();
    change_task(
        s,
        "POST",
        format!("/artifacts/{name}/promote"),
        body,
        |tasks| tasks.promote = None,
    );
}

// ── View ──────────────────────────────────────────────────────────────────────────────────

fn tone(k: &Kit, status: &str) -> (Color, Color) {
    match status {
        "in_progress" => (k.c.info.fg, k.c.info.bg),
        "blocked" => (k.c.warning.fg, k.c.warning.bg),
        "review" => (k.c.text_accent, k.c.layer_02),
        "done" => (k.c.success.fg, k.c.success.bg),
        _ => (k.c.text_muted, k.c.layer_02),
    }
}

fn status_badge(k: &Kit, task: &TaskSummary) -> El {
    let (ink, fill) = tone(k, &task.status);
    ui::badge(k, task.badge(), ink, fill)
}

pub fn view(k: &Kit, session: &Session, layer: &mut Vec<El>) -> El {
    let t = &session.tasks;
    let detail = if let Some(form) = &t.new_task {
        new_task_view(k, session, form, layer)
    } else if let Some(task) = &t.detail {
        task_view(k, session, task, layer)
    } else if t.selected.is_some() {
        col().padding(24.0).child(ui::muted(k, "Loading…"))
    } else {
        col()
            .w_full()
            .h_full()
            .center()
            .child(ui::muted(k, "Pick a task, or hand one out."))
    };
    row()
        .key("tasks-page")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .child(list_view(k, session))
        .child(rune::el().w(1.0).h_full().fill(k.c.border_muted))
        .child(
            col()
                .key("task-detail")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .h_full()
                .scroll(ScrollSpec {
                    stick_bottom: false,
                })
                .child(detail),
        )
}

fn list_view(k: &Kit, session: &Session) -> El {
    let t = &session.tasks;
    let mut list = col().w_full().gap(4.0).padding(12.0);
    let top = row()
        .w_full()
        .gap(8.0)
        .center_y()
        .child(ui::title(k, "Tasks").grow(1.0))
        .child(ui::button(
            k,
            "New task",
            ButtonVariant::Contrast,
            |s, _| start_new(s),
        ));
    list = list.child(top).child(
        input(&t.filter, "Filter tasks", "Filter tasks", |s| {
            Some(&mut s.tasks.filter)
        })
        .build(k),
    );
    match &t.list {
        None => list = list.child(ui::muted(k, "Loading…")),
        Some(all) if all.is_empty() => {
            list = list.child(ui::muted(
                k,
                "No tasks yet. Hand one out, or ask your Chief of Staff to plan the work.",
            ))
        }
        Some(all) => {
            let needle = t.filter.text.trim().to_lowercase();
            let mut matching: Vec<&TaskSummary> = all
                .iter()
                .filter(|task| {
                    needle.is_empty()
                        || task.title.to_lowercase().contains(&needle)
                        || task.id.to_lowercase().contains(&needle)
                        || session
                            .agent_name(task.owner)
                            .to_lowercase()
                            .contains(&needle)
                })
                .collect();
            matching.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
            if matching.is_empty() {
                list = list.child(ui::muted(k, "No tasks match."));
            }
            let waiting: Vec<_> = matching.iter().copied().filter(|t| t.needs_you()).collect();
            let active: Vec<_> = matching
                .iter()
                .copied()
                .filter(|t| !t.needs_you() && !t.finished())
                .collect();
            let done: Vec<_> = matching.iter().copied().filter(|t| t.finished()).collect();
            for (label, group) in [("Needs you", &waiting), ("In progress", &active)] {
                if !group.is_empty() {
                    list = list.child(ui::heading(k, label).pt(8.0));
                    for task in group.iter() {
                        list = list.child(task_row(k, session, task));
                    }
                }
            }
            if !done.is_empty() {
                list = list.child(ui::heading(k, "Finished").pt(8.0));
                let shown = if t.show_all_finished {
                    done.len()
                } else {
                    FINISHED_SHOWN.min(done.len())
                };
                for task in &done[..shown] {
                    list = list.child(task_row(k, session, task));
                }
                if shown < done.len() {
                    list = list.child(ui::button(
                        k,
                        &format!("Show all {} finished", done.len()),
                        ButtonVariant::Ghost,
                        |s, _| {
                            if let Some(tasks) = tasks_of(s) {
                                tasks.show_all_finished = true;
                            }
                        },
                    ));
                }
            }
        }
    }
    col()
        .key("task-list")
        .w(340.0)
        .h_full()
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .child(list)
}

fn task_row(k: &Kit, session: &Session, task: &TaskSummary) -> El {
    let id = task.id.clone();
    let selected = session.tasks.selected.as_ref() == Some(&task.id);
    let r = col()
        .key(format!("task-{}", task.id))
        .role("button")
        .label(task.title.clone())
        .w_full()
        .padding(8.0)
        .gap(4.0)
        .radius(k.radius.sm)
        .child(
            text(task.title.clone())
                .font(k.ty.ui)
                .color(k.c.text_base)
                .max_lines(2),
        )
        .child(
            row()
                .w_full()
                .gap(6.0)
                .center_y()
                .child(status_badge(k, task))
                .child(
                    ui::small(
                        k,
                        format!(
                            "{} · {}",
                            session.agent_name(task.owner),
                            short_time(&task.updated_at)
                        ),
                    )
                    .truncate(),
                ),
        )
        .on_press(move |s: &mut State| select(s, id.clone()));
    let r = if selected { r.fill(k.c.layer_02) } else { r };
    k.interactive(r)
}

fn agent_options(session: &Session) -> (Vec<String>, Vec<u64>) {
    (
        session.agents.iter().map(|a| a.name.clone()).collect(),
        session.agents.iter().map(|a| a.id).collect(),
    )
}

fn new_task_view(k: &Kit, session: &Session, form: &NewTask, layer: &mut Vec<El>) -> El {
    let (names, ids) = agent_options(session);
    let current = form.owner.and_then(|o| ids.iter().position(|id| *id == o));
    let owner = ui::select(
        k,
        session,
        layer,
        "task-owner",
        &names,
        current,
        move |s, i| {
            if let Some(form) = tasks_of(s).and_then(|t| t.new_task.as_mut()) {
                form.owner = Some(ids[i]);
            }
        },
    );
    let review = form.review;
    let mut body = col()
        .w_full()
        .max_w(720.0)
        .padding(24.0)
        .gap(14.0)
        .child(ui::title(k, "New task"))
        .child(field(
            k,
            "Title",
            input(&form.title, "Title", "Draft the quarterly report", |s| {
                s.tasks.new_task.as_mut().map(|f| &mut f.title)
            })
            .build(k),
        ))
        .child(field_help(
            k,
            "Brief",
            "What to do, why, and what done looks like. Markdown works.",
            area(&form.brief, "Brief", "", |s| {
                s.tasks.new_task.as_mut().map(|f| &mut f.brief)
            })
            .auto_grow(6, 16)
            .build(k),
        ))
        .child(field(k, "Owner", owner))
        .child(
            Switch::new(review)
                .label("Review it before it's done")
                .on_toggle(|s: &mut State| {
                    if let Some(form) = tasks_of(s).and_then(|t| t.new_task.as_mut()) {
                        form.review = !form.review;
                    }
                })
                .build(k),
        );
    if let Some(error) = &form.error {
        body = body.child(ui::error(k, error.clone()));
    }
    body.child(ui::actions([
        ui::button_if(
            k,
            if form.saving { "Adding…" } else { "Add task" },
            ButtonVariant::Contrast,
            !form.saving,
            create,
        ),
        ui::button(k, "Cancel", ButtonVariant::Ghost, |s, _| {
            if let Some(tasks) = tasks_of(s) {
                tasks.new_task = None;
            }
        }),
    ]))
}

fn task_view(k: &Kit, session: &Session, task: &FullTask, layer: &mut Vec<El>) -> El {
    let t = &session.tasks;
    let summary = t
        .list
        .as_ref()
        .and_then(|l| l.iter().find(|x| x.id == task.id));
    let (ink, fill) = tone(k, &task.status);
    let badge = summary.map_or_else(
        || ui::badge(k, status_label(&task.status), ink, fill),
        |s| status_badge(k, s),
    );

    let (names, ids) = agent_options(session);
    let current = ids.iter().position(|id| *id == task.owner);
    let owner_ids = ids.clone();
    let owner = ui::select(
        k,
        session,
        layer,
        "task-reassign",
        &names,
        current,
        move |s, i| reassign(s, owner_ids[i]),
    );
    let owner_id = task.owner;

    let mut body = col()
        .w_full()
        .max_w(820.0)
        .padding(24.0)
        .gap(16.0)
        .child(
            row()
                .w_full()
                .gap(10.0)
                .center_y()
                .child(
                    text(task.title.clone())
                        .font(k.ty.body_medium)
                        .color(k.c.text_base)
                        .grow(1.0)
                        .shrink(),
                )
                .child(badge),
        )
        .child(ui::small(
            k,
            format!(
                "{} · created by {} on {}{}",
                task.id,
                session.actor_name(task.created_by),
                short_time(&task.created_at),
                if task.review { " · needs review" } else { "" }
            ),
        ))
        .child(
            row()
                .w_full()
                .gap(12.0)
                .center_y()
                .child(col().w(260.0).child(field(k, "Owner", owner)))
                .child(ui::button(
                    k,
                    "Open chat",
                    ButtonVariant::Ghost,
                    move |s, _| show_agent(s, owner_id),
                )),
        );
    if let Some(note) = &task.note {
        body = body.child(
            ui::card(k)
                .child(ui::heading(k, "Note"))
                .child(ui::muted(k, note.clone())),
        );
    }
    if !task.depends_on.is_empty() {
        body = body.child(ui::small(
            k,
            format!("Depends on {}", task.depends_on.join(", ")),
        ));
    }

    // Status actions, as the web page offers them.
    let busy = t.busy;
    let mut buttons = Vec::new();
    let status_button = |label: &str, status: &'static str, variant| {
        ui::button_if(k, label, variant, !busy, move |s, _| set_status(s, status))
    };
    match task.status.as_str() {
        "review" => {
            buttons.push(status_button("Accept", "done", ButtonVariant::Contrast));
            buttons.push(status_button(
                "Send back",
                "in_progress",
                ButtonVariant::Outline,
            ));
        }
        "blocked" => buttons.push(status_button(
            "Unblock",
            "in_progress",
            ButtonVariant::Outline,
        )),
        _ => {}
    }
    if matches!(task.status.as_str(), "done" | "cancelled") {
        buttons.push(status_button(
            "Reopen",
            "in_progress",
            ButtonVariant::Outline,
        ));
    } else {
        buttons.push(status_button(
            "Cancel task",
            "cancelled",
            ButtonVariant::Danger,
        ));
    }
    body = body.child(
        col()
            .w_full()
            .gap(8.0)
            .child(
                input(
                    &t.note,
                    "Note",
                    "Note for the owner (optional, sent with the change)",
                    |s| Some(&mut s.tasks.note),
                )
                .build(k),
            )
            .child(ui::actions(buttons)),
    );

    body = body.child(ui::heading(k, "Brief")).child(
        Markdown::new(task.brief.clone())
            .selectable(true)
            .build(k)
            .key("brief"),
    );

    // Artifacts.
    if !task.artifacts.is_empty() {
        let mut artifacts = col().w_full().gap(8.0).child(ui::heading(k, "Artifacts"));
        for artifact in &task.artifacts {
            let name = artifact.name.clone();
            let open = t.open_artifact.as_ref() == Some(&artifact.name);
            let mut item = ui::card(k)
                .key(format!("artifact-{}", artifact.name))
                .child(
                    row()
                        .w_full()
                        .gap(8.0)
                        .center_y()
                        .child(
                            text(artifact.title.clone())
                                .font(k.ty.ui_medium)
                                .color(k.c.text_base)
                                .grow(1.0)
                                .shrink(),
                        )
                        .child(ui::small(
                            k,
                            format!(
                                "rev {} · {}",
                                artifact.revision,
                                session.actor_name(artifact.by)
                            ),
                        )),
                );
            if let Some(page) = &artifact.promoted_to {
                item = item.child(ui::small(k, format!("Kept in memory as {page}")));
            }
            let toggle_name = name.clone();
            let mut row_buttons = vec![ui::button(
                k,
                if open { "Hide" } else { "Show" },
                ButtonVariant::Ghost,
                move |s, _| {
                    if let Some(tasks) = tasks_of(s) {
                        tasks.open_artifact = if tasks.open_artifact.as_ref() == Some(&toggle_name)
                        {
                            None
                        } else {
                            Some(toggle_name.clone())
                        };
                    }
                },
            )];
            let promoting = t
                .promote
                .as_ref()
                .is_some_and(|p| p.artifact == artifact.name);
            if !promoting {
                let (title, revision) = (artifact.title.clone(), artifact.revision);
                let promote_name = name.clone();
                row_buttons.push(ui::button(
                    k,
                    "Keep in memory",
                    ButtonVariant::Ghost,
                    move |s, _| {
                        if let Some(tasks) = tasks_of(s) {
                            let path = promote_name.clone();
                            tasks.promote = Some(Promote {
                                artifact: promote_name.clone(),
                                revision,
                                path: TextEdit::new(&path),
                                title: TextEdit::new(&title),
                                summary: TextEdit::new(""),
                            });
                        }
                    },
                ));
            }
            item = item.child(ui::actions(row_buttons));
            if open {
                item = item.child(
                    Markdown::new(artifact.content.clone())
                        .selectable(true)
                        .build(k)
                        .key("content"),
                );
            }
            if let Some(p) = t.promote.as_ref().filter(|p| p.artifact == artifact.name) {
                item = item
                    .child(field(
                        k,
                        "Page path",
                        input(&p.path, "Page path", "projects/report", |s| {
                            s.tasks.promote.as_mut().map(|p| &mut p.path)
                        })
                        .build(k),
                    ))
                    .child(field(
                        k,
                        "Title",
                        input(&p.title, "Title", "", |s| {
                            s.tasks.promote.as_mut().map(|p| &mut p.title)
                        })
                        .build(k),
                    ))
                    .child(field(
                        k,
                        "Summary",
                        input(
                            &p.summary,
                            "Summary",
                            "One line on what the page holds",
                            |s| s.tasks.promote.as_mut().map(|p| &mut p.summary),
                        )
                        .build(k),
                    ))
                    .child(ui::actions([
                        ui::button_if(k, "Keep", ButtonVariant::Contrast, !busy, promote),
                        ui::button(k, "Cancel", ButtonVariant::Ghost, |s, _| {
                            if let Some(tasks) = tasks_of(s) {
                                tasks.promote = None;
                            }
                        }),
                    ]));
            }
            artifacts = artifacts.child(item);
        }
        body = body.child(artifacts);
    }

    // Comments.
    let mut comments = col().w_full().gap(8.0).child(ui::heading(k, "Comments"));
    for (i, c) in task.comments.iter().enumerate() {
        comments = comments.child(
            ui::card(k)
                .key(format!("comment-{i}"))
                .child(ui::small(
                    k,
                    format!("{} · {}", session.actor_name(c.by), short_time(&c.at)),
                ))
                .child(
                    text(c.text.clone())
                        .font(k.ty.ui)
                        .color(k.c.text_base)
                        .selectable(true),
                ),
        );
    }
    comments = comments.child(
        row()
            .w_full()
            .gap(8.0)
            .items_end()
            .child(
                col().grow(1.0).shrink().child(
                    area(
                        &t.comment,
                        "Comment",
                        "Comment; the owner hears about it",
                        |s| Some(&mut s.tasks.comment),
                    )
                    .auto_grow(1, 6)
                    .on_submit(comment)
                    .build(k),
                ),
            )
            .child(ui::button_if(
                k,
                "Comment",
                ButtonVariant::Outline,
                !busy && !t.comment.text.trim().is_empty(),
                comment,
            )),
    );
    body = body.child(comments);

    // History.
    if !task.events.is_empty() {
        let mut history = col().w_full().gap(4.0).child(ui::heading(k, "History"));
        for (i, event) in task.events.iter().enumerate().rev() {
            let mut line = format!(
                "{} · {}",
                short_time(&event.at),
                session.actor_name(event.by)
            );
            if let Some(status) = &event.status {
                line.push_str(&format!(" → {}", status_label(status).to_lowercase()));
            }
            if let Some(owner) = event.owner {
                line.push_str(&format!(" · owner {}", session.agent_name(owner)));
            }
            if let Some(note) = &event.note {
                line.push_str(&format!(": {note}"));
            }
            history = history.child(ui::small(k, line).key(format!("event-{i}")));
        }
        body = body.child(history);
    }
    body
}
