use std::path::PathBuf;

fn main() {
    // `rust-embed` needs the folder to exist at compile time; drop a stub page in
    // so `cargo build --features embed-frontend` works before the first Vite build.
    if std::env::var_os("CARGO_FEATURE_EMBED_FRONTEND").is_some() {
        let dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../frontend/dist");
        if !dist.exists() {
            let _ = std::fs::create_dir_all(&dist);
            let _ = std::fs::write(
                dist.join("index.html"),
                b"<!doctype html><html><body>Run <code>npm run build:frontend</code> then rebuild.</body></html>\n",
            );
        }
        println!("cargo:rerun-if-changed=../frontend/dist");
    }
}
