//! The team's memory: facts (the team's, or one agent's own), pages with their history, and the
//! trash. Mirrors `MemoryPage.ts`.

use rune::{El, ScrollSpec, TextEdit, Tx, col, row, text};
use rune_kit::{ButtonVariant, Kit, Markdown};
use serde_json::{Value, json};

use crate::State;
use crate::session::{Session, active, active_ref, request, request_or};
use crate::types::{Fact, FactOwner, MemoryIndex, Page, PageInfo, short_time};
use crate::ui::{self, area, field, field_help, input};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Show {
    #[default]
    Facts,
    Trash,
    Page(String),
}

#[derive(Default)]
pub struct Memory {
    pub index: Option<MemoryIndex>,
    pub show: Show,
    pub page: Option<Page>,
    pub filter: TextEdit,
    pub new_fact: TextEdit,
    /// Who a new fact belongs to: `None` for the team.
    pub fact_owner: Option<u64>,
    pub editing_fact: Option<(String, TextEdit)>,
    pub editor: Option<PageEditor>,
    /// The key of the destructive action waiting for a second press.
    pub confirm: Option<String>,
}

pub struct PageEditor {
    /// The page being changed; `None` adds one.
    pub id: Option<String>,
    /// The revision the edit started from, so a page changed since is refused.
    pub revision: Option<u64>,
    pub path: TextEdit,
    pub title: TextEdit,
    pub summary: TextEdit,
    pub body: TextEdit,
    pub reason: TextEdit,
    pub saving: bool,
    pub error: Option<String>,
}

fn mem(s: &mut State) -> Option<&mut Memory> {
    active(s).map(|session| &mut session.memory)
}

pub fn refresh(s: &mut State) {
    request(
        s,
        |api, ws| api.call::<MemoryIndex>("GET", &format!("/w/{ws}/memory"), None),
        |s, index, _| {
            if let Some(memory) = mem(s) {
                memory.index = Some(index);
            }
        },
    );
    let open = active_ref(s).and_then(|session| match &session.memory.show {
        Show::Page(id) if session.memory.editor.is_none() => Some(id.clone()),
        _ => None,
    });
    if let Some(id) = open {
        load_page(s, id);
    }
}

fn load_page(s: &mut State, id: String) {
    let wanted = id.clone();
    request(
        s,
        move |api, ws| api.call::<Page>("GET", &format!("/w/{ws}/memory/pages/{id}"), None),
        move |s, page, _| {
            if let Some(memory) = mem(s)
                && memory.show == Show::Page(wanted)
            {
                memory.page = Some(page);
            }
        },
    );
}

fn show(s: &mut State, what: Show) {
    let Some(memory) = mem(s) else { return };
    if memory.show != what {
        memory.page = None;
    }
    memory.editor = None;
    memory.confirm = None;
    memory.show = what.clone();
    if let Show::Page(id) = what {
        load_page(s, id);
    }
}

fn arm(s: &mut State, key: String) {
    if let Some(memory) = mem(s) {
        memory.confirm = Some(key);
    }
}

/// A change to memory, then a refetch of the index (and the open page).
fn change(
    s: &mut State,
    method: &'static str,
    path: String,
    body: Option<Value>,
    then: fn(&mut State),
) {
    request(
        s,
        move |api, ws| api.call::<Value>(method, &format!("/w/{ws}/memory{path}"), body),
        move |s, _, _| {
            if let Some(memory) = mem(s) {
                memory.confirm = None;
            }
            then(s);
            refresh(s);
        },
    );
}

fn add_fact(s: &mut State, _: &mut Tx) {
    let Some(memory) = mem(s) else { return };
    let text = memory.new_fact.text.trim().to_owned();
    if text.is_empty() {
        return;
    }
    let mut body = json!({ "text": text });
    if let Some(agent) = memory.fact_owner {
        body["agentId"] = json!(agent);
    }
    change(s, "POST", "/facts".into(), Some(body), |s| {
        if let Some(memory) = mem(s) {
            memory.new_fact = TextEdit::new("");
        }
    });
}

fn save_fact(s: &mut State, _: &mut Tx) {
    let Some((id, edit)) = mem(s).and_then(|m| m.editing_fact.clone()) else {
        return;
    };
    let body = json!({ "text": edit.text.trim() });
    change(s, "PATCH", format!("/facts/{id}"), Some(body), |s| {
        if let Some(memory) = mem(s) {
            memory.editing_fact = None;
        }
    });
}

fn new_page(s: &mut State) {
    let Some(memory) = mem(s) else { return };
    let mut path = TextEdit::new("");
    path.focused = true;
    memory.confirm = None;
    memory.editor = Some(PageEditor {
        id: None,
        revision: None,
        path,
        title: TextEdit::new(""),
        summary: TextEdit::new(""),
        body: TextEdit::new(""),
        reason: TextEdit::new(""),
        saving: false,
        error: None,
    });
}

fn edit_page(s: &mut State) {
    let Some(memory) = mem(s) else { return };
    let Some(page) = &memory.page else { return };
    memory.editor = Some(PageEditor {
        id: Some(page.id.clone()),
        revision: Some(page.revision),
        path: TextEdit::new(&page.path),
        title: TextEdit::new(&page.title),
        summary: TextEdit::new(&page.summary),
        body: TextEdit::new(&page.body),
        reason: TextEdit::new(""),
        saving: false,
        error: None,
    });
}

fn save_page(s: &mut State, _: &mut Tx) {
    let Some(editor) = mem(s).and_then(|m| m.editor.as_mut()) else {
        return;
    };
    editor.saving = true;
    editor.error = None;
    let mut body = json!({
        "path": editor.path.text.trim(),
        "title": editor.title.text.trim(),
        "summary": editor.summary.text.trim(),
        "body": editor.body.text,
    });
    if let Some(revision) = editor.revision {
        body["revision"] = json!(revision);
    }
    if !editor.reason.text.trim().is_empty() {
        body["reason"] = json!(editor.reason.text.trim());
    }
    let id = editor.id.clone();
    request_or(
        s,
        move |api, ws| match &id {
            Some(id) => {
                api.call::<Page>("PATCH", &format!("/w/{ws}/memory/pages/{id}"), Some(body))
            }
            None => api.call::<Page>("POST", &format!("/w/{ws}/memory/pages"), Some(body)),
        },
        |s, page, _| {
            if let Some(memory) = mem(s) {
                memory.editor = None;
                memory.show = Show::Page(page.id.clone());
                memory.page = Some(page);
            }
            refresh(s);
        },
        |s, error| {
            if let Some(editor) = mem(s).and_then(|m| m.editor.as_mut()) {
                editor.saving = false;
                editor.error = Some(error);
            }
        },
    );
}

// ── View ──────────────────────────────────────────────────────────────────────────────────

pub fn view(k: &Kit, session: &Session, layer: &mut Vec<El>) -> El {
    let m = &session.memory;
    let detail = if let Some(editor) = &m.editor {
        editor_view(k, editor)
    } else {
        match &m.show {
            Show::Facts => facts_view(k, session, layer),
            Show::Trash => trash_view(k, session),
            Show::Page(_) => match &m.page {
                Some(page) => page_view(k, session, page),
                None => col().padding(24.0).child(ui::muted(k, "Loading…")),
            },
        }
    };
    row()
        .key("memory-page")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .child(index_view(k, session))
        .child(rune::el().w(1.0).h_full().fill(k.c.border_muted))
        .child(
            col()
                .key("memory-detail")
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

fn nav_row(
    k: &Kit,
    key: String,
    label: String,
    detail: Option<String>,
    selected: bool,
    on: Show,
) -> El {
    let mut r = col()
        .key(key)
        .role("button")
        .label(label.clone())
        .w_full()
        .padding(8.0)
        .gap(2.0)
        .radius(k.radius.sm)
        .child(text(label).font(k.ty.ui).color(k.c.text_base).truncate());
    if let Some(detail) = detail {
        r = r.child(ui::small(k, detail).truncate());
    }
    let r = r.on_press(move |s: &mut State| show(s, on.clone()));
    k.interactive(if selected { r.fill(k.c.layer_02) } else { r })
}

fn index_view(k: &Kit, session: &Session) -> El {
    let m = &session.memory;
    let editing = m.editor.is_some();
    let mut list = col().w_full().gap(4.0).padding(12.0).child(
        row()
            .w_full()
            .gap(8.0)
            .center_y()
            .child(ui::title(k, "Memory").grow(1.0))
            .child(ui::button(
                k,
                "New page",
                ButtonVariant::Contrast,
                |s, _| new_page(s),
            )),
    );
    let (facts, trash) = m
        .index
        .as_ref()
        .map_or((0, 0), |i| (i.facts.len(), i.trash.len()));
    list = list
        .child(nav_row(
            k,
            "facts".into(),
            format!("Facts ({facts})"),
            None,
            !editing && m.show == Show::Facts,
            Show::Facts,
        ))
        .child(nav_row(
            k,
            "trash".into(),
            format!("Trash ({trash})"),
            None,
            !editing && m.show == Show::Trash,
            Show::Trash,
        ))
        .child(ui::heading(k, "Pages").pt(8.0))
        .child(
            input(&m.filter, "Filter pages", "Filter pages", |s| {
                Some(&mut s.memory.filter)
            })
            .build(k),
        );
    match &m.index {
        None => list = list.child(ui::muted(k, "Loading…")),
        Some(index) if index.pages.is_empty() => list = list.child(ui::muted(k, "No pages yet.")),
        Some(index) => {
            let needle = m.filter.text.trim().to_lowercase();
            for page in index.pages.iter().filter(|p| {
                needle.is_empty()
                    || p.path.contains(&needle)
                    || p.title.to_lowercase().contains(&needle)
            }) {
                let selected = !editing && m.show == Show::Page(page.id.clone());
                list = list.child(nav_row(
                    k,
                    format!("page-{}", page.id),
                    page.title.clone(),
                    Some(page.path.clone()),
                    selected,
                    Show::Page(page.id.clone()),
                ));
            }
        }
    }
    col()
        .key("memory-index")
        .w(300.0)
        .h_full()
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .child(list)
}

fn owner_label(session: &Session, owner: FactOwner) -> String {
    match owner {
        FactOwner::Team(_) => "Team".into(),
        FactOwner::Agent(id) => session.agent_name(id),
    }
}

fn facts_view(k: &Kit, session: &Session, layer: &mut Vec<El>) -> El {
    let m = &session.memory;
    let mut owners = vec!["Team".to_owned()];
    owners.extend(session.agents.iter().map(|a| a.name.clone()));
    let ids: Vec<u64> = session.agents.iter().map(|a| a.id).collect();
    let current = m
        .fact_owner
        .and_then(|o| ids.iter().position(|id| *id == o))
        .map_or(0, |i| i + 1);
    let owner = ui::select(
        k,
        session,
        layer,
        "fact-owner",
        &owners,
        Some(current),
        move |s, i| {
            if let Some(memory) = mem(s) {
                memory.fact_owner = (i > 0).then(|| ids[i - 1]);
            }
        },
    );
    let mut body = col()
        .w_full()
        .max_w(820.0)
        .padding(24.0)
        .gap(12.0)
        .child(ui::title(k, "Facts"))
        .child(ui::muted(k, "Short things the team should always know. Team facts reach every agent; an agent's own reach only it."))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .items_end()
                .child(
                    col().grow(1.0).shrink().child(
                        input(&m.new_fact, "New fact", "Add a fact…", |s| Some(&mut s.memory.new_fact))
                            .on_submit(add_fact)
                            .build(k),
                    ),
                )
                .child(col().w(180.0).child(owner))
                .child(ui::button_if(k, "Add", ButtonVariant::Contrast, !m.new_fact.text.trim().is_empty(), add_fact)),
        );
    let Some(index) = &m.index else {
        return body.child(ui::muted(k, "Loading…"));
    };
    if index.facts.is_empty() {
        body = body.child(ui::muted(k, "No facts yet."));
    }
    for fact in &index.facts {
        body = body.child(fact_row(k, session, fact));
    }
    body
}

fn fact_row(k: &Kit, session: &Session, fact: &Fact) -> El {
    let m = &session.memory;
    let id = fact.id.clone();
    let meta = format!(
        "{} · {} · {}",
        owner_label(session, fact.owner),
        session.actor_name(fact.by),
        short_time(&fact.at)
    );
    if let Some((_, edit)) = m
        .editing_fact
        .as_ref()
        .filter(|(editing, _)| *editing == fact.id)
    {
        return ui::card(k)
            .key(format!("fact-{id}"))
            .child(
                input(edit, "Fact", "", |s| {
                    s.memory.editing_fact.as_mut().map(|(_, e)| e)
                })
                .on_submit(save_fact)
                .build(k),
            )
            .child(ui::actions([
                ui::button(k, "Save", ButtonVariant::Contrast, save_fact),
                ui::button(k, "Cancel", ButtonVariant::Ghost, |s, _| {
                    if let Some(memory) = mem(s) {
                        memory.editing_fact = None;
                    }
                }),
            ]));
    }
    let confirm_key = format!("fact-{id}");
    let (edit_id, edit_text) = (id.clone(), fact.text.clone());
    ui::card(k)
        .key(format!("fact-{id}"))
        .child(
            text(fact.text.clone())
                .font(k.ty.ui)
                .color(k.c.text_base)
                .selectable(true),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(ui::small(k, meta).grow(1.0).shrink())
                .child(ui::button(k, "Edit", ButtonVariant::Ghost, move |s, _| {
                    if let Some(memory) = mem(s) {
                        let mut edit = TextEdit::new(&edit_text);
                        edit.focused = true;
                        memory.editing_fact = Some((edit_id.clone(), edit));
                    }
                }))
                .child(ui::confirm_button(
                    k,
                    "Delete",
                    m.confirm.as_ref() == Some(&confirm_key),
                    {
                        let key = confirm_key.clone();
                        move |s| arm(s, key.clone())
                    },
                    move |s, _| change(s, "DELETE", format!("/facts/{id}"), None, |_| {}),
                )),
        )
}

fn trash_view(k: &Kit, session: &Session) -> El {
    let m = &session.memory;
    let mut body = col()
        .w_full()
        .max_w(820.0)
        .padding(24.0)
        .gap(12.0)
        .child(ui::title(k, "Trash"))
        .child(ui::muted(
            k,
            "Pages moved to the trash. Restore one, or delete it for good.",
        ));
    let Some(index) = &m.index else {
        return body.child(ui::muted(k, "Loading…"));
    };
    if index.trash.is_empty() {
        body = body.child(ui::muted(k, "The trash is empty."));
    }
    for page in &index.trash {
        body = body.child(trash_row(k, session, page));
    }
    body
}

fn trash_row(k: &Kit, session: &Session, page: &PageInfo) -> El {
    let (restore_id, purge_id) = (page.id.clone(), page.id.clone());
    let key = format!("purge-{}", page.id);
    ui::card(k)
        .key(format!("trashed-{}", page.id))
        .child(
            text(page.title.clone())
                .font(k.ty.ui_medium)
                .color(k.c.text_base),
        )
        .child(ui::small(
            k,
            format!(
                "{} · deleted {}",
                page.path,
                page.deleted_at
                    .as_deref()
                    .map(short_time)
                    .unwrap_or_default()
            ),
        ))
        .child(ui::actions([
            ui::button(k, "Restore", ButtonVariant::Outline, move |s, _| {
                change(
                    s,
                    "POST",
                    format!("/pages/{restore_id}/restore"),
                    None,
                    |_| {},
                )
            }),
            ui::confirm_button(
                k,
                "Delete for good",
                session.memory.confirm.as_ref() == Some(&key),
                {
                    let key = key.clone();
                    move |s| arm(s, key.clone())
                },
                move |s, _| {
                    change(
                        s,
                        "DELETE",
                        format!("/pages/{purge_id}?purge=1"),
                        None,
                        |_| {},
                    )
                },
            ),
        ]))
}

fn page_view(k: &Kit, session: &Session, page: &Page) -> El {
    let m = &session.memory;
    let id = page.id.clone();
    let trash_key = format!("trash-{id}");
    let mut body = col()
        .w_full()
        .max_w(820.0)
        .padding(24.0)
        .gap(12.0)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    text(page.title.clone())
                        .font(k.ty.body_medium)
                        .color(k.c.text_base)
                        .grow(1.0)
                        .shrink(),
                )
                .child(ui::button(k, "Edit", ButtonVariant::Outline, |s, _| {
                    edit_page(s)
                }))
                .child(ui::confirm_button(
                    k,
                    "Move to trash",
                    m.confirm.as_ref() == Some(&trash_key),
                    {
                        let key = trash_key.clone();
                        move |s| arm(s, key.clone())
                    },
                    move |s, _| {
                        change(s, "DELETE", format!("/pages/{id}"), None, |s| {
                            show(s, Show::Trash)
                        })
                    },
                )),
        )
        .child(ui::small(
            k,
            format!(
                "{} · revision {} · {} by {}",
                page.path,
                page.revision,
                short_time(&page.updated_at),
                session.actor_name(page.updated_by)
            ),
        ));
    if !page.summary.is_empty() {
        body = body.child(ui::muted(k, page.summary.clone()));
    }
    body = body.child(ui::divider(k)).child(
        Markdown::new(page.body.clone())
            .selectable(true)
            .build(k)
            .key("body"),
    );

    if !page.backlinks.is_empty() {
        let mut links = col().w_full().gap(4.0).child(ui::heading(k, "Linked from"));
        for link in &page.backlinks {
            let target = link.id.clone();
            links = links.child(
                text(format!("{} ({})", link.title, link.path))
                    .key(format!("backlink-{}", link.id))
                    .font(k.ty.ui)
                    .color(k.c.text_accent)
                    .on_press(move |s: &mut State| show(s, Show::Page(target.clone()))),
            );
        }
        body = body.child(links);
    }

    if !page.changes.is_empty() {
        let mut history = col().w_full().gap(6.0).child(ui::heading(k, "History"));
        for change_entry in page.changes.iter().rev() {
            let mut line = format!(
                "Revision {} · {} · {}",
                change_entry.revision,
                session.actor_name(change_entry.by),
                short_time(&change_entry.at)
            );
            if !change_entry.fields.is_empty() {
                line.push_str(&format!(" · {}", change_entry.fields.join(", ")));
            }
            if let Some(reason) = &change_entry.reason {
                line.push_str(&format!(": {reason}"));
            }
            let mut entry = row()
                .key(format!("rev-{}", change_entry.revision))
                .w_full()
                .gap(8.0)
                .center_y()
                .child(ui::small(k, line).grow(1.0).shrink());
            if change_entry.revision < page.revision {
                let (id, revision) = (page.id.clone(), change_entry.revision);
                entry = entry.child(ui::button(
                    k,
                    "Revert to this",
                    ButtonVariant::Ghost,
                    move |s, _| {
                        change(
                            s,
                            "POST",
                            format!("/pages/{id}/revert"),
                            Some(json!({ "revision": revision })),
                            |_| {},
                        )
                    },
                ));
            }
            history = history.child(entry);
        }
        body = body.child(history);
    }
    body
}

fn editor_view(k: &Kit, editor: &PageEditor) -> El {
    let creating = editor.id.is_none();
    let mut body = col()
        .w_full()
        .max_w(820.0)
        .padding(24.0)
        .gap(14.0)
        .child(ui::title(
            k,
            if creating { "New page" } else { "Edit page" },
        ))
        .child(field_help(
            k,
            "Path",
            "Lowercase words joined by hyphens, in folders: business/profile.",
            input(&editor.path, "Path", "business/profile", |s| {
                s.memory.editor.as_mut().map(|e| &mut e.path)
            })
            .build(k),
        ))
        .child(field(
            k,
            "Title",
            input(&editor.title, "Title", "", |s| {
                s.memory.editor.as_mut().map(|e| &mut e.title)
            })
            .build(k),
        ))
        .child(field_help(
            k,
            "Summary",
            "One line agents read to decide whether to open the page.",
            input(&editor.summary, "Summary", "", |s| {
                s.memory.editor.as_mut().map(|e| &mut e.summary)
            })
            .build(k),
        ))
        .child(field_help(
            k,
            "Body",
            "Markdown. Link to other pages with their path, like [profile](business/profile).",
            area(&editor.body, "Body", "", |s| {
                s.memory.editor.as_mut().map(|e| &mut e.body)
            })
            .auto_grow(10, 30)
            .build(k),
        ));
    if !creating {
        body = body.child(field_help(
            k,
            "Why the change",
            "Optional. Kept in the page's history.",
            input(&editor.reason, "Reason", "", |s| {
                s.memory.editor.as_mut().map(|e| &mut e.reason)
            })
            .build(k),
        ));
    }
    if let Some(error) = &editor.error {
        body = body.child(ui::error(k, error.clone()));
    }
    body.child(ui::actions([
        ui::button_if(
            k,
            if editor.saving {
                "Saving…"
            } else if creating {
                "Add page"
            } else {
                "Save"
            },
            ButtonVariant::Contrast,
            !editor.saving,
            save_page,
        ),
        ui::button(k, "Cancel", ButtonVariant::Ghost, |s, _| {
            if let Some(memory) = mem(s) {
                memory.editor = None;
            }
        }),
    ]))
}
