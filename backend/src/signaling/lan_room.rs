//! Default room derivation: peers on the same LAN segment land in the same room.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use axum::http::HeaderMap;
use base64::Engine;
use md5::{Digest, Md5};

/// Client IP from proxy headers, falling back to the TCP peer address.
///
/// `X-Real-IP` and `X-Forwarded-For` are trusted as-is. That is only safe behind
/// a trusted reverse proxy; when exposed directly, clients can spoof them to
/// land in any LAN room.
pub fn client_ip(headers: &HeaderMap, peer: SocketAddr) -> String {
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    header("x-real-ip")
        .or_else(|| {
            header("x-forwarded-for")
                .and_then(|v| v.split(',').next())
                .map(str::trim)
        })
        .map(str::to_owned)
        .unwrap_or_else(|| peer.ip().to_string())
}

pub fn default_room(headers: &HeaderMap, peer: SocketAddr) -> String {
    room_code_from_seed(&subnet_seed(&client_ip(headers, peer)))
}

/// Stable seed per LAN segment: private / loopback / link-local IPv4 → /24,
/// public IPv4 → full address, IPv6 → /64, `::1` → loopback bucket.
pub fn subnet_seed(raw: &str) -> String {
    let mut ip = raw.trim();
    if let Some(pct) = ip.find('%') {
        ip = &ip[..pct];
    }
    if ip.is_empty() {
        return "unknown".into();
    }
    let addr = match ip.parse::<IpAddr>() {
        Ok(IpAddr::V6(v6)) => v6.to_ipv4_mapped().map_or(IpAddr::V6(v6), IpAddr::V4),
        Ok(addr) => addr,
        Err(_) => return format!("v6:{ip}"),
    };
    match addr {
        IpAddr::V4(v4) => {
            let [a, b, c, d] = v4.octets();
            if is_lan_v4(v4) {
                format!("v4:{a}.{b}.{c}.0")
            } else {
                format!("v4:{a}.{b}.{c}.{d}")
            }
        }
        IpAddr::V6(v6) if v6.is_loopback() => "v6:loopback".into(),
        IpAddr::V6(v6) => {
            let s = v6.segments();
            format!("v6:{:04x}:{:04x}:{:04x}:{:04x}::", s[0], s[1], s[2], s[3])
        }
    }
}

fn is_lan_v4(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.is_loopback() || ip.is_link_local()
}

/// Six-character room code: base64(MD5(seed)) uppercased, with `+ / =` mapped to `0 1 2`.
pub fn room_code_from_seed(seed: &str) -> String {
    let digest = Md5::digest(seed.as_bytes());
    let encoded = base64::engine::general_purpose::STANDARD.encode(digest);
    encoded
        .chars()
        .take(6)
        .map(|c| match c {
            '+' => '0',
            '/' => '1',
            '=' => '2',
            c => c.to_ascii_uppercase(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeds_by_subnet() {
        assert_eq!(subnet_seed("192.168.1.42"), "v4:192.168.1.0");
        assert_eq!(subnet_seed("10.2.3.4"), "v4:10.2.3.0");
        assert_eq!(subnet_seed("172.20.1.9"), "v4:172.20.1.0");
        assert_eq!(subnet_seed("172.32.1.9"), "v4:172.32.1.9");
        assert_eq!(subnet_seed("127.0.0.1"), "v4:127.0.0.0");
        assert_eq!(subnet_seed("169.254.7.7"), "v4:169.254.7.0");
        assert_eq!(subnet_seed("8.8.8.8"), "v4:8.8.8.8");
        assert_eq!(subnet_seed("::ffff:192.168.1.5"), "v4:192.168.1.0");
        assert_eq!(subnet_seed("::1"), "v6:loopback");
        assert_eq!(subnet_seed("fe80::1%eth0"), "v6:fe80:0000:0000:0000::");
        assert_eq!(subnet_seed("2001:db8:a:b:c::1"), "v6:2001:0db8:000a:000b::");
        assert_eq!(subnet_seed(""), "unknown");
        assert_eq!(subnet_seed("garbage"), "v6:garbage");
    }

    /// Reference values from the original Node implementation.
    #[test]
    fn room_codes_match_node_reference() {
        assert_eq!(room_code_from_seed("v4:192.168.1.0"), "S7ZFTA");
        assert_eq!(room_code_from_seed("v6:loopback"), "B5SGCC");
        assert_eq!(room_code_from_seed("unknown"), "RZIDYE");
        assert_eq!(room_code_from_seed("v4:8.8.8.8"), "BCGYLL");
        assert_eq!(room_code_from_seed("v6:fe80:0000:0000:0000::"), "LKJX7D");
        assert_eq!(room_code_from_seed("v4:10.0.0.0"), "DD15GA");
    }

    #[test]
    fn client_ip_prefers_proxy_headers() {
        let peer: SocketAddr = "127.0.0.1:5000".parse().unwrap();
        let mut headers = HeaderMap::new();
        assert_eq!(client_ip(&headers, peer), "127.0.0.1");

        headers.insert("x-forwarded-for", "10.0.0.7, 172.16.0.1".parse().unwrap());
        assert_eq!(client_ip(&headers, peer), "10.0.0.7");

        headers.insert("x-real-ip", "192.168.9.9".parse().unwrap());
        assert_eq!(client_ip(&headers, peer), "192.168.9.9");
    }
}
