//! Skills: the workspace's, which every agent can use, or one agent's own. A skill is a folder
//! with a `SKILL.md` and the text files it points to. Mirrors `SkillsPanel.ts`.

use std::path::{Path, PathBuf};

use rune::{El, FileDialogOptions, FileDialogResult, Tx, col, row, text};
use rune_kit::{ButtonVariant, Kit, Markdown};
use serde_json::{Value, json};

use crate::State;
use crate::session::{Panel, Session, active, active_ref, request, request_or};
use crate::types::{Skill, SkillSummary};
use crate::ui;

/// The largest folder the app uploads; the server has its own limit.
const MAX_FOLDER_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    /// The workspace's skills, for every agent.
    Person,
    Agent(u64),
}

pub struct SkillsPanel {
    agent_id: u64,
    scope: Scope,
    pub list: Option<Vec<SkillSummary>>,
    pub open: Option<Skill>,
    pub installing: bool,
    pub confirm: Option<String>,
    pub error: Option<String>,
}

impl SkillsPanel {
    pub fn agent(id: u64) -> Self {
        Self {
            agent_id: id,
            scope: Scope::Agent(id),
            list: None,
            open: None,
            installing: false,
            confirm: None,
            error: None,
        }
    }
}

fn switch_scope(s: &mut State, scope: Scope) {
    if let Some(panel) = panel_of(s).filter(|p| !p.installing && p.scope != scope) {
        *panel = SkillsPanel {
            scope,
            ..SkillsPanel::agent(panel.agent_id)
        };
        refresh(s);
    }
}

fn panel_of(s: &mut State) -> Option<&mut SkillsPanel> {
    match active(s).and_then(|session| session.panel.as_mut()) {
        Some(Panel::Skills(panel)) => Some(panel),
        _ => None,
    }
}

fn base(ws: &str, scope: Scope) -> String {
    match scope {
        Scope::Person => format!("/w/{ws}/skills"),
        Scope::Agent(id) => format!("/w/{ws}/agents/{id}/skills"),
    }
}

fn scope(s: &State) -> Option<Scope> {
    match active_ref(s).and_then(|session| session.panel.as_ref()) {
        Some(Panel::Skills(panel)) => Some(panel.scope),
        _ => None,
    }
}

pub fn refresh(s: &mut State) {
    let Some(scope) = scope(s) else { return };
    request(
        s,
        move |api, ws| api.call::<Vec<SkillSummary>>("GET", &base(ws, scope), None),
        move |s, list, _| {
            if let Some(panel) = panel_of(s).filter(|p| p.scope == scope) {
                panel.list = Some(list);
            }
        },
    );
}

fn open(s: &mut State, name: String) {
    let Some(scope) = scope(s) else { return };
    request(
        s,
        move |api, ws| api.call::<Skill>("GET", &format!("{}/{name}", base(ws, scope)), None),
        move |s, skill, _| {
            if let Some(panel) = panel_of(s).filter(|p| p.scope == scope) {
                panel.open = Some(skill);
            }
        },
    );
}

fn remove(s: &mut State, name: String) {
    let Some(scope) = scope(s) else { return };
    request(
        s,
        move |api, ws| api.call::<Value>("DELETE", &format!("{}/{name}", base(ws, scope)), None),
        move |s, _, _| {
            if let Some(panel) = panel_of(s).filter(|p| p.scope == scope) {
                panel.open = None;
                panel.confirm = None;
                refresh(s);
            }
        },
    );
}

/// What to upload: a folder's text files, or a zip archive's bytes.
enum Upload {
    Folder(PathBuf),
    Zip(PathBuf),
}

fn install(s: &mut State, upload: Upload) {
    let Some(scope) = scope(s) else { return };
    if let Some(panel) = panel_of(s) {
        panel.installing = true;
        panel.error = None;
    }
    request_or(
        s,
        move |api, ws| match upload {
            Upload::Folder(dir) => {
                let files = read_folder(&dir).map_err(crate::api::ApiError::Network)?;
                api.call::<Value>("POST", &base(ws, scope), Some(json!({ "files": files })))
            }
            Upload::Zip(path) => {
                let bytes = std::fs::read(&path)
                    .map_err(|e| crate::api::ApiError::Network(e.to_string()))?;
                api.upload::<Value>(&base(ws, scope), "application/zip", bytes)
            }
        },
        move |s, _, _| {
            if let Some(panel) = panel_of(s).filter(|p| p.scope == scope) {
                panel.installing = false;
                refresh(s);
            }
        },
        move |s, error| {
            if let Some(panel) = panel_of(s).filter(|p| p.scope == scope) {
                panel.installing = false;
                panel.error = Some(error);
            }
        },
    );
}

/// A skill folder's text files by their path inside it, skipping hidden files and folders.
fn read_folder(dir: &Path) -> Result<serde_json::Map<String, Value>, String> {
    let mut files = serde_json::Map::new();
    let mut total = 0u64;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(folder) = stack.pop() {
        let entries = std::fs::read_dir(&folder)
            .map_err(|e| format!("Can't read {}: {e}", folder.display()))?;
        for entry in entries.flatten() {
            let path = entry.path();
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                stack.push(path);
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            total += entry.metadata().map(|m| m.len()).unwrap_or(0);
            if total > MAX_FOLDER_BYTES {
                return Err("That folder is too large for a skill.".into());
            }
            let Ok(content) = std::fs::read_to_string(&path) else {
                continue;
            };
            let relative = path.strip_prefix(dir).unwrap_or(&path);
            let key = relative
                .components()
                .map(|c| c.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            files.insert(key, Value::String(content));
        }
    }
    if !files.contains_key("SKILL.md") {
        return Err("A skill folder needs a SKILL.md at its top.".into());
    }
    Ok(files)
}

fn pick_upload(s: &mut State, tx: &mut Tx, zip: bool) {
    let Some(panel) = panel_of(s) else { return };
    let scope = panel.scope;
    panel.installing = true;
    panel.error = None;
    let Some(workspace) = active_ref(s).map(|p| p.workspace.clone()) else {
        return;
    };
    let done = move |s: &mut State, result: FileDialogResult, _: &mut Tx| {
        if !active_ref(s).is_some_and(|p| p.workspace == workspace) {
            return;
        }
        let Some(panel) = panel_of(s).filter(|p| p.scope == scope && p.installing) else {
            return;
        };
        panel.installing = false;
        match result {
            Ok(Some(path)) => install(
                s,
                if zip {
                    Upload::Zip(path)
                } else {
                    Upload::Folder(path)
                },
            ),
            Ok(None) => {}
            Err(e) => panel.error = Some(e.to_string()),
        }
    };
    if zip {
        let options = FileDialogOptions {
            title: "Install a skill archive".into(),
            ..Default::default()
        }
        .filter("Zip archive", &["zip"]);
        tx.open_file(options, done);
    } else {
        tx.open_folder(
            FileDialogOptions {
                title: "Install a skill folder".into(),
                ..Default::default()
            },
            done,
        );
    }
}

pub fn view(k: &Kit, session: &Session, panel: &SkillsPanel, layer: &mut Vec<El>) {
    let title = format!("{}'s skills", session.agent_name(panel.agent_id));
    let description = match panel.scope {
        Scope::Person => "Every agent in this workspace can use these.",
        Scope::Agent(_) => "Only this agent can use these.",
    };
    let tabs = [
        ("Agent", Scope::Agent(panel.agent_id)),
        ("Workspace", Scope::Person),
    ]
    .map(|(label, scope)| {
        let current = panel.scope == scope;
        ui::button_if(
            k,
            label,
            if current {
                ButtonVariant::Contrast
            } else {
                ButtonVariant::Ghost
            },
            !panel.installing,
            move |s, _| switch_scope(s, scope),
        )
    });
    let mut body = col()
        .w_full()
        .gap(12.0)
        .child(ui::actions(tabs))
        .child(ui::small(k, description));
    body = body.child(ui::actions([
        ui::button_if(
            k,
            "Install folder…",
            ButtonVariant::Contrast,
            !panel.installing,
            |s, tx| pick_upload(s, tx, false),
        ),
        ui::button_if(
            k,
            "Install .zip…",
            ButtonVariant::Outline,
            !panel.installing,
            |s, tx| pick_upload(s, tx, true),
        ),
    ]));
    if panel.installing {
        body = body.child(ui::muted(k, "Installing…"));
    }
    if let Some(error) = &panel.error {
        body = body.child(ui::error(k, error.clone()));
    }

    if let Some(skill) = &panel.open {
        let mut card = ui::card(k)
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .center_y()
                    .child(
                        text(skill.name.clone())
                            .font(k.ty.ui_medium)
                            .color(k.c.text_base)
                            .grow(1.0),
                    )
                    .child(ui::button(k, "Back", ButtonVariant::Ghost, |s, _| {
                        if let Some(panel) = panel_of(s) {
                            panel.open = None;
                        }
                    })),
            )
            .child(ui::small(k, skill.description.clone()));
        if let Some(main) = skill.content.get("SKILL.md") {
            card = card.child(
                Markdown::new(main.clone())
                    .selectable(true)
                    .build(k)
                    .key("skill-md"),
            );
        }
        for (path, content) in skill
            .content
            .iter()
            .filter(|(p, _)| p.as_str() != "SKILL.md")
        {
            card = card
                .child(ui::heading(k, path.clone()))
                .child(ui::mono(k, content.clone()));
        }
        body = body.child(card);
    } else {
        match &panel.list {
            None => body = body.child(ui::muted(k, "Loading…")),
            Some(list) if list.is_empty() => {
                body = body.child(ui::muted(
                    k,
                    "No skills yet. Install a folder with a SKILL.md, or a zip of one.",
                ))
            }
            Some(list) => {
                for skill in list {
                    let (open_name, remove_name) = (skill.name.clone(), skill.name.clone());
                    let key = format!("remove-{}", skill.name);
                    let files = if skill.files.is_empty() {
                        String::new()
                    } else {
                        format!(" · {} more files", skill.files.len())
                    };
                    body = body.child(
                        ui::card(k)
                            .key(format!("skill-{}", skill.name))
                            .child(
                                text(skill.name.clone())
                                    .font(k.ty.ui_medium)
                                    .color(k.c.text_base),
                            )
                            .child(ui::small(k, format!("{}{files}", skill.description)))
                            .child(ui::actions([
                                ui::button(k, "View", ButtonVariant::Ghost, move |s, _| {
                                    open(s, open_name.clone())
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
                                    move |s, _| remove(s, remove_name.clone()),
                                ),
                            ])),
                    );
                }
            }
        }
    }
    ui::dialog(k, layer, "skills-dialog", title, None, 680.0, body);
}
