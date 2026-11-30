//! Folds the server's conversation view (`GET /w/:id/agents/:id/view`) into chat turns. A port of
//! `toTranscript` in `apps/web/src/domain/Transcript.ts`; keep the two in step.

use std::collections::HashMap;

use serde_json::Value;

/// Mirrors `AGENT_MESSAGE` in apps/server/src/team.ts: a message from a teammate.
const AGENT_MESSAGE: &str = "pibot.agent-message";
/// Mirrors `INBOUND_MESSAGE` in apps/server/src/connectors.ts.
const INBOUND_MESSAGE: &str = "pibot.inbound-message";
/// Mirrors `ROUTINE_MESSAGE` in apps/server/src/team.ts.
const ROUTINE_MESSAGE: &str = "pibot.routine-message";
/// Mirrors `TASK_MESSAGE` in apps/server/src/team.ts.
const TASK_MESSAGE: &str = "pibot.task-message";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StepStatus {
    Pending,
    Running,
    Done,
    Error,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    Thinking { running: bool },
    Tool { name: String, status: StepStatus },
}

#[derive(Clone, Debug, PartialEq)]
pub enum Part {
    Steps(Vec<Step>),
    Text(String),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Turn {
    User {
        id: String,
        text: String,
        /// A teammate, connector, routine or task; `None` for the person's own messages.
        from: Option<String>,
    },
    Assistant {
        id: String,
        parts: Vec<Part>,
        streaming: bool,
        error: Option<String>,
    },
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Transcript {
    pub turns: Vec<Turn>,
    /// A run is in progress.
    pub busy: bool,
}

fn str_of<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

/// A user or tool-result message's text: a string, or the text blocks joined.
fn text_of(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter(|b| str_of(b, "type") == "text")
            .map(|b| str_of(b, "text"))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn first_message(entry: &Value) -> Option<&Value> {
    entry.get("model")?.as_array()?.first()
}

fn entry_id(entry: &Value) -> String {
    match entry.get("id") {
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
        None => String::new(),
    }
}

struct Folder<'a> {
    turns: Vec<Turn>,
    results: HashMap<&'a str, bool>,
    slots: HashMap<&'a str, &'a str>,
    busy: bool,
}

impl<'a> Folder<'a> {
    fn assistant(&mut self, id: &str) -> (&mut Vec<Part>, &mut bool, &mut Option<String>) {
        if !matches!(self.turns.last(), Some(Turn::Assistant { .. })) {
            self.turns.push(Turn::Assistant {
                id: id.to_owned(),
                parts: Vec::new(),
                streaming: false,
                error: None,
            });
        }
        match self.turns.last_mut() {
            Some(Turn::Assistant {
                parts,
                streaming,
                error,
                ..
            }) => (parts, streaming, error),
            _ => unreachable!(),
        }
    }

    fn add_message(&mut self, id: &str, message: &'a Value, partial: bool) {
        let busy = self.busy;
        let blocks: &[Value] = message
            .get("content")
            .and_then(Value::as_array)
            .map_or(&[], Vec::as_slice);
        let mut steps_out: Vec<(usize, Step)> = Vec::new();
        let mut texts: Vec<(usize, String)> = Vec::new();
        for (index, block) in blocks.iter().enumerate() {
            match str_of(block, "type") {
                "text" => {
                    let text = str_of(block, "text");
                    if !text.is_empty() {
                        texts.push((index, text.to_owned()));
                    }
                }
                "thinking" => {
                    let redacted = block
                        .get("redacted")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if redacted || str_of(block, "thinking").is_empty() {
                        continue;
                    }
                    steps_out.push((
                        index,
                        Step::Thinking {
                            running: partial && index + 1 == blocks.len(),
                        },
                    ));
                }
                _ => {
                    let call_id = str_of(block, "id");
                    let status = match self.results.get(call_id) {
                        Some(true) => StepStatus::Error,
                        Some(false) => StepStatus::Done,
                        None if busy => {
                            if partial || self.slots.get(call_id) == Some(&"running") {
                                StepStatus::Running
                            } else {
                                StepStatus::Pending
                            }
                        }
                        None => StepStatus::Error,
                    };
                    steps_out.push((
                        index,
                        Step::Tool {
                            name: str_of(block, "name").to_owned(),
                            status,
                        },
                    ));
                }
            }
        }
        let error = (str_of(message, "stopReason") == "error")
            .then(|| str_of(message, "errorMessage").to_owned())
            .filter(|e| !e.is_empty());

        let (parts, streaming, turn_error) = self.assistant(id);
        if partial {
            *streaming = true;
        }
        // Walk the blocks in order: text is its own part, steps group with their neighbours.
        let mut steps = steps_out.into_iter().peekable();
        let mut texts = texts.into_iter().peekable();
        loop {
            let next_step = steps.peek().map(|(i, _)| *i);
            let next_text = texts.peek().map(|(i, _)| *i);
            match (next_step, next_text) {
                (None, None) => break,
                (Some(s), t) if t.is_none_or(|t| s < t) => {
                    let (_, step) = steps.next().unwrap();
                    match parts.last_mut() {
                        Some(Part::Steps(group)) => group.push(step),
                        _ => parts.push(Part::Steps(vec![step])),
                    }
                }
                _ => {
                    let (_, text) = texts.next().unwrap();
                    parts.push(Part::Text(text));
                }
            }
        }
        if error.is_some() {
            *turn_error = error;
        }
    }
}

/// Folds the server's `ConversationView` JSON into turns.
pub fn fold(view: &Value) -> Transcript {
    let live = view
        .get("docs")
        .and_then(|d| d.get("pi.live"))
        .unwrap_or(&Value::Null);
    let busy = live.get("run").is_some_and(|r| !r.is_null());
    let empty = Vec::new();
    let entries = view
        .get("entries")
        .and_then(Value::as_array)
        .unwrap_or(&empty);

    let mut results = HashMap::new();
    for entry in entries {
        if str_of(entry, "kind") != "pi.tool-result" {
            continue;
        }
        if let Some(message) = first_message(entry).filter(|m| str_of(m, "role") == "toolResult") {
            let is_error = message
                .get("isError")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            results.insert(str_of(message, "toolCallId"), is_error);
        }
    }
    let slots = live
        .get("tools")
        .and_then(Value::as_array)
        .map(|tools| {
            tools
                .iter()
                .map(|slot| (str_of(slot, "callId"), str_of(slot, "status")))
                .collect()
        })
        .unwrap_or_default();

    let mut folder = Folder {
        turns: Vec::new(),
        results,
        slots,
        busy,
    };
    for entry in entries {
        let id = entry_id(entry);
        let kind = str_of(entry, "kind");
        let data = entry.get("data").unwrap_or(&Value::Null);
        let message = first_message(entry);
        let user = |text: String, from: Option<String>| Turn::User {
            id: id.clone(),
            text,
            from,
        };
        match kind {
            "pi.user" if message.is_some_and(|m| str_of(m, "role") == "user") => {
                let text = text_of(
                    message
                        .and_then(|m| m.get("content"))
                        .unwrap_or(&Value::Null),
                );
                folder.turns.push(user(text, None));
            }
            AGENT_MESSAGE => {
                folder.turns.push(user(
                    str_of(data, "text").into(),
                    Some(str_of(data, "fromName").into()),
                ));
            }
            INBOUND_MESSAGE => {
                folder.turns.push(user(
                    str_of(data, "text").into(),
                    Some(str_of(data, "connectorName").into()),
                ));
            }
            ROUTINE_MESSAGE => {
                let from = format!("routine {}", str_of(data, "routineName"));
                folder
                    .turns
                    .push(user(str_of(data, "text").into(), Some(from)));
            }
            TASK_MESSAGE => {
                let by = if data.get("from").and_then(Value::as_str) == Some("person") {
                    "you"
                } else {
                    str_of(data, "fromName")
                };
                let from = format!("task {} · {by}", str_of(data, "taskId"));
                folder
                    .turns
                    .push(user(str_of(data, "text").into(), Some(from)));
            }
            "pi.assistant" => {
                if let Some(message) = message.filter(|m| str_of(m, "role") == "assistant") {
                    folder.add_message(&id, message, false);
                }
            }
            _ => {}
        }
    }

    if let Some(partial) = live
        .get("generation")
        .and_then(|g| g.get("message"))
        .filter(|m| !m.is_null())
    {
        folder.add_message("live", partial, true);
    }
    if busy {
        // Busy with nothing streamed yet: an empty reply that is working.
        let (_, streaming, _) = folder.assistant("live");
        *streaming = true;
    }
    Transcript {
        turns: folder.turns,
        busy,
    }
}

/// The system prompt in effect for the agent's next request, as the model receives it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SystemPrompt {
    /// Named sections in prompt order; the base content, if any, first as `content`.
    pub sections: Vec<(String, String)>,
    /// Tools by name, with their descriptions.
    pub tools: Vec<(String, String)>,
}

/// Replays the view's system messages, as `toSystemPrompt` in Transcript.ts does: content
/// accumulates, sections are patched by name (`null` removes one, re-adding appends), and tools
/// are added and removed by name.
pub fn system_prompt(view: &Value) -> Option<SystemPrompt> {
    let mut content: Vec<String> = Vec::new();
    let mut sections: Vec<(String, String)> = Vec::new();
    let mut tools: Vec<(String, String)> = Vec::new();
    let mut found = false;
    let empty = Vec::new();
    for entry in view
        .get("entries")
        .and_then(Value::as_array)
        .unwrap_or(&empty)
    {
        for message in entry
            .get("model")
            .and_then(Value::as_array)
            .unwrap_or(&empty)
        {
            if str_of(message, "role") != "system" {
                continue;
            }
            found = true;
            let text = text_of(message.get("content").unwrap_or(&Value::Null));
            if !text.is_empty() {
                content.push(text);
            }
            if let Some(patch) = message.get("sections").and_then(Value::as_object) {
                for (name, value) in patch {
                    match (value.as_str(), sections.iter_mut().find(|(n, _)| n == name)) {
                        (Some(text), Some(slot)) => slot.1 = text.to_owned(),
                        (Some(text), None) => sections.push((name.clone(), text.to_owned())),
                        (None, _) => sections.retain(|(n, _)| n != name),
                    }
                }
            }
            for tool in message
                .get("toolsRemoved")
                .and_then(Value::as_array)
                .unwrap_or(&empty)
            {
                tools.retain(|(n, _)| n != str_of(tool, "name"));
            }
            for tool in message
                .get("toolsAdded")
                .and_then(Value::as_array)
                .unwrap_or(&empty)
            {
                let name = str_of(tool, "name").to_owned();
                let description = str_of(tool, "description").to_owned();
                match tools.iter_mut().find(|(n, _)| *n == name) {
                    Some(slot) => slot.1 = description,
                    None => tools.push((name, description)),
                }
            }
        }
    }
    if !found {
        return None;
    }
    let mut parts = Vec::new();
    if !content.is_empty() {
        parts.push(("content".to_owned(), content.join("\n\n")));
    }
    parts.extend(sections);
    parts.retain(|(_, text)| !text.is_empty());
    Some(SystemPrompt {
        sections: parts,
        tools,
    })
}

/// The agent's own settings, from its `pi.agent` document.
pub fn agent_doc(view: &Value) -> crate::types::AgentDoc {
    view.get("docs")
        .and_then(|d| d.get("pi.agent"))
        .and_then(|doc| serde_json::from_value(doc.clone()).ok())
        .unwrap_or_default()
}

/// One agent's conversation, folded from the server's view.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AgentView {
    pub transcript: Transcript,
    pub prompt: Option<SystemPrompt>,
    pub doc: crate::types::AgentDoc,
}

pub fn agent_view(view: &Value) -> AgentView {
    AgentView {
        transcript: fold(view),
        prompt: system_prompt(view),
        doc: agent_doc(view),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn user_and_assistant_turns_fold_in_order() {
        let view = json!({
            "docs": {},
            "entries": [
                { "id": 1, "kind": "pi.user", "model": [{ "role": "user", "content": "Hi" }] },
                { "id": 2, "kind": "pi.assistant", "model": [{ "role": "assistant", "content": [
                    { "type": "thinking", "thinking": "hmm" },
                    { "type": "toolCall", "id": "c1", "name": "list_agents", "arguments": {} },
                ]}]},
                { "id": 3, "kind": "pi.tool-result", "model": [{ "role": "toolResult", "toolCallId": "c1", "content": "[]", "isError": false }] },
                { "id": 4, "kind": "pi.assistant", "model": [{ "role": "assistant", "content": [
                    { "type": "text", "text": "Hello!" },
                ]}]},
                { "id": 5, "kind": "pibot.agent-message", "data": { "from": 2, "fromName": "Researcher", "text": "Done" } },
            ]
        });
        let t = fold(&view);
        assert!(!t.busy);
        assert_eq!(t.turns.len(), 3);
        assert_eq!(
            t.turns[0],
            Turn::User {
                id: "1".into(),
                text: "Hi".into(),
                from: None
            }
        );
        let Turn::Assistant {
            parts, streaming, ..
        } = &t.turns[1]
        else {
            panic!()
        };
        assert!(!streaming);
        assert_eq!(
            parts,
            &vec![
                Part::Steps(vec![
                    Step::Thinking { running: false },
                    Step::Tool {
                        name: "list_agents".into(),
                        status: StepStatus::Done
                    },
                ]),
                Part::Text("Hello!".into()),
            ]
        );
        assert_eq!(
            t.turns[2],
            Turn::User {
                id: "5".into(),
                text: "Done".into(),
                from: Some("Researcher".into())
            }
        );
    }

    #[test]
    fn a_busy_run_streams_its_live_generation() {
        let view = json!({
            "docs": { "pi.live": {
                "run": { "id": 1 },
                "generation": { "message": { "role": "assistant", "content": [{ "type": "text", "text": "Work" }] } },
            }},
            "entries": [{ "id": 1, "kind": "pi.user", "model": [{ "role": "user", "content": [{ "type": "text", "text": "Go" }] }] }]
        });
        let t = fold(&view);
        assert!(t.busy);
        let Turn::Assistant {
            id,
            parts,
            streaming,
            ..
        } = &t.turns[1]
        else {
            panic!()
        };
        assert_eq!(id, "live");
        assert!(streaming);
        assert_eq!(parts, &vec![Part::Text("Work".into())]);
    }

    #[test]
    fn the_system_prompt_replays_its_patches() {
        let view = json!({ "docs": { "pi.agent": { "instructions": "Be brief" } }, "entries": [
            { "id": 1, "kind": "pi.system", "model": [{ "role": "system", "content": "Base", "sections": { "team": "T1", "who": "W" }, "toolsAdded": [{ "name": "a", "description": "A" }, { "name": "b", "description": "B" }] }] },
            { "id": 2, "kind": "pi.system", "model": [{ "role": "system", "content": "", "sections": { "team": "T2", "who": null }, "toolsRemoved": [{ "name": "a" }] }] },
        ]});
        let prompt = system_prompt(&view).unwrap();
        assert_eq!(
            prompt.sections,
            vec![
                ("content".into(), "Base".into()),
                ("team".into(), "T2".into())
            ]
        );
        assert_eq!(prompt.tools, vec![("b".into(), "B".into())]);
        assert_eq!(agent_doc(&view).instructions.as_deref(), Some("Be brief"));
    }

    #[test]
    fn busy_with_nothing_streamed_shows_a_working_reply() {
        let view = json!({ "docs": { "pi.live": { "run": {} } }, "entries": [] });
        let t = fold(&view);
        assert!(matches!(
            &t.turns[..],
            [Turn::Assistant {
                streaming: true,
                ..
            }]
        ));
    }
}
