use std::net::SocketAddr;

use axum::extract::{ConnectInfo, Query, State, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};

use crate::signaling::session::{self, Admission};
use crate::signaling::{is_valid_room, lan_room, MAX_MESSAGE_BYTES};
use crate::state::AppState;

#[derive(Serialize)]
pub struct Health {
    status: &'static str,
    version: &'static str,
}

pub async fn health() -> Json<Health> {
    Json(Health {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
    })
}

#[derive(Deserialize)]
pub struct WsParams {
    #[serde(default)]
    user: String,
    #[serde(default)]
    room: String,
}

/// `GET /api/v2/ws?user=<adj-noun>[&room=<ABC123>]`
///
/// The upgrade is always accepted so that admission failures reach the browser
/// as WebSocket close codes rather than an opaque HTTP error.
pub async fn signaling_ws(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<WsParams>,
) -> Response {
    let room = if is_valid_room(&params.room) {
        params.room
    } else {
        lan_room::default_room(&headers, peer)
    };
    let admission = Admission {
        user: params.user,
        room,
    };
    ws.max_message_size(MAX_MESSAGE_BYTES)
        .max_frame_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| session::run(socket, state, admission))
}

pub async fn api_not_found() -> impl IntoResponse {
    (StatusCode::NOT_FOUND, "not found")
}
