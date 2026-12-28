//! Pseudo-terminal sessions. No Tauri dependency.

pub mod args;
pub mod env;
pub mod flow;
pub mod job;
pub mod session;
pub mod shell;

pub use session::{PtyError, PtyManager, StartRequest, TabBusy};
