//! Pseudo-terminal sessions. No Tauri dependency.

pub mod args;
pub mod env;
pub mod flow;
pub mod installed;
pub mod job;
pub mod own_shell;
pub mod session;
pub mod shell;
mod typed;

pub use session::{PtyError, PtyManager, StartRequest, TabBusy};
