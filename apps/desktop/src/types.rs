//! What the server sends and takes, mirroring `apps/web/src/domain/Api.ts` (which mirrors the
//! server). Only the fields the app reads are declared; serde skips the rest.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// The person, or the ID of the agent that did something.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum Actor {
    Agent(u64),
    Person(PersonTag),
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PersonTag {
    Person,
}

impl Actor {
    pub const PERSON: Actor = Actor::Person(PersonTag::Person);
}

// ── Models ────────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelRef {
    pub provider: String,
    pub model_id: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    pub model: ModelRef,
    pub thinking_level: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModel {
    pub provider: String,
    pub model_id: String,
    pub name: String,
    #[serde(default)]
    pub thinking_levels: Vec<String>,
    #[serde(default)]
    pub available: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ModelCatalog {
    pub models: Vec<CatalogModel>,
    #[serde(default)]
    pub default: Option<ModelChoice>,
}

/// What an agent stores about itself in its `pi.agent` document.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentDoc {
    #[serde(default)]
    pub model: Option<ModelRef>,
    #[serde(default)]
    pub thinking_level: Option<String>,
    #[serde(default)]
    pub instructions: Option<String>,
}

/// Mirrors `AGENT_ICONS` in apps/server/src/team.ts.
pub const AGENT_ICONS: &[&str] = &[
    "bot",
    "briefcase",
    "search",
    "microscope",
    "pen-line",
    "newspaper",
    "code",
    "wrench",
    "chart-line",
    "wallet",
    "scale",
    "calendar",
    "mail",
    "megaphone",
    "users",
    "book-open",
    "graduation-cap",
    "languages",
    "brain",
    "lightbulb",
    "sparkles",
    "palette",
    "camera",
    "music",
    "globe",
    "plane",
    "house",
    "shopping-cart",
    "utensils",
    "heart-pulse",
    "dumbbell",
    "shield",
];

// ── Skills ────────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Deserialize)]
pub struct SkillSummary {
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// Every file but SKILL.md.
    #[serde(default)]
    pub files: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Skill {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub content: BTreeMap<String, String>,
}

// ── Routines ──────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineRun {
    pub trigger: String,
    pub fired_at: String,
    pub status: String,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
    pub id: String,
    pub agent_id: u64,
    pub name: String,
    pub prompt: String,
    pub schedule: String,
    pub time_zone: String,
    pub enabled: bool,
    #[serde(default)]
    pub runs: Vec<RoutineRun>,
    #[serde(default)]
    pub next_run_at: Option<String>,
}

// ── Memory ────────────────────────────────────────────────────────────────────────────────

/// A fact's owner: the team, or one agent.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum FactOwner {
    Agent(u64),
    Team(TeamTag),
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TeamTag {
    Team,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Fact {
    pub id: String,
    pub text: String,
    pub owner: FactOwner,
    pub at: String,
    pub by: Actor,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    pub id: String,
    pub path: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    pub revision: u64,
    pub updated_at: String,
    pub updated_by: Actor,
    #[serde(default)]
    pub deleted_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct PageChange {
    pub revision: u64,
    pub at: String,
    pub by: Actor,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub fields: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Backlink {
    pub id: String,
    pub path: String,
    pub title: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub id: String,
    pub path: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    pub body: String,
    pub revision: u64,
    pub updated_at: String,
    pub updated_by: Actor,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(default)]
    pub changes: Vec<PageChange>,
    #[serde(default)]
    pub backlinks: Vec<Backlink>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct MemoryIndex {
    pub facts: Vec<Fact>,
    pub pages: Vec<PageInfo>,
    pub trash: Vec<PageInfo>,
}

// ── Tasks ─────────────────────────────────────────────────────────────────────────────────

pub fn status_label(status: &str) -> &'static str {
    match status {
        "open" => "Open",
        "in_progress" => "In progress",
        "blocked" => "Blocked",
        "review" => "Review",
        "done" => "Done",
        "cancelled" => "Cancelled",
        _ => "Unknown",
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSummary {
    pub id: String,
    pub title: String,
    pub owner: u64,
    pub created_by: Actor,
    pub status: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub review: bool,
    #[serde(default)]
    pub delivered: bool,
    pub updated_at: String,
}

impl TaskSummary {
    pub fn finished(&self) -> bool {
        matches!(self.status.as_str(), "done" | "cancelled")
    }
    /// Blocked, or waiting for the person's review of a task they gave.
    pub fn needs_you(&self) -> bool {
        self.status == "blocked" || (self.status == "review" && self.created_by == Actor::PERSON)
    }
    pub fn badge(&self) -> &'static str {
        if !self.delivered && !self.finished() {
            "Waiting"
        } else {
            status_label(&self.status)
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub name: String,
    pub title: String,
    pub content: String,
    pub revision: u64,
    pub at: String,
    pub by: Actor,
    #[serde(default)]
    pub promoted_to: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct TaskComment {
    pub at: String,
    pub by: Actor,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct TaskEvent {
    pub at: String,
    pub by: Actor,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub owner: Option<u64>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FullTask {
    pub id: String,
    pub title: String,
    pub owner: u64,
    pub created_by: Actor,
    pub status: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub review: bool,
    pub brief: String,
    #[serde(default)]
    pub artifacts: Vec<Artifact>,
    #[serde(default)]
    pub comments: Vec<TaskComment>,
    #[serde(default)]
    pub events: Vec<TaskEvent>,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct TaskList {
    pub tasks: Vec<TaskSummary>,
}

// ── Connectors ────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ToolCounts {
    pub read: u64,
    pub write: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorStatus {
    pub state: String,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub authorization_url: Option<String>,
    #[serde(default)]
    pub tools: Option<ToolCounts>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connector {
    pub id: String,
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub config: ConnectorConfig,
    /// Agent ID → "read" or "write".
    #[serde(default)]
    pub grants: BTreeMap<String, String>,
    pub status: ConnectorStatus,
    /// Names of the headers that are set; their values never leave the server.
    #[serde(default)]
    pub headers: Vec<String>,
    #[serde(default)]
    pub inbound_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ConnectorPreset {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub setup: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Connectors {
    pub connectors: Vec<Connector>,
    pub presets: Vec<ConnectorPreset>,
}

/// `2026-11-30T14:05:00.000Z` → `Nov 30, 14:05` (UTC; good enough to order and recognise).
pub fn short_time(iso: &str) -> String {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let month = iso
        .get(5..7)
        .and_then(|m| m.parse::<usize>().ok())
        .filter(|m| (1..=12).contains(m));
    match (month, iso.get(8..10), iso.get(11..16)) {
        (Some(month), Some(day), Some(time)) => {
            format!(
                "{} {}, {time}",
                MONTHS[month - 1],
                day.trim_start_matches('0')
            )
        }
        _ => iso.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn actors_and_owners_decode() {
        let fact: Fact =
            serde_json::from_str(r#"{"id":"f","text":"t","owner":"team","at":"x","by":"person"}"#)
                .unwrap();
        assert_eq!(fact.owner, FactOwner::Team(TeamTag::Team));
        assert_eq!(fact.by, Actor::PERSON);
        let fact: Fact =
            serde_json::from_str(r#"{"id":"f","text":"t","owner":3,"at":"x","by":2}"#).unwrap();
        assert_eq!(fact.owner, FactOwner::Agent(3));
        assert_eq!(fact.by, Actor::Agent(2));
    }

    #[test]
    fn times_shorten() {
        assert_eq!(short_time("2026-11-03T09:41:00.000Z"), "Nov 3, 09:41");
        assert_eq!(short_time("soon"), "soon");
    }
}
