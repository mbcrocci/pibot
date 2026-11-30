//! Headless scenes with sample data, for checking the screens without a server:
//! `cargo run -- --scene chat --snap target/chat.png`.

use rune::TextEdit;
use serde_json::json;

use crate::api::{Agent, Api, Workspace};
use crate::auth::SigningIn;
use crate::session::{Page, Panel};
use crate::types::{Connectors, FullTask, MemoryIndex, Page as MemoryPage, Routine, TaskSummary};
use crate::{Screen, Session, State, agent_form, chat, connectors, memory, routines, tasks};

type Scene = (&'static str, fn(&mut State));

pub const SCENES: &[Scene] = &[
    ("signed-out", |s| {
        s.screen = Screen::SignedOut { error: None }
    }),
    ("signing-in", |s| {
        s.screen = Screen::SigningIn(Box::new(SigningIn {
            url: Some(
                "https://auth.openai.com/oauth/authorize?client_id=app_example&state=example"
                    .into(),
            ),
            redirect: TextEdit::new(""),
            pending_redirect: Default::default(),
            error: None,
        }))
    }),
    ("chat", |s| {
        s.screen = Screen::Ready(Box::new(sample_session(&s.server)))
    }),
    ("tasks", |s| {
        let mut session = sample_session(&s.server);
        session.page = Page::Tasks;
        session.tasks = sample_tasks();
        s.screen = Screen::Ready(Box::new(session));
    }),
    ("memory", |s| {
        let mut session = sample_session(&s.server);
        session.page = Page::Memory;
        session.memory = sample_memory();
        s.screen = Screen::Ready(Box::new(session));
    }),
    ("memory-facts", |s| {
        let mut session = sample_session(&s.server);
        session.page = Page::Memory;
        session.memory = sample_memory();
        session.memory.show = memory::Show::Facts;
        s.screen = Screen::Ready(Box::new(session));
    }),
    ("agent-dialog", |s| {
        s.screen = Screen::Ready(Box::new(sample_session(&s.server)));
        agent_form::open_edit(s, 2);
    }),
    ("routines", |s| {
        let mut session = sample_session(&s.server);
        let mut panel = routines::RoutinesPanel::new(1);
        panel.list = Some(vec![serde_json::from_value::<Routine>(json!({
            "id": "r1", "agentId": 1, "name": "Morning briefing", "prompt": "Summarise what changed overnight and what needs me today.",
            "schedule": "0 8 * * 1-5", "timeZone": "Europe/Lisbon", "enabled": true, "nextRunAt": "2026-12-01T08:00:00.000Z",
            "runs": [{ "trigger": "schedule", "firedAt": "2026-11-30T08:00:00.000Z", "status": "done" }]
        }))
        .unwrap()]);
        session.panel = Some(Panel::Routines(Box::new(panel)));
        s.screen = Screen::Ready(Box::new(session));
    }),
    ("connectors", |s| {
        let mut session = sample_session(&s.server);
        let data: Connectors = serde_json::from_value(json!({
            "connectors": [{
                "id": "c1", "kind": "mcp", "name": "Linear", "slug": "linear",
                "config": { "url": "https://mcp.linear.app/mcp", "auth": "oauth" },
                "grants": { "1": "write", "2": "read" },
                "status": { "state": "connected", "tools": { "read": 12, "write": 7 } },
                "headers": []
            }],
            "presets": [{ "id": "meta-ads", "name": "Meta Ads", "description": "Meta's hosted Ads MCP server." }]
        }))
        .unwrap();
        session.panel = Some(Panel::Connectors(Box::new(connectors::ConnectorsPanel {
            data: Some(data),
            ..Default::default()
        })));
        s.screen = Screen::Ready(Box::new(session));
    }),
];

fn agent(id: u64, name: &str, description: &str, role: &str, working: bool) -> Agent {
    Agent {
        id,
        name: name.into(),
        description: description.into(),
        role: role.into(),
        icon: None,
        working,
        last_entry_id: id + 5,
    }
}

fn sample_session(server: &str) -> Session {
    let view = json!({
        "docs": {
            "pi.live": { "run": { "id": 3 }, "generation": { "message": { "role": "assistant", "content": [
                { "type": "toolCall", "id": "c2", "name": "message_agent", "arguments": {} },
            ]}}, "tools": [{ "callId": "c2", "status": "running" }] },
            "pi.agent": { "model": { "provider": "openai", "modelId": "gpt-5.5" }, "instructions": "Keep the person's week organised." }
        },
        "entries": [
            { "id": 0, "kind": "pi.system", "model": [{ "role": "system", "content": "You are the Chief of Staff.", "toolsAdded": [{ "name": "message_agent", "description": "Send a teammate a message." }] }] },
            { "id": 1, "kind": "pi.user", "model": [{ "role": "user", "content": "Plan my week: what's due, and who on the team should take what?" }] },
            { "id": 2, "kind": "pi.assistant", "model": [{ "role": "assistant", "content": [
                { "type": "thinking", "thinking": "Check the tasks board first." },
                { "type": "toolCall", "id": "c1", "name": "list_agents", "arguments": {} },
            ]}]},
            { "id": 3, "kind": "pi.tool-result", "model": [{ "role": "toolResult", "toolCallId": "c1", "content": "[]", "isError": false }] },
            { "id": 4, "kind": "pi.assistant", "model": [{ "role": "assistant", "content": [
                { "type": "text", "text": "Here's the week:\n\n1. **Monday**: the quarterly report draft, which the *Researcher* can start.\n2. **Wednesday**: the vendor call.\n3. **Friday**: review `budget.xlsx`.\n\nI'll ask the Researcher to gather last quarter's numbers." },
            ]}]},
            { "id": 5, "kind": "pibot.agent-message", "data": { "from": 2, "fromName": "Researcher", "text": "On it. I'll have the numbers by tonight." } },
        ]
    });
    Session {
        api: Api::new(server, None),
        person: "Sample Person".into(),
        email: Some("sample@example.com".into()),
        seen: [(1, 6), (2, 7), (3, 3)].into(),
        workspaces: vec![
            Workspace { id: "main".into(), name: "Main".into() },
            Workspace { id: "side".into(), name: "Side project".into() },
        ],
        workspace: "main".into(),
        agents: vec![
            agent(1, "Chief of Staff", "Your main point of contact", "chief", true),
            agent(2, "Researcher", "Finds and summarises sources", "specialist", true),
            agent(3, "Writer", "Drafts documents and emails", "specialist", false),
        ],
        page: Page::Chat,
        chat: chat::Chat { agent: Some(1), view: Some(crate::transcript::agent_view(&view)), ..Default::default() },
        tasks: tasks::Tasks::default(),
        memory: memory::Memory::default(),
        panel: None,
        select: None,
        models: serde_json::from_value(json!({
            "models": [
                { "provider": "openai", "modelId": "gpt-5.5", "name": "GPT-5.5", "thinkingLevels": ["low", "medium", "high"], "available": true },
                { "provider": "openai", "modelId": "gpt-5.5-mini", "name": "GPT-5.5 mini", "thinkingLevels": ["low", "medium"], "available": true },
            ],
            "default": { "model": { "provider": "openai", "modelId": "gpt-5.5" }, "thinkingLevel": "medium" }
        }))
        .ok(),
        notice: None,
    }
}

fn task(id: &str, title: &str, owner: u64, status: &str, by: serde_json::Value) -> TaskSummary {
    serde_json::from_value(json!({
        "id": id, "title": title, "owner": owner, "createdBy": by, "status": status, "dependsOn": [],
        "review": true, "delivered": true, "updatedAt": "2026-11-30T10:00:00.000Z"
    }))
    .unwrap()
}

fn sample_tasks() -> tasks::Tasks {
    let detail: FullTask = serde_json::from_value(json!({
        "id": "t-12", "title": "Draft the quarterly report", "owner": 3, "createdBy": "person", "status": "review",
        "dependsOn": ["t-11"], "review": true, "createdAt": "2026-11-28T09:00:00.000Z",
        "brief": "Write a two-page summary of **Q3**: revenue, churn and the three biggest wins.\n\n- Use the Researcher's numbers\n- Keep it plain",
        "artifacts": [{ "name": "q3-report", "title": "Q3 report draft", "content": "# Q3\n\nRevenue grew 12%.", "revision": 2, "at": "2026-11-30T09:00:00.000Z", "by": 3 }],
        "comments": [{ "at": "2026-11-29T15:00:00.000Z", "by": "person", "text": "Add a chart of churn if you can." }],
        "events": [
            { "at": "2026-11-28T09:00:00.000Z", "by": "person", "status": "open" },
            { "at": "2026-11-30T09:30:00.000Z", "by": 3, "status": "review", "note": "Draft ready." }
        ]
    }))
    .unwrap();
    tasks::Tasks {
        list: Some(vec![
            task(
                "t-12",
                "Draft the quarterly report",
                3,
                "review",
                json!("person"),
            ),
            task(
                "t-11",
                "Gather last quarter's numbers",
                2,
                "in_progress",
                json!(1),
            ),
            task(
                "t-10",
                "Book the vendor call",
                1,
                "blocked",
                json!("person"),
            ),
            task("t-9", "Summarise the board pack", 2, "done", json!(1)),
        ]),
        selected: Some("t-12".into()),
        detail: Some(detail),
        ..Default::default()
    }
}

fn sample_memory() -> memory::Memory {
    let index: MemoryIndex = serde_json::from_value(json!({
        "facts": [
            { "id": "f1", "text": "The person prefers short answers with the decision first.", "owner": "team", "at": "2026-11-20T10:00:00.000Z", "by": "person" },
            { "id": "f2", "text": "Sources must be linked.", "owner": 2, "at": "2026-11-21T10:00:00.000Z", "by": 1 }
        ],
        "pages": [
            { "id": "p1", "path": "business/profile", "title": "Business profile", "summary": "What the business does", "revision": 3, "updatedAt": "2026-11-29T10:00:00.000Z", "updatedBy": 1 },
            { "id": "p2", "path": "people/vendors", "title": "Vendors", "summary": "Who we buy from", "revision": 1, "updatedAt": "2026-11-25T10:00:00.000Z", "updatedBy": "person" }
        ],
        "trash": []
    }))
    .unwrap();
    let page: MemoryPage = serde_json::from_value(json!({
        "id": "p1", "path": "business/profile", "title": "Business profile", "summary": "What the business does",
        "body": "## What we do\n\nWe make **planning software** for small teams.\n\n## Customers\n\n- Agencies\n- Studios",
        "revision": 3, "updatedAt": "2026-11-29T10:00:00.000Z", "updatedBy": 1,
        "changes": [
            { "revision": 1, "at": "2026-11-20T10:00:00.000Z", "by": "person", "fields": ["body"] },
            { "revision": 3, "at": "2026-11-29T10:00:00.000Z", "by": 1, "reason": "Added customers", "fields": ["body"] }
        ],
        "backlinks": [{ "id": "p2", "path": "people/vendors", "title": "Vendors" }]
    }))
    .unwrap();
    memory::Memory {
        index: Some(index),
        show: memory::Show::Page("p1".into()),
        page: Some(page),
        ..Default::default()
    }
}
