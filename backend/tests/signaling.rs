use std::net::SocketAddr;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};
use webdrop::api::build_router;
use webdrop::config::Heartbeat;
use webdrop::state::AppState;

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn spawn_server(heartbeat: Heartbeat) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = build_router(AppState::new(heartbeat));
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    addr
}

async fn connect(addr: SocketAddr, query: &str) -> Ws {
    let (ws, _) = connect_async(format!("ws://{addr}/api/v2/ws?{query}"))
        .await
        .unwrap();
    ws
}

async fn recv(ws: &mut Ws) -> Value {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(2), ws.next())
            .await
            .expect("timed out waiting for frame")
            .expect("stream ended")
            .unwrap();
        if let Message::Text(text) = msg {
            return serde_json::from_str(&text).unwrap();
        }
    }
}

async fn send(ws: &mut Ws, v: Value) {
    ws.send(Message::Text(v.to_string().into())).await.unwrap();
}

async fn close_code(ws: &mut Ws) -> u16 {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(3), ws.next())
            .await
            .expect("timed out waiting for close")
            .expect("stream ended without close frame")
            .unwrap();
        if let Message::Close(Some(frame)) = msg {
            return u16::from(frame.code);
        }
    }
}

#[tokio::test]
async fn presence_and_signal_forwarding() {
    let addr = spawn_server(Heartbeat::default()).await;

    let mut a = connect(addr, "user=brave-fox&room=ABC123").await;
    let welcome = recv(&mut a).await;
    assert_eq!(
        welcome,
        json!({ "type": "welcome", "room": "ABC123", "peerId": "ABC123-brave-fox", "peers": [] })
    );

    let mut b = connect(addr, "user=Calm-Owl&room=ABC123").await;
    let welcome = recv(&mut b).await;
    assert_eq!(welcome["peerId"], "ABC123-calm-owl");
    assert_eq!(welcome["peers"], json!(["ABC123-brave-fox"]));
    assert_eq!(
        recv(&mut a).await,
        json!({ "type": "peer.join", "peerId": "ABC123-calm-owl" })
    );

    send(
        &mut a,
        json!({ "type": "signal", "to": "ABC123-calm-owl", "body": { "type": "offer", "sdp": "x" } }),
    )
    .await;
    assert_eq!(
        recv(&mut b).await,
        json!({ "type": "signal", "from": "ABC123-brave-fox", "body": { "type": "offer", "sdp": "x" } })
    );

    send(&mut b, json!({ "type": "peers" })).await;
    assert_eq!(
        recv(&mut b).await,
        json!({ "type": "peers", "peers": ["ABC123-brave-fox"] })
    );

    send(&mut b, json!({ "type": "ping" })).await;
    assert_eq!(recv(&mut b).await, json!({ "type": "pong" }));

    b.close(None).await.unwrap();
    assert_eq!(
        recv(&mut a).await,
        json!({ "type": "peer.leave", "peerId": "ABC123-calm-owl" })
    );
}

#[tokio::test]
async fn default_room_comes_from_forwarded_subnet() {
    let addr = spawn_server(Heartbeat::default()).await;
    let mut req = format!("ws://{addr}/api/v2/ws?user=brave-fox&room=bad")
        .into_client_request()
        .unwrap();
    req.headers_mut()
        .insert("x-forwarded-for", "192.168.1.42".parse().unwrap());
    let (mut ws, _) = connect_async(req).await.unwrap();
    let welcome = recv(&mut ws).await;
    assert_eq!(welcome["room"], "S7ZFTA");
    assert_eq!(welcome["peerId"], "S7ZFTA-brave-fox");
}

#[tokio::test]
async fn rejects_invalid_user_and_duplicate_username() {
    let addr = spawn_server(Heartbeat::default()).await;

    let mut bad = connect(addr, "user=nope&room=ABC123").await;
    assert_eq!(close_code(&mut bad).await, 4000);

    let mut first = connect(addr, "user=brave-fox&room=ABC123").await;
    recv(&mut first).await;
    let mut dup = connect(addr, "user=brave-fox&room=ABC123").await;
    assert_eq!(close_code(&mut dup).await, 4002);
}

#[tokio::test]
async fn closes_silent_clients_after_missed_pings() {
    let addr = spawn_server(Heartbeat {
        window: Duration::from_millis(100),
        max_misses: 2,
    })
    .await;
    let mut ws = connect(addr, "user=brave-fox&room=ABC123").await;
    recv(&mut ws).await;
    assert_eq!(close_code(&mut ws).await, 4003);
}

#[tokio::test]
async fn health_and_unknown_api_routes() {
    let addr = spawn_server(Heartbeat::default()).await;
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let body = http_get(&mut stream, "/api/health").await;
    assert!(body.starts_with("HTTP/1.1 200"), "{body}");
    assert!(body.contains(r#""status":"ok""#), "{body}");

    let mut stream = TcpStream::connect(addr).await.unwrap();
    assert!(http_get(&mut stream, "/api/nope")
        .await
        .starts_with("HTTP/1.1 404"));
}

async fn http_get(stream: &mut TcpStream, path: &str) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    stream
        .write_all(
            format!("GET {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").as_bytes(),
        )
        .await
        .unwrap();
    let mut out = String::new();
    stream.read_to_string(&mut out).await.unwrap();
    out
}
