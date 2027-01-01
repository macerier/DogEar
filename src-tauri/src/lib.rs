//! DogEar: the Tauri application around `dogear-core` and `dogear-pty`.

mod about;
mod appearance;
mod background_tabs;
mod badge;
mod claude;
mod claude_commands;
mod close;
mod commands;
mod drag_out;
mod drop_in;
#[cfg(feature = "e2e")]
mod e2e_drag;
mod files;
mod folders;
mod geometry;
mod history;
mod instance;
mod links;
mod open_default;
mod profiles;
mod recycle;
mod same_project;
mod session_delete;
mod session_search;
mod sessions;
mod state;
mod tracker;
mod update;
mod whats_new;
mod window;
mod work_windows;

use std::ffi::OsString;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::{Duration, Instant};

use dogear_core::{copy_old_state, LockError, Notice, StateLock};
use tauri::{Manager, RunEvent};
use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;
use windows_sys::Win32::System::LibraryLoader::{
    SetDefaultDllDirectories, LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    MessageBoxW, MB_ICONWARNING, MB_OK, MB_SETFOREGROUND,
};

use crate::instance::Location;

pub fn run() {
    let inherited = harden_process();
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let location = match instance::state_location(&args, std::env::var_os("APPDATA")) {
        Ok(location) => location,
        Err(message) => fail(&message),
    };

    let claude_dir = match instance::folder_flag(&args, "--claude-dir") {
        Ok(folder) => folder,
        Err(message) => fail(&message),
    };

    let wt_settings = match instance::folder_flag(&args, "--wt-settings") {
        Ok(file) => file,
        Err(message) => fail(&message),
    };
    let local_appdata = std::env::var_os("LOCALAPPDATA").map(Into::into);
    let wt = appearance::WtSettings::new(wt_settings, local_appdata, location.is_default);

    let mut context = tauri::generate_context!();
    if let Some(suffix) = location.identifier_suffix() {
        context.config_mut().identifier.push_str(&suffix);
    }
    let opener = tauri_plugin_opener::Builder::new()
        .open_js_links_on_click(false)
        .build();

    let app = tauri::Builder::default()
        // First, so that a second instance leaves before doing anything else.
        .plugin(tauri_plugin_single_instance::init(|handle, _, _| {
            if let Some(app) = handle.try_state::<state::Shared>() {
                // A closing application: a new one once it has gone.
                if app.exiting.load(Ordering::SeqCst) {
                    app.launch_again.store(true, Ordering::SeqCst);
                }
                // Not the window that is going away.
                if app.leaving.load(Ordering::SeqCst) {
                    return;
                }
            }
            window::bring_to_front(handle);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(opener)
        .invoke_handler(tauri::generate_handler![
            commands::app_bootstrap,
            commands::app_ready,
            commands::pick_folder,
            profiles::pick_file,
            profiles::profile_preview,
            profiles::claude_capabilities,
            profiles::shells_found,
            profiles::profiles_export,
            profiles::profiles_import_read,
            commands::path_kinds,
            commands::path_kinds_local,
            drag_out::drag_out,
            files::copy_check,
            files::copy_into,
            files::copy_progress,
            files::copy_cancel,
            #[cfg(feature = "e2e")]
            e2e_drag::e2e_drag,
            #[cfg(feature = "e2e")]
            e2e_drag::e2e_drag_pointer,
            commands::project_add,
            commands::project_rename,
            commands::project_remove,
            commands::project_activate,
            commands::project_move,
            commands::project_group_create,
            commands::project_group_update,
            commands::project_group_delete,
            commands::project_group_move,
            commands::tab_create,
            commands::tab_close,
            commands::file_tab_open,
            commands::file_tab_view,
            commands::file_tabs_renamed,
            commands::tab_activate,
            commands::pane_split,
            commands::pane_place,
            commands::pane_close,
            commands::panes_resize,
            work_windows::tab_to_window,
            work_windows::tab_drop_outside,
            work_windows::window_at,
            work_windows::tab_to_main,
            work_windows::window_ready,
            work_windows::window_tab_move,
            work_windows::window_close,
            work_windows::window_destroy,
            work_windows::window_focus,
            work_windows::window_title,
            commands::tab_rename,
            commands::tab_seen,
            commands::tab_move,
            commands::tabs_close,
            commands::group_create,
            commands::group_update,
            commands::group_delete,
            commands::group_close,
            commands::group_move,
            commands::appearance_import_preview,
            commands::panels_set,
            commands::window_badge,
            commands::pty_start,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_ack,
            commands::pty_busy,
            commands::open_url,
            background_tabs::background_sessions,
            background_tabs::background_stop,
            background_tabs::background_attach,
            commands::state_persist,
            about::about_info,
            about::about_claude,
            about::data_folder_open,
            about::update_check,
            commands::close_ack,
            commands::close_confirm,
            commands::close_cancel,
            commands::history_load,
            commands::history_save,
            commands::history_clear,
            commands::history_flushed,
            claude_commands::settings_save,
            claude_commands::shells_available,
            claude_commands::hook_status,
            claude_commands::hook_preview,
            claude_commands::hook_apply,
            claude_commands::sessions_list,
            claude_commands::session_open,
            session_delete::sessions_delete_plan,
            session_delete::sessions_delete,
            session_delete::session_reveal,
            session_search::sessions_search,
            session_search::sessions_search_cancel,
            files::dir_list,
            files::file_open,
            files::image_read,
            files::file_stamp,
            files::file_save,
            files::file_create,
            files::path_rename,
            files::path_recycle,
            files::path_reveal,
            open_default::path_open_default,
            files::files_watch,
            files::quick_open_start,
            files::quick_open_query,
            files::quick_open_end,
            files::paths_resolve,
            files::draft_load,
            files::draft_save,
            files::draft_delete,
        ])
        .on_window_event(window::on_event)
        .setup(move |app| {
            // Before the lock, which creates the folder.
            let not_copied = take_over_old_state(&location);
            let lock = acquire(&location);
            let state = state::App::load(
                app.handle(),
                location.dir.clone(),
                lock,
                inherited,
                claude_dir,
                wt,
                not_copied,
            );
            tracker::spawn(state.clone(), app.handle().clone());
            app.manage(state);
            app.manage(work_windows::Shown::default());
            app.manage(session_search::Searches::default());
            app.manage(files::Files::new(app.handle(), &location.dir));
            window::create(app.handle(), &location)?;
            if let Some(window) = app.get_webview_window(window::LABEL) {
                drag_out::install(&window)?;
            }
            Ok(())
        })
        .build(context);

    match app {
        Ok(app) => app.run(|handle, event| {
            // Also reached when Windows ends the session: no dialog then, only the save.
            if let RunEvent::Exit = event {
                if let Some(app) = handle.try_state::<state::Shared>() {
                    app.shutdown();
                }
                files::close(handle);
                session_search::close(handle);
                // The single-instance guard is let go by now; the new process waits for the
                // state folder.
                if let Some(app) = handle.try_state::<state::Shared>() {
                    if app.launch_again.load(Ordering::SeqCst) && !state::session_ending() {
                        launch_again(&app.inherited);
                    }
                }
            }
        }),
        Err(error) => fail(&format!("Cannot start: {error}")),
    }
}

fn launch_again(inherited: &[(OsString, OsString)]) {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let _ = std::process::Command::new(exe)
        .args(std::env::args_os().skip(1))
        .env_clear()
        .envs(inherited.iter().map(|(name, value)| (name, value)))
        .spawn();
}

/// Must run before anything else in the process. Returns the environment as it was found,
/// which is what terminals inherit.
fn harden_process() -> Vec<(OsString, OsString)> {
    let inherited: Vec<_> = std::env::vars_os().collect();
    // SAFETY: plain calls without pointers.
    unsafe {
        // Libraries loaded by name, such as `conpty.dll`, come only from the folder of the exe
        // and from System32, never from the current folder or `PATH`.
        SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);
        // The "ignore Ctrl+C" flag is inherited by child processes. If our parent set it,
        // Ctrl+C would not work in any terminal started by the application.
        SetConsoleCtrlHandler(None, 0);
    }
    // WebView2 reads these itself and would open a debugging port for whoever set them.
    if !cfg!(feature = "e2e") {
        for name in webview_variables(&inherited) {
            std::env::remove_var(name);
        }
    }
    inherited
}

fn webview_variables(vars: &[(OsString, OsString)]) -> Vec<OsString> {
    vars.iter()
        .map(|(name, _)| name)
        .filter(|name| {
            name.to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("WEBVIEW2_")
        })
        .cloned()
        .collect()
}

/// Copies what the application saved under its old name, once. A copy that
/// fails leaves the application empty, which it has to say.
fn take_over_old_state(location: &Location) -> Option<Notice> {
    let old = location.old_dir.as_deref()?;
    let error = copy_old_state(old, &location.dir).err()?;
    Some(Notice {
        code: "old_state_not_copied".into(),
        detail: format!("{error}. New data folder: {}", location.dir.display()),
    })
}

/// The lock of the state folder. A second instance has normally left by now; this covers one
/// the single-instance guard did not see.
fn acquire(location: &Location) -> StateLock {
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match StateLock::acquire(&location.dir) {
            Ok(lock) => return lock,
            // The previous instance may still be on its way out.
            Err(LockError::Held) if Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(100));
            }
            Err(error) => fail(&format!("{error}:\n{}", location.dir.display())),
        }
    }
}

/// There is no console to write to.
fn fail(message: &str) -> ! {
    let wide = |text: &str| -> Vec<u16> { text.encode_utf16().chain([0]).collect() };
    let (text, title) = (wide(message), wide("DogEar"));
    // SAFETY: two terminated strings that outlive the call.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONWARNING | MB_SETFOREGROUND,
        );
    }
    std::process::exit(2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_users_webview_variables_are_kept_for_terminals() {
        let vars: Vec<(OsString, OsString)> = [("Path", "p"), ("WebView2_User_Data_Folder", "d")]
            .map(|(n, v)| (n.into(), v.into()))
            .into();
        assert_eq!(webview_variables(&vars), ["WebView2_User_Data_Folder"]);
        // What terminals inherit is taken before the removal.
        std::env::set_var("WEBVIEW2_DOGEAR_TEST", "mine");
        let inherited = harden_process();
        assert!(inherited
            .iter()
            .any(|(n, v)| n == "WEBVIEW2_DOGEAR_TEST" && v == "mine"));
        assert!(std::env::var_os("WEBVIEW2_DOGEAR_TEST").is_none() || cfg!(feature = "e2e"));
    }
}
