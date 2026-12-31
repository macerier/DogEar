//! What the application knows about Claude Code: the session hook and its
//! records, the entry in `settings.json`, resuming and transcripts.
//!
//! Every folder is a parameter: nothing here finds the real Claude folder by itself.

pub mod ancestry;
pub mod background;
pub mod capabilities;
pub mod events;
pub mod hook_config;
pub mod launch;
pub mod options;
pub mod owner;
pub mod profile_files;
pub mod record;
pub mod resume_watch;
pub mod search;
pub mod session_files;
pub mod status;
pub mod transcripts;
pub mod version;
