use std::time::Duration;

use clap::Parser;

/// Process configuration. Precedence: CLI flag > environment variable > default.
/// No `.env` file is read.
#[derive(Clone, Debug, Parser)]
#[command(
    name = "webdrop",
    version,
    about = "WebDrop presence + WebRTC signaling server"
)]
pub struct Config {
    /// Listen address (hostname or IP; `0.0.0.0` / `::` for all interfaces).
    #[arg(long, env = "HOST", default_value = "127.0.0.1")]
    pub host: String,

    /// Listen port.
    #[arg(long, env = "PORT", default_value_t = 10234)]
    pub port: u16,

    /// Interval between heartbeat checks on each signaling socket, in milliseconds.
    #[arg(long, env = "PING_WINDOW_MS", default_value_t = 4_000, hide = true)]
    pub ping_window_ms: u64,

    /// Consecutive heartbeat windows without a client ping before the socket is closed.
    #[arg(long, env = "PING_MAX_MISSES", default_value_t = 2, hide = true)]
    pub ping_max_misses: u32,
}

impl Config {
    pub fn heartbeat(&self) -> Heartbeat {
        Heartbeat {
            window: Duration::from_millis(self.ping_window_ms),
            max_misses: self.ping_max_misses,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Heartbeat {
    pub window: Duration,
    pub max_misses: u32,
}

impl Default for Heartbeat {
    fn default() -> Self {
        Self {
            window: Duration::from_millis(4_000),
            max_misses: 2,
        }
    }
}
