//! Unified presence + WebRTC signaling over a single WebSocket (`/api/v2/ws`).
//!
//! The server only brokers rosters and forwards opaque SDP / ICE bodies between
//! peers in the same room; chat and file payloads never pass through it.

pub mod lan_room;
pub mod protocol;
pub mod registry;
pub mod session;

/// Malformed `user` query parameter.
pub const CLOSE_BAD_REQUEST: u16 = 4000;
/// Another live socket already holds this username in the room.
pub const CLOSE_USERNAME_IN_USE: u16 = 4002;
/// Client stopped sending `{ "type": "ping" }`.
pub const CLOSE_PING_TIMEOUT: u16 = 4003;

/// Signaling frames are small (SDP / ICE); cap them to bound parse cost.
pub const MAX_MESSAGE_BYTES: usize = 64 * 1024;

/// `adjective-noun`, lowercase.
pub fn is_valid_user(user: &str) -> bool {
    if user.len() > 60 {
        return false;
    }
    let Some((a, b)) = user.split_once('-') else {
        return false;
    };
    let word = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_lowercase());
    word(a) && word(b)
}

/// Six characters of `A-Z0-9`.
pub fn is_valid_room(room: &str) -> bool {
    room.len() == 6
        && room
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_validation() {
        assert!(is_valid_user("brave-fox"));
        assert!(!is_valid_user("Brave-fox"));
        assert!(!is_valid_user("brave"));
        assert!(!is_valid_user("brave-"));
        assert!(!is_valid_user("-fox"));
        assert!(!is_valid_user("brave-fox-x"));
        assert!(!is_valid_user("brave-f0x"));
        assert!(!is_valid_user(&format!("{}-fox", "a".repeat(57))));
    }

    #[test]
    fn room_validation() {
        assert!(is_valid_room("ABC123"));
        assert!(!is_valid_room("abc123"));
        assert!(!is_valid_room("ABC12"));
        assert!(!is_valid_room("ABC1234"));
        assert!(!is_valid_room("ABC-12"));
    }
}
