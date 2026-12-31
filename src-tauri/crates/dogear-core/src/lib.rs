//! Persisted data of the application: model, storage and registry. No UI dependency.

mod atomic;
mod grouped;
mod history;
mod json;
pub mod jsonc;
mod load;
mod lock;
pub mod model;
mod notice;
mod old_state;
mod panes;
mod paths;
mod pe;
mod registry;
mod schemes;
mod sections;
mod settings;
mod snapshot;
mod store;
mod windows;
mod wt_import;

pub use atomic::{write_atomic, RetryPolicy};
pub use history::{
    clear_history, end_history, keep_history_of, load_history, remove_history, save_history,
    SavedHistory, HISTORY_DIR, HISTORY_MAX_BYTES,
};
pub use load::{load_state, load_state_with, LoadOptions, LoadOutcome, LoadedState, STATE_FILE};
pub use lock::{LockError, StateLock, LOCK_FILE};
pub use notice::Notice;
pub use old_state::copy_old_state;
pub use panes::{
    activate, close_pane, leave, place, resize, split, Axis, PaneError, PaneNode, Side,
};
pub use paths::{normalize_path, path_key};
pub use pe::{subsystem, SUBSYSTEM_CONSOLE, SUBSYSTEM_GUI};
pub use registry::RegistryError;
pub use schemes::{builtin_schemes, DEFAULT_SCHEME};
pub use settings::{
    load_settings, save_settings, LoadedSettings, SettingsError, RESERVED_ENV_PREFIXES,
    SETTINGS_FILE,
};
pub use snapshot::{Snapshot, SnapshotProject};
pub use store::{StateStore, StoreOptions};
pub use windows::{AreaId, OpenAt, WindowTarget, WorkWindow};
pub use wt_import::{apply_import, find_wt_settings, import_appearance, Appearance};
