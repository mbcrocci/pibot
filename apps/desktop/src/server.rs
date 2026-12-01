//! The pibot server that release builds bundle next to the app's executable (`pibot-server`, a
//! Node single executable built by `vp run build:exe` in `apps/server`). Without `PIBOT_SERVER`,
//! the app starts it on the default port unless a server already answers there, and stops it
//! when the app quits.
//!
//! The server keeps its data in the per-user data directory (see [`data_dir`]) and writes its
//! output to `server.log` there. It gets a pipe on stdin and shuts down when that closes, so it
//! also stops if the app dies.

use std::fs::File;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::api::Api;

const EXECUTABLE: &str = if cfg!(windows) {
    "pibot-server.exe"
} else {
    "pibot-server"
};

/// The bundled server while it runs; dropping it stops the server.
pub struct Bundled(Child);

impl Drop for Bundled {
    fn drop(&mut self) {
        // Closing stdin asks the server to shut down; kill it if it hasn't after a few seconds.
        drop(self.0.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if !matches!(self.0.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Starts the bundled server for `server` (the default address) if there is one and nothing
/// answers there yet. Returns `None` when there's nothing to start, or the error if it couldn't.
pub fn start(server: &str, port: u16) -> Option<Result<Bundled, String>> {
    let executable = bundled_executable()?;
    if Api::new(server.to_string(), None).health().is_ok() {
        return None;
    }
    Some(spawn(executable, port))
}

fn bundled_executable() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("PIBOT_SERVER_BIN") {
        // Absolute, as the server starts in its data folder.
        return std::path::absolute(PathBuf::from(path)).ok();
    }
    let path = std::env::current_exe().ok()?.with_file_name(EXECUTABLE);
    path.is_file().then_some(path)
}

fn spawn(executable: PathBuf, port: u16) -> Result<Bundled, String> {
    let dir = data_dir().ok_or("Can't find a folder for pibot's data")?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Can't create {}: {e}", dir.display()))?;
    let log = File::create(dir.join("server.log"))
        .map_err(|e| format!("Can't create the server log in {}: {e}", dir.display()))?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;
    let mut command = Command::new(&executable);
    command
        .current_dir(&dir)
        .env("DATA_DIR", &dir)
        .env("PORT", port.to_string())
        .env("PIBOT_EXIT_WITH_STDIN", "1")
        .stdin(Stdio::piped())
        .stdout(log)
        .stderr(log_err);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
        .spawn()
        .map(Bundled)
        .map_err(|e| format!("Can't start {}: {e}", executable.display()))
}

/// Where the bundled server keeps its data: `$XDG_DATA_HOME/pibot` (`~/.local/share/pibot`) on
/// Linux, `~/Library/Application Support/pibot` on macOS and `%APPDATA%\pibot` on Windows.
/// `PIBOT_DATA_DIR` overrides it.
pub fn data_dir() -> Option<PathBuf> {
    let env = |name| {
        std::env::var_os(name)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    if let Some(dir) = env("PIBOT_DATA_DIR") {
        return Some(dir);
    }
    let base = if cfg!(windows) {
        env("APPDATA")?
    } else if cfg!(target_os = "macos") {
        env("HOME")?.join("Library/Application Support")
    } else {
        env("XDG_DATA_HOME").or_else(|| Some(env("HOME")?.join(".local/share")))?
    };
    Some(base.join("pibot"))
}
