//! Connectors: outside services the person adds and grants to agents. An MCP server, an HTTP API
//! under one base URL, or an inbound URL that delivers messages to one agent. Mirrors
//! `ConnectorsPanel.ts`.

use std::collections::BTreeMap;

use rune::{El, TextEdit, Tx, col, row, text};
use rune_kit::{ButtonVariant, Kit};
use serde_json::{Value, json};

use crate::State;
use crate::session::{Panel, Session, active, request, request_or};
use crate::types::{Connector, ConnectorConfig, Connectors};
use crate::ui::{self, area, field, field_help, input};

const KINDS: [(&str, &str); 3] = [
    ("mcp", "MCP server"),
    ("api", "HTTP API"),
    ("inbound", "Inbound messages"),
];
const AUTHS: [(&str, &str); 3] = [
    ("oauth", "Sign in (OAuth)"),
    ("headers", "Secret headers"),
    ("none", "No auth"),
];
const ACCESS: [&str; 3] = ["No access", "Read", "Read and write"];

#[derive(Default)]
pub struct ConnectorsPanel {
    pub data: Option<Connectors>,
    pub form: Option<ConnectorForm>,
    pub confirm: Option<String>,
    pub error: Option<String>,
}

pub struct ConnectorForm {
    /// The connector being changed; `None` adds one.
    pub editing: Option<String>,
    /// A preset's settings are fixed; only its name and headers change.
    pub preset: bool,
    pub kind: &'static str,
    pub name: TextEdit,
    pub url: TextEdit,
    pub auth: &'static str,
    pub client_id: TextEdit,
    pub base_url: TextEdit,
    pub agent: Option<u64>,
    pub instructions: TextEdit,
    /// `Name: value` per line. Values never come back from the server, so editing sets them anew.
    pub headers: TextEdit,
    pub saving: bool,
    pub error: Option<String>,
}

fn panel_mut(session: &mut Session) -> Option<&mut ConnectorsPanel> {
    match &mut session.panel {
        Some(Panel::Connectors(panel)) => Some(panel),
        _ => None,
    }
}

fn panel_of(s: &mut State) -> Option<&mut ConnectorsPanel> {
    active(s).and_then(panel_mut)
}

fn form_of(s: &mut Session) -> Option<&mut ConnectorForm> {
    panel_mut(s).and_then(|p| p.form.as_mut())
}

fn with_form(s: &mut State, f: impl FnOnce(&mut ConnectorForm)) {
    if let Some(form) = panel_of(s).and_then(|p| p.form.as_mut()) {
        f(form);
    }
}

pub fn refresh(s: &mut State) {
    request(
        s,
        |api, ws| api.call::<Connectors>("GET", &format!("/w/{ws}/connectors"), None),
        |s, data, _| {
            if let Some(panel) = panel_of(s) {
                panel.data = Some(data);
            }
        },
    );
}

/// A change to one connector; the panel refetches after it.
fn act(s: &mut State, method: &'static str, path: String, body: Option<Value>) {
    request_or(
        s,
        move |api, ws| api.call::<Value>(method, &format!("/w/{ws}/connectors{path}"), body),
        |s, answer, tx| {
            if let Some(panel) = panel_of(s) {
                panel.confirm = None;
                panel.error = None;
            }
            // Connecting an OAuth server answers with the page to sign in on.
            if let Some(url) = answer
                .pointer("/status/authorizationUrl")
                .and_then(Value::as_str)
            {
                let _ = tx.open_url(url);
            }
            refresh(s);
        },
        |s, error| {
            if let Some(panel) = panel_of(s) {
                panel.error = Some(error);
            }
        },
    );
}

fn add_preset(s: &mut State, preset: String) {
    act(s, "POST", String::new(), Some(json!({ "preset": preset })));
}

fn start_form(s: &mut State, connector: Option<&Connector>) {
    let Some(session) = active(s) else { return };
    let chief = session.agents.iter().find(|a| a.is_chief()).map(|a| a.id);
    let Some(panel) = panel_mut(session) else {
        return;
    };
    let config = connector.map(|c| c.config.clone()).unwrap_or_default();
    let kind = connector.map_or("mcp", |c| {
        KINDS
            .iter()
            .find(|(k, _)| *k == c.kind)
            .map_or("mcp", |(k, _)| k)
    });
    let auth = AUTHS
        .iter()
        .find(|(a, _)| Some(*a) == config.auth.as_deref())
        .map_or("oauth", |(a, _)| a);
    let mut name = TextEdit::new(connector.map_or("", |c| c.name.as_str()));
    name.focused = true;
    panel.confirm = None;
    panel.form = Some(ConnectorForm {
        editing: connector.map(|c| c.id.clone()),
        preset: connector.is_some_and(|c| c.preset.is_some()),
        kind,
        name,
        url: TextEdit::new(config.url.as_deref().unwrap_or("")),
        auth,
        client_id: TextEdit::new(config.client_id.as_deref().unwrap_or("")),
        base_url: TextEdit::new(config.base_url.as_deref().unwrap_or("")),
        agent: config.agent_id.or(chief),
        instructions: TextEdit::new(config.instructions.as_deref().unwrap_or("")),
        headers: TextEdit::new(""),
        saving: false,
        error: None,
    });
}

/// `Name: value` lines into a map; blank lines are skipped.
fn parse_headers(raw: &str) -> Result<BTreeMap<String, String>, String> {
    let mut headers = BTreeMap::new();
    for line in raw.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let Some((name, value)) = line.split_once(':') else {
            return Err(format!("“{line}” isn't a header: write it as Name: value."));
        };
        headers.insert(name.trim().to_owned(), value.trim().to_owned());
    }
    Ok(headers)
}

fn save(s: &mut State, _: &mut Tx) {
    let Some(form) = panel_of(s).and_then(|p| p.form.as_mut()) else {
        return;
    };
    let headers = match parse_headers(&form.headers.text) {
        Ok(headers) => headers,
        Err(error) => {
            form.error = Some(error);
            return;
        }
    };
    let text = |edit: &TextEdit| Some(edit.text.trim().to_owned()).filter(|t| !t.is_empty());
    let config = match form.kind {
        "mcp" => ConnectorConfig {
            url: text(&form.url),
            auth: Some(form.auth.to_owned()),
            client_id: text(&form.client_id),
            instructions: text(&form.instructions),
            ..Default::default()
        },
        "api" => ConnectorConfig {
            base_url: text(&form.base_url),
            instructions: text(&form.instructions),
            ..Default::default()
        },
        _ => ConnectorConfig {
            agent_id: form.agent,
            ..Default::default()
        },
    };
    let mut body = json!({ "name": form.name.text.trim() });
    if !form.preset {
        body["config"] = json!(config);
    }
    if !headers.is_empty() {
        body["headers"] = json!(headers);
    }
    let editing = form.editing.clone();
    if editing.is_none() {
        body["kind"] = json!(form.kind);
    }
    form.saving = true;
    form.error = None;
    request_or(
        s,
        move |api, ws| match &editing {
            Some(id) => api.call::<Value>("PATCH", &format!("/w/{ws}/connectors/{id}"), Some(body)),
            None => api.call::<Value>("POST", &format!("/w/{ws}/connectors"), Some(body)),
        },
        |s, _, _| {
            if let Some(panel) = panel_of(s) {
                panel.form = None;
            }
            refresh(s);
        },
        |s, error| {
            with_form(s, |form| {
                form.saving = false;
                form.error = Some(error);
            })
        },
    );
}

/// Sets one agent's access to a connector, keeping the others'.
fn grant(s: &mut State, connector: &Connector, agent: u64, access: Option<&'static str>) {
    let mut grants: BTreeMap<String, Value> = connector
        .grants
        .iter()
        .map(|(id, a)| (id.clone(), Value::String(a.clone())))
        .collect();
    match access {
        Some(access) => grants.insert(agent.to_string(), Value::String(access.into())),
        None => grants.remove(&agent.to_string()),
    };
    act(
        s,
        "PATCH",
        format!("/{}", connector.id),
        Some(json!({ "grants": grants })),
    );
}

// ── View ──────────────────────────────────────────────────────────────────────────────────

pub fn view(k: &Kit, session: &Session, panel: &ConnectorsPanel, layer: &mut Vec<El>) {
    let mut body = col().w_full().gap(12.0);
    if let Some(error) = &panel.error {
        body = body.child(ui::error(k, error.clone()));
    }
    if let Some(form) = &panel.form {
        body = body.child(form_view(k, session, form, layer));
    } else {
        match &panel.data {
            None => body = body.child(ui::muted(k, "Loading…")),
            Some(data) => {
                body = body.child(ui::actions([ui::button(
                    k,
                    "Add custom…",
                    ButtonVariant::Contrast,
                    |s, _| start_form(s, None),
                )]));
                if data.connectors.is_empty() {
                    body = body.child(ui::muted(
                        k,
                        "No connectors yet. Add one below, then give agents access.",
                    ));
                }
                for connector in &data.connectors {
                    body = body.child(connector_view(k, session, panel, connector, layer));
                }
                let used: Vec<&str> = data
                    .connectors
                    .iter()
                    .filter_map(|c| c.preset.as_deref())
                    .collect();
                let presets: Vec<_> = data
                    .presets
                    .iter()
                    .filter(|p| !used.contains(&p.id.as_str()))
                    .collect();
                if !presets.is_empty() {
                    body = body.child(ui::heading(k, "Ready to add").pt(8.0));
                    for preset in presets {
                        let id = preset.id.clone();
                        let mut card = ui::card(k)
                            .key(format!("preset-{}", preset.id))
                            .child(
                                row()
                                    .w_full()
                                    .gap(8.0)
                                    .center_y()
                                    .child(
                                        text(preset.name.clone())
                                            .font(k.ty.ui_medium)
                                            .color(k.c.text_base)
                                            .grow(1.0),
                                    )
                                    .child(ui::button(
                                        k,
                                        "Add",
                                        ButtonVariant::Outline,
                                        move |s, _| add_preset(s, id.clone()),
                                    )),
                            )
                            .child(ui::small(k, preset.description.clone()));
                        if let Some(setup) = &preset.setup {
                            card = card.child(ui::small(k, setup.clone()));
                        }
                        body = body.child(card);
                    }
                }
            }
        }
    }
    ui::dialog(
        k,
        layer,
        "connectors-dialog",
        format!("{} connectors", session.workspace_name()),
        Some("Outside services agents can use. Each agent gets only the access you give it."),
        760.0,
        body,
    );
}

fn state_line(connector: &Connector) -> String {
    let status = &connector.status;
    let mut line = match status.state.as_str() {
        "ready" => "Ready".to_owned(),
        "unconfigured" => "Needs setting up".to_owned(),
        "disconnected" => "Not connected".to_owned(),
        "authorizing" => "Waiting for sign-in".to_owned(),
        "connecting" => "Connecting…".to_owned(),
        "connected" => "Connected".to_owned(),
        "error" => "Error".to_owned(),
        other => other.to_owned(),
    };
    if let Some(tools) = &status.tools {
        line.push_str(&format!(
            " · {} read and {} write tools",
            tools.read, tools.write
        ));
    }
    if let Some(error) = &status.error {
        line.push_str(&format!(": {error}"));
    }
    line
}

fn connector_view(
    k: &Kit,
    session: &Session,
    panel: &ConnectorsPanel,
    connector: &Connector,
    layer: &mut Vec<El>,
) -> El {
    let id = connector.id.clone();
    let kind = KINDS
        .iter()
        .find(|(k, _)| *k == connector.kind)
        .map_or(connector.kind.as_str(), |(_, l)| l);
    let ink = match connector.status.state.as_str() {
        "connected" | "ready" => k.c.success.fg,
        "error" => k.c.danger.fg,
        _ => k.c.text_muted,
    };
    let mut card = ui::card(k)
        .key(format!("connector-{id}"))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    text(connector.name.clone())
                        .font(k.ty.ui_medium)
                        .color(k.c.text_base)
                        .grow(1.0)
                        .shrink(),
                )
                .child(ui::small(k, kind.to_owned())),
        )
        .child(text(state_line(connector)).font(k.ty.small).color(ink));
    if !connector.headers.is_empty() {
        card = card.child(ui::small(
            k,
            format!("Headers set: {}", connector.headers.join(", ")),
        ));
    }
    if let Some(url) = &connector.inbound_url {
        let copy = url.clone();
        card = card
            .child(ui::small(
                k,
                "Post messages to this URL; keep it secret, it's the only credential:",
            ))
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .center_y()
                    .child(
                        text(url.clone())
                            .font(k.ty.mono)
                            .color(k.c.text_base)
                            .selectable(true)
                            .grow(1.0)
                            .shrink(),
                    )
                    .child(ui::button(k, "Copy", ButtonVariant::Ghost, move |_, tx| {
                        tx.copy(copy.clone())
                    })),
            );
        if let Some(agent) = connector.config.agent_id {
            card = card.child(ui::small(
                k,
                format!("Delivers to {}", session.agent_name(agent)),
            ));
        }
    }

    // Who may use it.
    if connector.kind != "inbound" && !session.agents.is_empty() {
        let mut grants = col().w_full().gap(6.0).child(ui::heading(k, "Access"));
        let options: Vec<String> = ACCESS.iter().map(|a| a.to_string()).collect();
        for agent in &session.agents {
            let current = match connector
                .grants
                .get(&agent.id.to_string())
                .map(String::as_str)
            {
                Some("write") => 2,
                Some("read") => 1,
                _ => 0,
            };
            let (target, agent_id) = (connector.clone(), agent.id);
            let picker = ui::select(
                k,
                session,
                layer,
                &format!("grant-{id}-{}", agent.id),
                &options,
                Some(current),
                move |s, i| grant(s, &target, agent_id, [None, Some("read"), Some("write")][i]),
            );
            grants = grants.child(
                row()
                    .key(format!("grant-row-{}", agent.id))
                    .w_full()
                    .gap(12.0)
                    .center_y()
                    .child(
                        text(agent.name.clone())
                            .font(k.ty.ui)
                            .color(k.c.text_base)
                            .grow(1.0)
                            .shrink(),
                    )
                    .child(col().w(200.0).child(picker)),
            );
        }
        card = card.child(grants);
    }

    let mut buttons = Vec::new();
    if connector.kind == "mcp" {
        let (connect_id, disconnect_id) = (id.clone(), id.clone());
        if matches!(connector.status.state.as_str(), "connected" | "connecting") {
            buttons.push(ui::button(
                k,
                "Disconnect",
                ButtonVariant::Outline,
                move |s, _| act(s, "POST", format!("/{disconnect_id}/disconnect"), None),
            ));
        } else {
            buttons.push(ui::button(
                k,
                "Connect",
                ButtonVariant::Contrast,
                move |s, _| act(s, "POST", format!("/{connect_id}/connect"), None),
            ));
        }
        if let Some(url) = connector.status.authorization_url.clone() {
            buttons.push(ui::button(
                k,
                "Open sign-in",
                ButtonVariant::Outline,
                move |_, tx| {
                    let _ = tx.open_url(&url);
                },
            ));
        }
    }
    let edit = connector.clone();
    buttons.push(ui::button(k, "Edit", ButtonVariant::Ghost, move |s, _| {
        start_form(s, Some(&edit))
    }));
    let key = format!("remove-{id}");
    buttons.push(ui::confirm_button(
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
        move |s, _| act(s, "DELETE", format!("/{id}"), None),
    ));
    card.child(ui::actions(buttons))
}

fn form_view(k: &Kit, session: &Session, form: &ConnectorForm, layer: &mut Vec<El>) -> El {
    let creating = form.editing.is_none();
    let mut body = col().w_full().gap(14.0).child(ui::title(
        k,
        if creating {
            "Add a connector"
        } else {
            "Edit connector"
        },
    ));
    if creating {
        let labels: Vec<String> = KINDS.iter().map(|(_, l)| l.to_string()).collect();
        let current = KINDS.iter().position(|(k, _)| *k == form.kind);
        body = body.child(field(
            k,
            "Kind",
            ui::select(
                k,
                session,
                layer,
                "connector-kind",
                &labels,
                current,
                |s, i| with_form(s, |f| f.kind = KINDS[i].0),
            ),
        ));
    }
    body = body.child(field(
        k,
        "Name",
        input(&form.name, "Name", "Linear", |s| {
            form_of(s).map(|f| &mut f.name)
        })
        .build(k),
    ));
    if form.preset {
        body = body.child(ui::small(
            k,
            "A preset's settings are fixed; you can rename it and set its headers.",
        ));
    } else {
        match form.kind {
            "mcp" => {
                let labels: Vec<String> = AUTHS.iter().map(|(_, l)| l.to_string()).collect();
                let current = AUTHS.iter().position(|(a, _)| *a == form.auth);
                body = body
                    .child(field(
                        k,
                        "Server URL",
                        input(
                            &form.url,
                            "Server URL",
                            "https://mcp.example.com/mcp",
                            |s| form_of(s).map(|f| &mut f.url),
                        )
                        .build(k),
                    ))
                    .child(field(
                        k,
                        "Authentication",
                        ui::select(
                            k,
                            session,
                            layer,
                            "connector-auth",
                            &labels,
                            current,
                            |s, i| with_form(s, |f| f.auth = AUTHS[i].0),
                        ),
                    ));
                if form.auth == "oauth" {
                    body = body.child(field_help(
                        k,
                        "Client ID",
                        "Optional: only for servers that don't register clients themselves.",
                        input(&form.client_id, "Client ID", "", |s| {
                            form_of(s).map(|f| &mut f.client_id)
                        })
                        .build(k),
                    ));
                }
            }
            "api" => {
                body = body.child(field_help(
                    k,
                    "Base URL",
                    "Agents call paths under it; requests carry the headers you set.",
                    input(
                        &form.base_url,
                        "Base URL",
                        "https://api.example.com/v1",
                        |s| form_of(s).map(|f| &mut f.base_url),
                    )
                    .build(k),
                ));
            }
            _ => {
                let names: Vec<String> = session.agents.iter().map(|a| a.name.clone()).collect();
                let ids: Vec<u64> = session.agents.iter().map(|a| a.id).collect();
                let current = form.agent.and_then(|a| ids.iter().position(|id| *id == a));
                body = body.child(field_help(
                    k,
                    "Delivers to",
                    "Messages posted to its URL reach this agent.",
                    ui::select(
                        k,
                        session,
                        layer,
                        "connector-agent",
                        &names,
                        current,
                        move |s, i| with_form(s, |f| f.agent = Some(ids[i])),
                    ),
                ));
            }
        }
        if form.kind != "inbound" {
            body = body.child(field_help(
                k,
                "Instructions",
                "Optional: what agents should know when they use it.",
                area(&form.instructions, "Instructions", "", |s| {
                    form_of(s).map(|f| &mut f.instructions)
                })
                .auto_grow(2, 8)
                .build(k),
            ));
        }
    }
    if form.kind != "inbound" {
        body = body.child(field_help(
            k,
            "Headers",
            if creating {
                "One per line, as Name: value. Stored encrypted; agents never see them."
            } else {
                "Sets these headers anew (values are never shown). An empty value removes one. Leave blank to keep them."
            },
            area(&form.headers, "Headers", "Authorization: Bearer …", |s| form_of(s).map(|f| &mut f.headers)).auto_grow(2, 6).build(k),
        ));
    }
    if let Some(error) = &form.error {
        body = body.child(ui::error(k, error.clone()));
    }
    body.child(ui::actions([
        ui::button_if(
            k,
            if form.saving {
                "Saving…"
            } else if creating {
                "Add connector"
            } else {
                "Save"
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headers_parse_per_line() {
        let headers = parse_headers("Authorization: Bearer x:y\n\n X-Team : core ").unwrap();
        assert_eq!(headers["Authorization"], "Bearer x:y");
        assert_eq!(headers["X-Team"], "core");
        assert!(parse_headers("nonsense").is_err());
    }
}
