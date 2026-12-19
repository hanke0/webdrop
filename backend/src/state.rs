use std::sync::Arc;

use crate::config::Heartbeat;
use crate::signaling::registry::Registry;

#[derive(Clone, Default)]
pub struct AppState {
    pub registry: Arc<Registry>,
    pub heartbeat: Heartbeat,
}

impl AppState {
    pub fn new(heartbeat: Heartbeat) -> Self {
        Self {
            registry: Arc::default(),
            heartbeat,
        }
    }
}
