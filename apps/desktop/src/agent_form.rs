//! Adding a specialist, or changing an agent: name, description, instructions, icon, model and
//! thinking level. Mirrors `AgentDialog.ts`.

use rune::{El, TextEdit, Tx, col, row};
use rune_kit::{ButtonVariant, Kit};
use serde_json::{Value, json};

use crate::State;
use crate::session::{
    Panel, Session, active, close_panel, load_models, open_panel, request, request_or, show_agent,
};
use crate::types::{AGENT_ICONS, ModelRef};
use crate::ui::{self, area, field, field_help, input};

pub struct AgentForm {
    /// The agent being changed; `None` adds a specialist.
    pub editing: Option<u64>,
    pub chief: bool,
    pub name: TextEdit,
    pub description: TextEdit,
    pub instructions: TextEdit,
    pub reason: TextEdit,
    /// `None` for the role's default icon.
    pub icon: Option<String>,
    /// `None` keeps the current model (or the workspace default for a new agent).
    pub model: Option<ModelRef>,
    pub thinking: Option<String>,
    pub saving: bool,
    pub confirm_delete: bool,
    pub error: Option<String>,
}

fn form_in(s: &mut Session) -> Option<&mut AgentForm> {
    match &mut s.panel {
        Some(Panel::Agent(form)) => Some(form),
        _ => None,
    }
}

fn with_form(s: &mut State, f: impl FnOnce(&mut AgentForm)) {
    if let Some(form) = active(s).and_then(form_in) {
        f(form);
    }
}

pub fn open_create(s: &mut State) {
    load_models(s);
    let mut name = TextEdit::new("");
    name.focused = true;
    open_panel(
        s,
        Panel::Agent(Box::new(AgentForm {
            editing: None,
            chief: false,
            name,
            description: TextEdit::new(""),
            instructions: TextEdit::new(""),
            reason: TextEdit::new(""),
            icon: None,
            model: None,
            thinking: None,
            saving: false,
            confirm_delete: false,
            error: None,
        })),
    );
}

pub fn open_edit(s: &mut State, id: u64) {
    load_models(s);
    let Some(session) = active(s) else { return };
    let Some(agent) = session.agent(id).cloned() else {
        return;
    };
    // The agent's own settings come with its conversation, which shows while it's edited.
    let doc = session
        .chat
        .view
        .as_ref()
        .filter(|_| session.chat.agent == Some(id))
        .map(|v| v.doc.clone());
    let doc = doc.unwrap_or_default();
    open_panel(
        s,
        Panel::Agent(Box::new(AgentForm {
            editing: Some(id),
            chief: agent.is_chief(),
            name: TextEdit::new(&agent.name),
            description: TextEdit::new(&agent.description),
            instructions: TextEdit::new(doc.instructions.as_deref().unwrap_or("")),
            reason: TextEdit::new(""),
            icon: agent.icon.clone(),
            model: doc.model.clone(),
            thinking: doc.thinking_level.clone(),
            saving: false,
            confirm_delete: false,
            error: None,
        })),
    );
}

fn save(s: &mut State, _: &mut Tx) {
    let Some(session) = active(s) else { return };
    let Some(form) = form_in(session) else { return };
    let name = form.name.text.trim().to_owned();
    if name.is_empty() {
        form.error = Some("Give the agent a name.".into());
        return;
    }
    form.saving = true;
    form.error = None;
    let mut body = json!({
        "name": name,
        "description": form.description.text.trim(),
        "instructions": form.instructions.text,
        "icon": form.icon,
    });
    if let Some(model) = &form.model {
        body["model"] = json!(model);
    }
    if let Some(thinking) = &form.thinking {
        body["thinkingLevel"] = json!(thinking);
    }
    let editing = form.editing;
    if editing.is_some() && !form.reason.text.trim().is_empty() {
        body["reason"] = json!(form.reason.text.trim());
    }
    request_or(
        s,
        move |api, ws| match editing {
            Some(id) => api.call::<Value>("PATCH", &format!("/w/{ws}/agents/{id}"), Some(body)),
            None => api.call::<Value>("POST", &format!("/w/{ws}/agents"), Some(body)),
        },
        move |s, agent, _| {
            close_panel(s);
            if editing.is_none()
                && let Some(id) = agent.get("id").and_then(Value::as_u64)
            {
                show_agent(s, id);
            }
        },
        |s, error| {
            with_form(s, |form| {
                form.saving = false;
                form.error = Some(error);
            })
        },
    );
}

fn remove(s: &mut State, _: &mut Tx) {
    let Some(id) = active(s).and_then(form_in).and_then(|f| f.editing) else {
        return;
    };
    request(
        s,
        move |api, ws| api.call::<Value>("DELETE", &format!("/w/{ws}/agents/{id}"), None),
        |s, _, _| close_panel(s),
    );
}

pub fn view(k: &Kit, session: &Session, form: &AgentForm, layer: &mut Vec<El>) {
    let title = match form.editing {
        Some(_) => format!("Edit {}", form.name.text.trim()),
        None => "New agent".into(),
    };
    let mut body = col().w_full().gap(14.0);
    body = body
        .child(field(
            k,
            "Name",
            input(&form.name, "Name", "Researcher", |s| {
                form_of(s).map(|f| &mut f.name)
            })
            .build(k),
        ))
        .child(field_help(
            k,
            "Description",
            "Teammates read this to decide what to send this agent.",
            input(
                &form.description,
                "Description",
                "Finds and summarises sources",
                |s| form_of(s).map(|f| &mut f.description),
            )
            .build(k),
        ))
        .child(field(
            k,
            "Instructions",
            area(
                &form.instructions,
                "Instructions",
                "How this agent works, what it cares about…",
                |s| form_of(s).map(|f| &mut f.instructions),
            )
            .auto_grow(4, 12)
            .build(k),
        ));

    // Icon.
    let mut icons = vec!["Default".to_owned()];
    icons.extend(AGENT_ICONS.iter().map(|i| i.to_string()));
    let current_icon = form
        .icon
        .as_ref()
        .and_then(|i| icons.iter().position(|x| x == i))
        .unwrap_or(0);
    let icon_select = ui::select(
        k,
        session,
        layer,
        "agent-icon",
        &icons,
        Some(current_icon),
        |s, i| {
            with_form(s, |f| {
                f.icon = (i > 0).then(|| AGENT_ICONS[i - 1].to_owned())
            })
        },
    );

    // Model and thinking level.
    let (model_select, thinking_select) = match &session.models {
        None => (ui::muted(k, "Loading models…"), ui::muted(k, "")),
        Some(catalog) => {
            let models: Vec<_> = catalog.models.iter().filter(|m| m.available).collect();
            let mut labels = vec![if form.editing.is_some() {
                "Keep current".to_owned()
            } else {
                "Workspace default".to_owned()
            }];
            labels.extend(models.iter().map(|m| m.name.clone()));
            let current = form
                .model
                .as_ref()
                .and_then(|r| {
                    models
                        .iter()
                        .position(|m| m.provider == r.provider && m.model_id == r.model_id)
                })
                .map_or(0, |i| i + 1);
            let refs: Vec<ModelRef> = models
                .iter()
                .map(|m| ModelRef {
                    provider: m.provider.clone(),
                    model_id: m.model_id.clone(),
                })
                .collect();
            let model_select = ui::select(
                k,
                session,
                layer,
                "agent-model",
                &labels,
                Some(current),
                move |s, i| {
                    let picked = (i > 0).then(|| refs[i - 1].clone());
                    with_form(s, |f| {
                        f.model = picked;
                        f.thinking = None;
                    })
                },
            );
            // The levels of the chosen model, else of the default one.
            let chosen = form
                .model
                .as_ref()
                .or(catalog.default.as_ref().map(|d| &d.model))
                .and_then(|r| {
                    catalog
                        .models
                        .iter()
                        .find(|m| m.provider == r.provider && m.model_id == r.model_id)
                });
            let levels: Vec<String> = chosen
                .map(|m| m.thinking_levels.clone())
                .unwrap_or_default();
            let thinking_select = if levels.is_empty() {
                ui::small(k, "This model doesn't think.")
            } else {
                let mut options = vec!["Model default".to_owned()];
                options.extend(levels.iter().cloned());
                let current = form
                    .thinking
                    .as_ref()
                    .and_then(|t| levels.iter().position(|l| l == t))
                    .map_or(0, |i| i + 1);
                ui::select(
                    k,
                    session,
                    layer,
                    "agent-thinking",
                    &options,
                    Some(current),
                    move |s, i| {
                        let picked = (i > 0).then(|| levels[i - 1].clone());
                        with_form(s, |f| f.thinking = picked)
                    },
                )
            };
            (model_select, thinking_select)
        }
    };
    body = body.child(
        row()
            .w_full()
            .gap(12.0)
            .child(
                col()
                    .grow(1.0)
                    .shrink()
                    .child(field(k, "Icon", icon_select)),
            )
            .child(
                col()
                    .grow(1.0)
                    .shrink()
                    .child(field(k, "Model", model_select)),
            )
            .child(
                col()
                    .grow(1.0)
                    .shrink()
                    .child(field(k, "Thinking", thinking_select)),
            ),
    );

    if form.editing.is_some() {
        body = body.child(field_help(
            k,
            "Why the change",
            "Optional. Kept in the agent's history.",
            input(&form.reason, "Reason", "", |s| {
                form_of(s).map(|f| &mut f.reason)
            })
            .build(k),
        ));
    }
    if let Some(error) = &form.error {
        body = body.child(ui::error(k, error.clone()));
    }

    let mut buttons = row().w_full().gap(8.0).center_y();
    if form.editing.is_some() && !form.chief {
        buttons = buttons.child(ui::confirm_button(
            k,
            "Remove agent",
            form.confirm_delete,
            |s| with_form(s, |f| f.confirm_delete = true),
            remove,
        ));
    }
    buttons = buttons
        .child(col().grow(1.0))
        .child(ui::button(k, "Cancel", ButtonVariant::Ghost, |s, _| {
            close_panel(s)
        }))
        .child(ui::button_if(
            k,
            if form.saving {
                "Saving…"
            } else if form.editing.is_some() {
                "Save"
            } else {
                "Add agent"
            },
            ButtonVariant::Contrast,
            !form.saving,
            save,
        ));
    body = body.child(buttons);

    ui::dialog(k, layer, "agent-dialog", title, None, 640.0, body);
}

fn form_of(s: &mut Session) -> Option<&mut AgentForm> {
    form_in(s)
}
