//! One signaling socket: admission, message loop, heartbeat, teardown.

use axum::extract::ws::{CloseFrame, Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio::time::{interval_at, Instant, MissedTickBehavior};

use super::protocol::{ClientFrame, ServerFrame};
use super::registry::UsernameInUse;
use super::{is_valid_user, CLOSE_BAD_REQUEST, CLOSE_PING_TIMEOUT, CLOSE_USERNAME_IN_USE};
use crate::state::AppState;

/// Who is connecting, resolved from the upgrade request.
#[derive(Debug)]
pub struct Admission {
    pub user: String,
    pub room: String,
}

pub async fn run(mut socket: WebSocket, state: AppState, admission: Admission) {
    let user = admission.user.to_lowercase();
    if !is_valid_user(&user) {
        close(&mut socket, CLOSE_BAD_REQUEST, "invalid user").await;
        return;
    }
    let room = admission.room;
    let peer_id = format!("{room}-{user}");

    let (outbox, mut inbox) = mpsc::unbounded_channel();
    let (membership, peers) = match state.registry.join(&room, &peer_id, outbox) {
        Ok(joined) => joined,
        Err(UsernameInUse) => {
            close(&mut socket, CLOSE_USERNAME_IN_USE, "username_in_use").await;
            return;
        }
    };
    tracing::info!(%peer_id, "peer joined");

    let welcome = ServerFrame::Welcome {
        room: room.clone(),
        peer_id: peer_id.clone(),
        peers,
    };
    let (mut sink, mut stream) = socket.split();
    let heartbeat = state.heartbeat;
    let mut ticker = interval_at(Instant::now() + heartbeat.window, heartbeat.window);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut last_ping = Instant::now();
    let mut missed = 0u32;

    if sink.send(text(welcome.to_json())).await.is_ok() {
        loop {
            tokio::select! {
                Some(frame) = inbox.recv() => {
                    if sink.send(text(frame)).await.is_err() {
                        break;
                    }
                }
                incoming = stream.next() => {
                    let raw = match incoming {
                        Some(Ok(Message::Text(raw))) => raw,
                        Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                        Some(Ok(_)) => continue,
                    };
                    let Ok(frame) = serde_json::from_str::<ClientFrame>(&raw) else {
                        continue;
                    };
                    let reply = match frame {
                        ClientFrame::Signal { to, body } => {
                            let forward = ServerFrame::Signal { from: peer_id.clone(), body };
                            state.registry.send_to(&room, &to, &forward);
                            None
                        }
                        ClientFrame::Peers => Some(ServerFrame::Peers {
                            peers: state.registry.peers(&room, &peer_id),
                        }),
                        ClientFrame::Ping => {
                            last_ping = Instant::now();
                            missed = 0;
                            Some(ServerFrame::Pong)
                        }
                    };
                    if let Some(reply) = reply {
                        if sink.send(text(reply.to_json())).await.is_err() {
                            break;
                        }
                    }
                }
                _ = ticker.tick() => {
                    if last_ping.elapsed() < heartbeat.window {
                        missed = 0;
                        continue;
                    }
                    missed += 1;
                    if missed >= heartbeat.max_misses {
                        tracing::info!(%peer_id, "ping timeout");
                        let _ = sink.send(close_frame(CLOSE_PING_TIMEOUT, "ping_timeout")).await;
                        break;
                    }
                }
            }
        }
    }

    drop(inbox);
    state.registry.leave(&membership);
    tracing::info!(%peer_id, "peer left");
}

fn text(s: String) -> Message {
    Message::Text(s.into())
}

fn close_frame(code: u16, reason: &'static str) -> Message {
    Message::Close(Some(CloseFrame {
        code,
        reason: reason.into(),
    }))
}

async fn close(socket: &mut WebSocket, code: u16, reason: &'static str) {
    let _ = socket.send(close_frame(code, reason)).await;
}
