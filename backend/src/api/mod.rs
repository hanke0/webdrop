#[cfg(feature = "embed-frontend")]
mod embed;
mod handlers;
mod router;

pub use router::build_router;
