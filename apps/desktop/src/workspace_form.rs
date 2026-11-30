//! Adding a workspace, or renaming or removing one. Mirrors `WorkspaceDialog.ts`.

use rune::{El, TextEdit, Tx, col, row};
use rune_kit::{ButtonVariant, Kit};
use serde_json::{Value, json};

use crate::session::{
    Panel, Session, active, close_panel, open_panel, reload_workspaces, request_or,
};
use crate::ui::{self, field_help, input};
use crate::{State, api::Workspace};

pub struct WorkspaceForm {
    /// The workspace being changed; `None` adds one.
    pub editing: Option<String>,
    pub name: TextEdit,
    pub saving: bool,
    pub confirm_delete: bool,
    pub error: Option<String>,
}

fn form_in(s: &mut Session) -> Option<&mut WorkspaceForm> {
    match &mut s.panel {
        Some(Panel::Workspace(form)) => Some(form),
        _ => None,
    }
}

fn failed(s: &mut State, error: String) {
    if let Some(form) = active(s).and_then(form_in) {
        form.saving = false;
        form.error = Some(error);
    }
}

pub fn open(s: &mut State, editing: Option<String>) {
    let Some(session) = active(s) else { return };
    let name = editing
        .as_ref()
        .and_then(|id| session.workspaces.iter().find(|w| &w.id == id))
        .map_or(String::new(), |w| w.name.clone());
    let mut name = TextEdit::new(&name);
    name.focused = true;
    open_panel(
        s,
        Panel::Workspace(Box::new(WorkspaceForm {
            editing,
            name,
            saving: false,
            confirm_delete: false,
            error: None,
        })),
    );
}

fn save(s: &mut State, _: &mut Tx) {
    let Some(form) = active(s).and_then(form_in) else {
        return;
    };
    form.saving = true;
    form.error = None;
    let body = json!({ "name": form.name.text.trim() });
    let editing = form.editing.clone();
    request_or(
        s,
        move |api, _| match &editing {
            Some(id) => api.call::<Workspace>("PATCH", &format!("/workspaces/{id}"), Some(body)),
            None => api.call::<Workspace>("POST", "/workspaces", Some(body)),
        },
        |s, workspace, _| {
            close_panel(s);
            reload_workspaces(s, Some(workspace.id));
        },
        failed,
    );
}

fn remove(s: &mut State, _: &mut Tx) {
    let Some(id) = active(s).and_then(form_in).and_then(|f| f.editing.clone()) else {
        return;
    };
    request_or(
        s,
        move |api, _| api.call::<Value>("DELETE", &format!("/workspaces/{id}"), None),
        |s, _, _| {
            close_panel(s);
            reload_workspaces(s, None);
        },
        failed,
    );
}

pub fn view(k: &Kit, session: &Session, form: &WorkspaceForm, layer: &mut Vec<El>) {
    let editing = form.editing.is_some();
    let mut body = col().w_full().gap(14.0).child(field_help(
        k,
        "Name",
        "Each workspace is a separate team, with its own agents, memory, tasks, skills and connectors.",
        input(&form.name, "Workspace name", "Side project", |s| form_in(s).map(|f| &mut f.name))
            .on_submit(save)
            .build(k),
    ));
    if let Some(error) = &form.error {
        body = body.child(ui::error(k, error.clone()));
    }
    let mut buttons = row().w_full().gap(8.0).center_y();
    if editing && session.workspaces.len() > 1 {
        buttons = buttons.child(ui::confirm_button(
            k,
            "Remove workspace",
            form.confirm_delete,
            |s| {
                if let Some(form) = active(s).and_then(form_in) {
                    form.confirm_delete = true;
                }
            },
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
            if editing { "Save" } else { "Add workspace" },
            ButtonVariant::Contrast,
            !form.saving && !form.name.text.trim().is_empty(),
            save,
        ));
    if form.confirm_delete {
        body = body.child(ui::error(
            k,
            "Removing it stops its agents and deletes everything in it: conversations, memory, tasks, skills and connectors.",
        ));
    }
    body = body.child(buttons);
    ui::dialog(
        k,
        layer,
        "workspace-dialog",
        if editing {
            "Workspace settings"
        } else {
            "New workspace"
        },
        None,
        480.0,
        body,
    );
}
