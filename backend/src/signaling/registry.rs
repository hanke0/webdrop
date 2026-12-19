//! In-memory room roster: room id → peer id → live socket outbox.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use tokio::sync::mpsc;

use super::protocol::ServerFrame;

/// Serialized frames queued for one socket's writer.
pub type Outbox = mpsc::UnboundedSender<String>;

struct Member {
    conn_id: u64,
    outbox: Outbox,
}

#[derive(Debug, PartialEq, Eq)]
pub struct UsernameInUse;

/// Proof of membership; required to leave so a stale socket cannot evict its replacement.
#[derive(Debug)]
pub struct Membership {
    pub room: String,
    pub peer_id: String,
    conn_id: u64,
}

#[derive(Default)]
pub struct Registry {
    rooms: Mutex<HashMap<String, BTreeMap<String, Member>>>,
    next_conn_id: AtomicU64,
}

impl Registry {
    /// Adds `peer_id` to `room`, announces it to the others and returns their ids.
    pub fn join(
        &self,
        room: &str,
        peer_id: &str,
        outbox: Outbox,
    ) -> Result<(Membership, Vec<String>), UsernameInUse> {
        let mut rooms = self.rooms.lock().expect("registry poisoned");
        let members = rooms.entry(room.to_owned()).or_default();
        if members.get(peer_id).is_some_and(|m| !m.outbox.is_closed()) {
            return Err(UsernameInUse);
        }

        let conn_id = self.next_conn_id.fetch_add(1, Ordering::Relaxed);
        members.insert(peer_id.to_owned(), Member { conn_id, outbox });

        let join = ServerFrame::PeerJoin {
            peer_id: peer_id.to_owned(),
        }
        .to_json();
        let others = members
            .iter()
            .filter(|(id, _)| id.as_str() != peer_id)
            .map(|(id, m)| {
                let _ = m.outbox.send(join.clone());
                id.clone()
            })
            .collect();

        let membership = Membership {
            room: room.to_owned(),
            peer_id: peer_id.to_owned(),
            conn_id,
        };
        Ok((membership, others))
    }

    /// Removes the member (if still current), announces the departure and drops empty rooms.
    pub fn leave(&self, membership: &Membership) {
        let mut rooms = self.rooms.lock().expect("registry poisoned");
        let Some(members) = rooms.get_mut(&membership.room) else {
            return;
        };
        if members
            .get(&membership.peer_id)
            .is_none_or(|m| m.conn_id != membership.conn_id)
        {
            return;
        }
        members.remove(&membership.peer_id);
        if members.is_empty() {
            rooms.remove(&membership.room);
            return;
        }
        let leave = ServerFrame::PeerLeave {
            peer_id: membership.peer_id.clone(),
        }
        .to_json();
        for m in members.values() {
            let _ = m.outbox.send(leave.clone());
        }
    }

    /// Peer ids in `room`, excluding `except`.
    pub fn peers(&self, room: &str, except: &str) -> Vec<String> {
        let rooms = self.rooms.lock().expect("registry poisoned");
        rooms
            .get(room)
            .map(|members| {
                members
                    .keys()
                    .filter(|id| id.as_str() != except)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Queues `frame` for `peer_id` in `room`; silently dropped if the peer is gone.
    pub fn send_to(&self, room: &str, peer_id: &str, frame: &ServerFrame) {
        let rooms = self.rooms.lock().expect("registry poisoned");
        if let Some(m) = rooms.get(room).and_then(|members| members.get(peer_id)) {
            let _ = m.outbox.send(frame.to_json());
        }
    }

    pub fn room_count(&self) -> usize {
        self.rooms.lock().expect("registry poisoned").len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outbox() -> (Outbox, mpsc::UnboundedReceiver<String>) {
        mpsc::unbounded_channel()
    }

    #[test]
    fn join_announces_and_leave_cleans_up() {
        let reg = Registry::default();
        let (a_tx, mut a_rx) = outbox();
        let (b_tx, _b_rx) = outbox();

        let (a, peers) = reg.join("R", "R-a", a_tx).unwrap();
        assert!(peers.is_empty());
        let (b, peers) = reg.join("R", "R-b", b_tx).unwrap();
        assert_eq!(peers, ["R-a"]);
        assert_eq!(
            a_rx.try_recv().unwrap(),
            r#"{"type":"peer.join","peerId":"R-b"}"#
        );

        reg.leave(&b);
        assert_eq!(
            a_rx.try_recv().unwrap(),
            r#"{"type":"peer.leave","peerId":"R-b"}"#
        );
        reg.leave(&a);
        assert_eq!(reg.room_count(), 0);
    }

    #[test]
    fn duplicate_live_username_is_rejected_but_stale_is_replaced() {
        let reg = Registry::default();
        let (tx1, rx1) = outbox();
        let (stale, _) = reg.join("R", "R-a", tx1).unwrap();

        let (tx2, _rx2) = outbox();
        assert_eq!(reg.join("R", "R-a", tx2).unwrap_err(), UsernameInUse);

        drop(rx1);
        let (tx3, _rx3) = outbox();
        let (fresh, _) = reg.join("R", "R-a", tx3).unwrap();

        reg.leave(&stale);
        assert_eq!(reg.peers("R", ""), ["R-a"]);
        reg.leave(&fresh);
        assert!(reg.peers("R", "").is_empty());
    }
}
