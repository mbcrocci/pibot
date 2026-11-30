//! A blocking client for the pibot server's HTTP API (`apps/server/src/app.ts`). Every call
//! blocks, so run it on a background thread and land the answer with `AppHandle::update`.
//!
//! The server keeps its session in an httpOnly cookie, as it does for the browser. This client
//! sends and reads the cookies itself so the session token can live in the system keychain.

use std::io::{BufRead, BufReader};

use serde::Deserialize;
use serde_json::Value;

const SESSION_COOKIE: &str = "pibot_session";
const LOGIN_COOKIE: &str = "pibot_login";

#[derive(Clone)]
pub struct Api {
    base: String,
    agent: ureq::Agent,
    /// The session token, once signed in.
    pub session: Option<String>,
    /// The sign-in in progress (`POST /auth/login`), until it finishes.
    login: Option<String>,
}

#[derive(Debug)]
pub enum ApiError {
    /// 401: the session is gone or was never there.
    SignedOut,
    Status(u16, String),
    Network(String),
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ApiError::SignedOut => f.write_str("Sign in to continue"),
            ApiError::Status(code, message) => write!(f, "{message} ({code})"),
            ApiError::Network(message) => write!(f, "Can't reach the server: {message}"),
        }
    }
}

pub type Result<T> = std::result::Result<T, ApiError>;

#[derive(Clone, Debug, Deserialize)]
pub struct Workspace {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Me {
    pub email: Option<String>,
    pub name: Option<String>,
    pub workspaces: Vec<Workspace>,
}

/// Mirrors `AgentSummary` in `apps/server/src/workspace.ts`, keeping what the app shows.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Agent {
    pub id: u64,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub role: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub working: bool,
    #[serde(default, rename = "lastEntryId")]
    pub last_entry_id: u64,
}

impl Agent {
    pub fn is_chief(&self) -> bool {
        self.role == "chief"
    }
}

/// `GET /auth/login`: where a sign-in stands.
#[derive(Debug, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LoginStatus {
    Idle,
    Pending {},
    Error { error: String },
    SignedIn,
}

impl Api {
    pub fn new(base: impl Into<String>, session: Option<String>) -> Api {
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .into();
        Api {
            base: base.into().trim_end_matches('/').to_owned(),
            agent,
            session,
            login: None,
        }
    }

    fn url(&self, path: &str) -> String {
        format!("{}/api{path}", self.base)
    }

    fn cookies(&self) -> String {
        let mut out = Vec::new();
        if let Some(token) = &self.session {
            out.push(format!("{SESSION_COOKIE}={token}"));
        }
        if let Some(id) = &self.login {
            out.push(format!("{LOGIN_COOKIE}={id}"));
        }
        out.join("; ")
    }

    /// Reads the server's `Set-Cookie` headers into the session and sign-in tokens.
    fn take_cookies(&mut self, response: &ureq::http::Response<ureq::Body>) {
        for header in response.headers().get_all("set-cookie") {
            let Ok(raw) = header.to_str() else { continue };
            let Some((name, value)) = parse_set_cookie(raw) else {
                continue;
            };
            let value = (!value.is_empty() && !expires_now(raw)).then(|| value.to_owned());
            match name {
                SESSION_COOKIE => self.session = value,
                LOGIN_COOKIE => self.login = value,
                _ => {}
            }
        }
    }

    fn send(&mut self, method: &str, path: &str, body: Option<Value>) -> Result<Value> {
        let url = self.url(path);
        let cookies = self.cookies();
        let response = match (method, body) {
            ("GET", _) => self.agent.get(&url).header("Cookie", &cookies).call(),
            ("DELETE", _) => self.agent.delete(&url).header("Cookie", &cookies).call(),
            (_, body) => {
                let body = body
                    .unwrap_or(Value::Object(Default::default()))
                    .to_string();
                let request = match method {
                    "PATCH" => self.agent.patch(&url),
                    _ => self.agent.post(&url),
                };
                request
                    .header("Cookie", &cookies)
                    .header("Content-Type", "application/json")
                    .send(body)
            }
        };
        self.finish(response)
    }

    /// Uploads `bytes` as the body (a skill's zip archive), decoded into `T`.
    pub fn upload<T: for<'de> Deserialize<'de>>(
        &mut self,
        path: &str,
        content_type: &str,
        bytes: Vec<u8>,
    ) -> Result<T> {
        let response = self
            .agent
            .post(&self.url(path))
            .header("Cookie", &self.cookies())
            .header("Content-Type", content_type)
            .send(bytes);
        let value = self.finish(response)?;
        Self::decode(value)
    }

    fn finish(
        &mut self,
        response: std::result::Result<ureq::http::Response<ureq::Body>, ureq::Error>,
    ) -> Result<Value> {
        let mut response = response.map_err(|e| ApiError::Network(e.to_string()))?;
        self.take_cookies(&response);
        let status = response.status().as_u16();
        let text = response
            .body_mut()
            .read_to_string()
            .map_err(|e| ApiError::Network(e.to_string()))?;
        let value: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        match status {
            200..=299 => Ok(value),
            401 => Err(ApiError::SignedOut),
            _ => {
                let message = value
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("Request failed");
                Err(ApiError::Status(status, message.to_owned()))
            }
        }
    }

    /// Any API call, decoded into `T` (use `Value` to ignore the answer). `path` is under `/api`.
    pub fn call<T: for<'de> Deserialize<'de>>(
        &mut self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<T> {
        Self::decode(self.send(method, path, body)?)
    }

    fn decode<T: for<'de> Deserialize<'de>>(value: Value) -> Result<T> {
        serde_json::from_value(value)
            .map_err(|e| ApiError::Network(format!("unexpected answer: {e}")))
    }

    /// Starts Sign in with ChatGPT; returns the URL to open in the browser.
    pub fn start_login(&mut self) -> Result<String> {
        let answer = self.send("POST", "/auth/login", None)?;
        answer
            .get("url")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| ApiError::Network("no sign-in URL".into()))
    }

    /// Where the sign-in stands. `SignedIn` leaves the session token in `self.session`.
    pub fn login_status(&mut self) -> Result<LoginStatus> {
        let answer = self.send("GET", "/auth/login", None)?;
        Self::decode(answer)
    }

    /// Pastes the browser's redirect URL, when the browser could not reach the server's callback.
    pub fn submit_redirect(&mut self, url: &str) -> Result<()> {
        self.send(
            "POST",
            "/auth/login/redirect",
            Some(serde_json::json!({ "url": url })),
        )
        .map(drop)
    }

    pub fn cancel_login(&mut self) {
        let _ = self.send("POST", "/auth/login/cancel", None);
        self.login = None;
    }

    pub fn logout(&mut self) {
        let _ = self.send("POST", "/auth/logout", None);
        self.session = None;
    }

    /// `GET /health`: whether the server answers at all.
    pub fn health(&mut self) -> Result<()> {
        self.send("GET", "/health", None).map(drop)
    }

    pub fn me(&mut self) -> Result<Me> {
        let answer = self.send("GET", "/me", None)?;
        Self::decode(answer)
    }

    pub fn send_message(&mut self, workspace: &str, agent: u64, content: &str) -> Result<()> {
        let body = serde_json::json!({ "content": content });
        self.send(
            "POST",
            &format!("/w/{workspace}/agents/{agent}/messages"),
            Some(body),
        )
        .map(drop)
    }

    pub fn abort(&mut self, workspace: &str, agent: u64) -> Result<()> {
        self.send(
            "POST",
            &format!("/w/{workspace}/agents/{agent}/abort"),
            None,
        )
        .map(drop)
    }

    /// Follows a server-sent event stream, handing each event's name and data to `on_event`
    /// until it returns false or the stream ends.
    pub fn stream(&self, path: &str, mut on_event: impl FnMut(&str, &str) -> bool) -> Result<()> {
        let response = self
            .agent
            .get(&self.url(path))
            .header("Cookie", &self.cookies())
            .header("Accept", "text/event-stream")
            .call()
            .map_err(|e| ApiError::Network(e.to_string()))?;
        match response.status().as_u16() {
            200..=299 => {}
            401 => return Err(ApiError::SignedOut),
            status => return Err(ApiError::Status(status, "The stream was refused".into())),
        }
        let reader = BufReader::new(response.into_body().into_reader());
        let mut parser = SseParser::default();
        for line in reader.lines() {
            let line = line.map_err(|e| ApiError::Network(e.to_string()))?;
            if let Some((event, data)) = parser.line(&line)
                && !on_event(&event, &data)
            {
                return Ok(());
            }
        }
        Ok(())
    }

    pub fn watch_agents(
        &self,
        workspace: &str,
        on_agents: impl FnMut(Vec<Agent>) -> bool,
    ) -> Result<()> {
        let mut on_agents = on_agents;
        self.stream(&format!("/w/{workspace}/agents/watch"), |event, data| {
            if event != "agents" {
                return true;
            }
            match serde_json::from_str(data) {
                Ok(agents) => on_agents(agents),
                Err(_) => true,
            }
        })
    }

    pub fn watch_view(
        &self,
        workspace: &str,
        agent: u64,
        on_view: impl FnMut(Value) -> bool,
    ) -> Result<()> {
        let mut on_view = on_view;
        self.stream(
            &format!("/w/{workspace}/agents/{agent}/view"),
            |event, data| {
                if event != "view" {
                    return true;
                }
                match serde_json::from_str(data) {
                    Ok(view) => on_view(view),
                    Err(_) => true,
                }
            },
        )
    }
}

/// `name=value; Path=/; ...` → `(name, value)`.
fn parse_set_cookie(raw: &str) -> Option<(&str, &str)> {
    let pair = raw.split(';').next()?;
    let (name, value) = pair.split_once('=')?;
    Some((name.trim(), value.trim()))
}

/// A `Set-Cookie` that deletes the cookie (`Max-Age=0` or an expiry in 1970).
fn expires_now(raw: &str) -> bool {
    let attributes = raw
        .split_once(';')
        .map_or("", |(_, rest)| rest)
        .to_ascii_lowercase();
    attributes.split(';').any(|a| a.trim() == "max-age=0") || attributes.contains("1970")
}

/// Text/event-stream framing: `event:` and `data:` lines, dispatched on a blank line.
#[derive(Default)]
struct SseParser {
    event: String,
    data: Vec<String>,
}

impl SseParser {
    fn line(&mut self, line: &str) -> Option<(String, String)> {
        if line.is_empty() {
            if self.data.is_empty() {
                self.event.clear();
                return None;
            }
            let event = if self.event.is_empty() {
                "message".to_owned()
            } else {
                std::mem::take(&mut self.event)
            };
            let data = std::mem::take(&mut self.data).join("\n");
            return Some((event, data));
        }
        if line.starts_with(':') {
            return None;
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => self.event = value.to_owned(),
            "data" => self.data.push(value.to_owned()),
            _ => {}
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_events_dispatch_on_blank_lines() {
        let mut parser = SseParser::default();
        assert!(parser.line("event: view").is_none());
        assert!(parser.line("data: {\"a\":").is_none());
        assert!(parser.line("data: 1}").is_none());
        assert_eq!(parser.line(""), Some(("view".into(), "{\"a\":\n1}".into())));
        assert!(parser.line(": keep-alive").is_none());
        assert!(parser.line("").is_none());
        assert!(parser.line("data:x").is_none());
        assert_eq!(parser.line(""), Some(("message".into(), "x".into())));
    }

    #[test]
    fn cookies_parse_and_deletions_are_seen() {
        assert_eq!(
            parse_set_cookie("pibot_session=abc; Path=/; HttpOnly"),
            Some(("pibot_session", "abc"))
        );
        assert!(expires_now("pibot_login=; Max-Age=0; Path=/"));
        assert!(!expires_now("pibot_session=abc; Max-Age=2592000; Path=/"));
    }

    #[test]
    fn login_status_decodes_each_state() {
        let pending: LoginStatus =
            serde_json::from_str(r#"{"status":"pending","url":"https://x"}"#).unwrap();
        assert!(matches!(pending, LoginStatus::Pending {}));
        let done: LoginStatus = serde_json::from_str(r#"{"status":"signed_in"}"#).unwrap();
        assert!(matches!(done, LoginStatus::SignedIn));
    }
}
