//! Wire frames on `/api/v2/ws` (protocol v3).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Opaque `offer` / `answer` / `ice` payload, including the browser's `attemptId`.
pub type SignalBody = Map<String, Value>;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ClientFrame {
    Signal { to: String, body: SignalBody },
    Peers,
    Ping,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all_fields = "camelCase")]
pub enum ServerFrame {
    #[serde(rename = "welcome")]
    Welcome {
        room: String,
        peer_id: String,
        peers: Vec<String>,
    },
    #[serde(rename = "peer.join")]
    PeerJoin { peer_id: String },
    #[serde(rename = "peer.leave")]
    PeerLeave { peer_id: String },
    #[serde(rename = "peers")]
    Peers { peers: Vec<String> },
    #[serde(rename = "signal")]
    Signal { from: String, body: SignalBody },
    #[serde(rename = "pong")]
    Pong,
}

impl ServerFrame {
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("server frames always serialize")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn server_frames_match_wire_format() {
        let welcome = ServerFrame::Welcome {
            room: "ABC123".into(),
            peer_id: "ABC123-brave-fox".into(),
            peers: vec!["ABC123-calm-owl".into()],
        };
        assert_eq!(
            serde_json::to_value(&welcome).unwrap(),
            json!({ "type": "welcome", "room": "ABC123", "peerId": "ABC123-brave-fox", "peers": ["ABC123-calm-owl"] })
        );
        assert_eq!(
            serde_json::to_value(ServerFrame::PeerJoin {
                peer_id: "p".into()
            })
            .unwrap(),
            json!({ "type": "peer.join", "peerId": "p" })
        );
        assert_eq!(
            serde_json::to_value(ServerFrame::Pong).unwrap(),
            json!({ "type": "pong" })
        );
    }

    #[test]
    fn routing_preserves_the_negotiation_attempt() {
        let body = json!({ "type": "ice", "attemptId": "dial-2", "candidate": {} });
        let frame = json!({ "type": "signal", "to": "peer", "body": body });
        let ClientFrame::Signal { body: payload, .. } = serde_json::from_value(frame).unwrap()
        else {
            panic!("expected signal");
        };
        let forwarded = ServerFrame::Signal {
            from: "sender".into(),
            body: payload,
        };
        assert_eq!(serde_json::to_value(forwarded).unwrap()["body"], body);
    }

    #[test]
    fn client_frames_parse_and_reject_bad_bodies() {
        let parse = |v: Value| serde_json::from_value::<ClientFrame>(v);
        assert!(matches!(
            parse(json!({ "type": "signal", "to": "x", "body": { "type": "ice" } })),
            Ok(ClientFrame::Signal { .. })
        ));
        assert!(matches!(
            parse(json!({ "type": "peers" })),
            Ok(ClientFrame::Peers)
        ));
        assert!(matches!(
            parse(json!({ "type": "ping" })),
            Ok(ClientFrame::Ping)
        ));
        assert!(parse(json!({ "type": "signal", "to": "x", "body": [] })).is_err());
        assert!(parse(json!({ "type": "signal", "to": "x", "body": null })).is_err());
        assert!(parse(json!({ "type": "signal", "to": 1, "body": {} })).is_err());
        assert!(parse(json!({ "type": "nope" })).is_err());
    }
}
