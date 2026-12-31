//! The commands of `src/lib/contract.ts`.
//!
//! Synchronous commands run on the UI thread, in the order they were sent. Only a few that
//! never block and depend on that order are synchronous; everything else is `async`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::Duration;

use dogear_claude::options;
use dogear_claude::record;
use dogear_claude::version::Asked;
use dogear_core::model::{
    ColorScheme, GroupPatch, Panels, ProfileKind, Seen, Settings, Tab, SHELL_PROFILE_ID,
};
use dogear_core::{builtin_schemes, AreaId, Notice, OpenAt, RegistryError, Side, Snapshot};
use dogear_pty::args::Dialect;
use dogear_pty::{shell, PtyError, StartRequest, TabBusy};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

use crate::appearance::ImportPreview;
use crate::background_tabs::{self, Background, TabBackground};
use crate::claude::{Arguments, Plugin, TabNotice};
use crate::claude_commands::Causes;
use crate::sessions::{self, Composing};
use crate::state::{self, lock, Shared};
use crate::tracker::{Start, TabStatus};
use crate::{close, drop_in, links, window, work_windows};

/// Longest a terminal start waits for the folder to answer.
pub const FOLDER_TIMEOUT: Duration = Duration::from_secs(5);

pub type Answer<T> = Result<T, String>;
pub type Store<'a> = State<'a, Shared>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    snapshot: Snapshot,
    settings: Settings,
    windows_build: u32,
    notices: Vec<Notice>,
    builtin_schemes: Vec<ColorScheme>,
    statuses: Vec<TabStatus>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BusyTab {
    pub tab_id: String,
    pub processes: Vec<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PtyExit {
    tab_id: String,
    generation: u64,
    code: u32,
}

/// What the page is told about a shell that ended. Nothing while Windows ends the session: it
/// closes the tab of a shell that exits with 0, and the saved state must keep that tab.
fn exit_to_report(
    tab_id: String,
    generation: u64,
    code: u32,
    session_ending: bool,
) -> Option<PtyExit> {
    (!session_ending).then_some(PtyExit {
        tab_id,
        generation,
        code,
    })
}

pub async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Answer<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())
}

fn changed(
    app: &Store<'_>,
    f: impl FnOnce(&mut dogear_core::model::State) -> Result<(), RegistryError>,
) -> Answer<Snapshot> {
    app.change(f).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn app_bootstrap(handle: AppHandle, app: Store<'_>) -> Answer<Bootstrap> {
    let app = app.inner().clone();
    blocking(move || {
        work_windows::destroy_all(&handle);
        app.reset_page();
        let snapshot = app.snapshot();
        for project in &snapshot.projects {
            app.folders.refresh(&project.path);
        }
        Bootstrap {
            snapshot,
            settings: (*app.settings()).clone(),
            windows_build: windows_version::OsVersion::current().build,
            notices: app.notices(),
            builtin_schemes: builtin_schemes(),
            statuses: app.tracker.statuses(),
        }
    })
    .await
}

#[tauri::command]
pub async fn app_ready(handle: AppHandle) -> bool {
    let maximizes = window::show(&handle);
    // The page has drawn: what the web view made after its drop target was set takes files too.
    if let Some(main) = handle.get_webview_window(window::LABEL) {
        if let Err(error) = drop_in::cover(&main) {
            eprintln!("cannot take dropped files: {error}");
        }
    }
    maximizes
}

#[tauri::command]
pub async fn pick_folder(window: WebviewWindow) -> Answer<Option<String>> {
    blocking(move || {
        window
            .dialog()
            .file()
            .set_parent(&window)
            .blocking_pick_folder()
            .and_then(|folder| folder.into_path().ok())
            .map(|path| path.to_string_lossy().into_owned())
    })
    .await
}

/// What is at each path: `"dir"`, `"file"` or nothing. Asked only about what was dropped on the
/// window, so network paths are looked at too.
#[tauri::command]
pub async fn path_kinds(paths: Vec<String>) -> Answer<Vec<Option<&'static str>>> {
    blocking(move || {
        paths
            .iter()
            .map(|path| {
                let found = std::fs::metadata(path).ok()?;
                Some(if found.is_dir() { "dir" } else { "file" })
            })
            .collect()
    })
    .await
}

/// The same, but only of what is on this machine, so that it can be asked while the files are
/// still in the air; null says nothing about the rest.
#[tauri::command]
pub async fn path_kinds_local(paths: Vec<PathBuf>) -> Answer<Vec<Option<dogear_files::EntryKind>>> {
    blocking(move || dogear_files::local_kinds(&paths)).await
}

#[tauri::command]
pub async fn project_add(app: Store<'_>, path: String, group_id: Option<Uuid>) -> Answer<Snapshot> {
    let snapshot = changed(&app, |s| s.add_project_in(&path, group_id).map(drop))?;
    refresh_active(&app, &snapshot);
    Ok(snapshot)
}

pub fn refresh_active(app: &Store<'_>, snapshot: &Snapshot) {
    let active = snapshot
        .projects
        .iter()
        .find(|p| Some(p.id) == snapshot.active_project_id);
    if let Some(project) = active {
        app.folders.refresh(&project.path);
    }
}

#[tauri::command]
pub async fn project_rename(app: Store<'_>, id: Uuid, name: String) -> Answer<Snapshot> {
    changed(&app, |s| s.rename_project(id, &name))
}

#[tauri::command]
pub async fn project_remove(app: Store<'_>, id: Uuid) -> Answer<Snapshot> {
    closing(&app, |s| s.remove_project(id).map(drop))
}

#[tauri::command]
pub async fn project_activate(app: Store<'_>, id: Uuid) -> Answer<Snapshot> {
    let snapshot = changed(&app, |s| s.activate_project(id))?;
    refresh_active(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn project_move(
    app: Store<'_>,
    id: Uuid,
    group_id: Option<Uuid>,
    before_project_id: Option<Uuid>,
) -> Answer<Snapshot> {
    changed(&app, |s| s.move_project(id, group_id, before_project_id))
}

#[tauri::command]
pub async fn project_group_create(
    app: Store<'_>,
    name: String,
    color: Option<String>,
    project_ids: Vec<Uuid>,
) -> Answer<Snapshot> {
    changed(&app, |s| {
        s.create_project_group(&name, color.as_deref(), &project_ids)
            .map(drop)
    })
}

#[tauri::command]
pub async fn project_group_update(app: Store<'_>, id: Uuid, patch: GroupPatch) -> Answer<Snapshot> {
    changed(&app, |s| s.update_project_group(id, patch))
}

#[tauri::command]
pub async fn project_group_delete(app: Store<'_>, id: Uuid) -> Answer<Snapshot> {
    changed(&app, |s| s.delete_project_group(id))
}

#[tauri::command]
pub async fn project_group_move(
    app: Store<'_>,
    id: Uuid,
    before_project_id: Option<Uuid>,
) -> Answer<Snapshot> {
    changed(&app, |s| s.move_project_group(id, before_project_id))
}

fn check_folder(app: &Shared, folder: &str) -> Answer<()> {
    folder_answer(app.folders.check(folder, FOLDER_TIMEOUT), folder)
}

fn folder_answer(found: Option<bool>, folder: &str) -> Answer<()> {
    match found {
        Some(true) => Ok(()),
        Some(false) => Err(format!("working folder does not exist: {folder}")),
        None => Err(format!("the folder is not responding: {folder}")),
    }
}

/// Where a terminal starts. With a `project` folder, a tab whose own folder is gone starts there.
fn start_folder(
    cwd: &str,
    project: Option<&str>,
    check: impl Fn(&str) -> Option<bool>,
) -> Answer<String> {
    let found = check(cwd);
    if found == Some(false) {
        if let Some(project) = project.filter(|dir| check(dir) == Some(true)) {
            return Ok(project.to_string());
        }
    }
    folder_answer(found, cwd).map(|()| cwd.to_string())
}

/// Whether a tab whose folder is gone may start in its project's instead. A Claude
/// conversation belongs to its folder, and while the settings are not understood only
/// the built-in shell is known not to be Claude.
fn may_move(settings: &Settings, understood: bool, tab: &Tab) -> bool {
    if tab.profile_id == SHELL_PROFILE_ID {
        return true;
    }
    if !understood {
        return false;
    }
    match settings.profiles.iter().find(|p| p.id == tab.profile_id) {
        Some(profile) => profile.kind != ProfileKind::Claude,
        None => tab.claude_session_id.is_none() && !tab.had_conversation,
    }
}

/// What the page is told a start is, which decides what of the screen is saved.
/// A tab whose own shell is its profile's program is a shell like any other.
fn start_kind(claude: bool, command: bool, own_shell: bool) -> &'static str {
    match (claude, command && !own_shell) {
        (true, _) => "claude",
        (false, true) => "command",
        (false, false) => "plain",
    }
}

#[tauri::command]
pub async fn tab_create(
    app: Store<'_>,
    project_id: Uuid,
    profile_id: Option<String>,
    group_id: Option<Uuid>,
    cwd: Option<String>,
    at: Option<OpenAt>,
) -> Answer<Snapshot> {
    if let Some(folder) = cwd.clone() {
        let app = app.inner().clone();
        blocking(move || {
            if !std::path::Path::new(&folder).is_absolute() {
                return Err(format!("not a full path: {folder}"));
            }
            check_folder(&app, &folder)
        })
        .await??;
    }
    let settings = app.settings();
    let default = &settings.default_profile_id;
    let profile = profile_id.as_deref().unwrap_or(default);
    changed(&app, |s| {
        let at = at.unwrap_or_default();
        let tab = s.create_tab_at(project_id, Some(profile), default, group_id, at)?;
        if let Some(folder) = &cwd {
            s.set_tab_folder(tab, folder)?;
        }
        if sessions::is_claude(&settings, profile) {
            s.record_claude_profile(project_id, profile)?;
        }
        Ok(())
    })
}

#[tauri::command]
pub async fn tab_close(app: Store<'_>, id: Uuid) -> Answer<Snapshot> {
    closing(&app, |s| s.close_tab(id))
}

/// `tab_id` is chosen by the page, which needs it before the tab is there. A path that is
/// open already shows that tab instead.
#[tauri::command]
pub async fn file_tab_open(
    app: Store<'_>,
    project_id: Uuid,
    path: String,
    group_id: Option<Uuid>,
    tab_id: Uuid,
    at: Option<OpenAt>,
) -> Answer<Snapshot> {
    // Before the path is stored, which trims it.
    dogear_files::exact_name(std::path::Path::new(&path)).map_err(|e| e.to_string())?;
    let snapshot = changed(&app, |s| {
        s.open_file_at(project_id, &path, group_id, tab_id, at.unwrap_or_default())
            .map(drop)
    })?;
    refresh_active(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn file_tab_view(
    app: Store<'_>,
    tab_id: Uuid,
    line: u32,
    column: u32,
    top_line: u32,
) -> Answer<()> {
    changed(&app, |s| s.set_file_view(tab_id, line, column, top_line)).map(drop)
}

#[tauri::command]
pub async fn file_tabs_renamed(app: Store<'_>, from: String, to: String) -> Answer<Snapshot> {
    changed(&app, |s| s.rename_files(&from, &to))
}

#[tauri::command]
pub async fn tab_activate(app: Store<'_>, id: Uuid) -> Answer<Snapshot> {
    changed(&app, |s| s.activate_tab(id))
}

/// `tab` takes the half of the pane of `target` on that side.
#[tauri::command]
pub async fn pane_split(app: Store<'_>, target: Uuid, side: Side, tab: Uuid) -> Answer<Snapshot> {
    changed(&app, |s| s.split_pane(target, side, tab))
}

/// `tab` is shown in the pane of `target`; two tabs on screen change places.
#[tauri::command]
pub async fn pane_place(app: Store<'_>, target: Uuid, tab: Uuid) -> Answer<Snapshot> {
    changed(&app, |s| s.place_tab(target, tab))
}

/// The tab stays open.
#[tauri::command]
pub async fn pane_close(app: Store<'_>, tab: Uuid) -> Answer<Snapshot> {
    changed(&app, |s| s.close_pane(tab))
}

/// `path` leads from the root of the area's tree to the split.
#[tauri::command]
pub async fn panes_resize(
    app: Store<'_>,
    area: AreaId,
    path: Vec<usize>,
    sizes: Vec<f64>,
) -> Answer<Snapshot> {
    changed(&app, |s| s.resize_panes(area, &path, &sizes))
}

#[tauri::command]
pub async fn tab_rename(app: Store<'_>, id: Uuid, title: Option<String>) -> Answer<Snapshot> {
    changed(&app, |s| s.rename_tab(id, title.as_deref()))
}

#[tauri::command]
pub async fn tab_seen(app: Store<'_>, id: Uuid, seen: Option<Seen>) -> Answer<Snapshot> {
    changed(&app, |s| s.set_tab_seen(id, seen))
}

#[tauri::command]
pub async fn tab_move(
    app: Store<'_>,
    id: Uuid,
    group_id: Option<Uuid>,
    before_tab_id: Option<Uuid>,
) -> Answer<Snapshot> {
    changed(&app, |s| s.move_tab(id, group_id, before_tab_id))
}

/// Applies `f` and returns the tabs that are no longer there.
fn gone(
    state: &mut dogear_core::model::State,
    f: impl FnOnce(&mut dogear_core::model::State) -> Result<(), RegistryError>,
) -> Result<Vec<Uuid>, RegistryError> {
    let ids = |state: &dogear_core::model::State| -> Vec<Uuid> {
        let tabs = state.projects.iter().flat_map(|p| &p.tabs);
        tabs.map(|tab| tab.id).collect()
    };
    let mut closed = ids(state);
    f(state)?;
    let stayed: HashSet<Uuid> = ids(state).into_iter().collect();
    closed.retain(|id| !stayed.contains(id));
    Ok(closed)
}

/// Every road that closes tabs: what `f` takes out of the state is ended.
fn closing(
    app: &Store<'_>,
    f: impl FnOnce(&mut dogear_core::model::State) -> Result<(), RegistryError>,
) -> Answer<Snapshot> {
    let mut closed = Vec::new();
    let snapshot = changed(app, |s| {
        closed = gone(s, f)?;
        Ok(())
    })?;
    end_tabs(app, &closed);
    Ok(snapshot)
}

/// The tabs are gone from the state: their records, drafts and terminals go too.
fn end_tabs(app: &Shared, ids: &[Uuid]) {
    for &id in ids {
        let tab = id.to_string();
        // Before the record goes: it names the session Claude is in now.
        if let Some(session) = record::read(&app.state_dir, &tab).and_then(|r| r.session_id) {
            app.ptys.hold(&tab, &session);
        }
        app.forget_tab(id);
        app.ptys.kill(&tab);
    }
}

#[tauri::command]
pub async fn tabs_close(app: Store<'_>, ids: Vec<Uuid>) -> Answer<Snapshot> {
    closing(&app, |s| s.close_tabs(&ids))
}

#[tauri::command]
pub async fn group_create(
    app: Store<'_>,
    project_id: Uuid,
    name: String,
    color: Option<String>,
    tab_ids: Vec<Uuid>,
) -> Answer<Snapshot> {
    changed(&app, |s| {
        s.create_group(project_id, &name, color.as_deref(), &tab_ids)
            .map(drop)
    })
}

/// The fields come in one object: as arguments of their own, `color: null` could
/// not be told from a color that was not given.
#[tauri::command]
pub async fn group_update(app: Store<'_>, id: Uuid, patch: GroupPatch) -> Answer<Snapshot> {
    changed(&app, |s| s.update_group(id, patch))
}

#[tauri::command]
pub async fn group_delete(app: Store<'_>, id: Uuid) -> Answer<Snapshot> {
    changed(&app, |s| s.delete_group(id))
}

#[tauri::command]
pub async fn group_close(app: Store<'_>, id: Uuid, tab_ids: Vec<Uuid>) -> Answer<Snapshot> {
    closing(&app, |s| s.close_group(id, &tab_ids).map(drop))
}

#[tauri::command]
pub async fn group_move(app: Store<'_>, id: Uuid, before_tab_id: Option<Uuid>) -> Answer<Snapshot> {
    changed(&app, |s| s.move_group(id, before_tab_id))
}

#[tauri::command]
pub async fn appearance_import_preview(app: Store<'_>) -> Answer<Option<ImportPreview>> {
    let app = app.inner().clone();
    blocking(move || app.wt.preview()).await
}

#[tauri::command]
pub async fn panels_set(app: Store<'_>, panels: Panels) -> Answer<Snapshot> {
    changed(&app, |s| {
        s.set_panels(panels);
        Ok(())
    })
}

/// Synchronous, so that a later number never loses to an earlier one.
#[tauri::command]
pub fn window_badge(window: WebviewWindow, waiting: u32, asking: bool) -> Answer<()> {
    window::set_badge(&window, waiting, asking).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pty_start(
    handle: AppHandle,
    tab_id: Uuid,
    generation: u64,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
) -> Answer<&'static str> {
    let app = handle.state::<Shared>().inner().clone();
    // Read without waiting: a start that hangs must not hold up the async workers.
    let page = app.page.current();
    blocking(move || {
        let tab = app
            .tab(tab_id)
            .ok_or_else(|| format!("unknown tab: {tab_id}"))?;
        if tab.file.is_some() {
            return Err(format!("not a terminal tab: {tab_id}"));
        }
        let (settings, understood) = app.settings_in_use();
        let project = may_move(&settings, understood, &tab)
            .then(|| app.project_folder(tab_id))
            .flatten();
        let folder = start_folder(&tab.cwd, project.as_deref(), |dir| {
            app.folders.check(dir, FOLDER_TIMEOUT)
        })?;
        let id = tab_id.to_string();
        // What the hook recorded wins over the stored state.
        let record = record::read(&app.state_dir, &id);
        let fields = sessions::fields_of(&settings, &tab.profile_id);
        let program = sessions::claude_program(&settings, &tab.profile_id)
            .filter(|_| understood)
            .map(|(command, env)| (command, app.ptys.environment(&env)));
        // A profile with fields gets its line built below, once it is known
        // what it starts.
        let mut plugin = Plugin::default();
        let ours = match (&fields, &program) {
            (Some(_), Some((command, env))) => {
                plugin = app.claude.plugin(Asked::Program(command), env);
                Arguments {
                    files_failed: plugin.files_failed,
                    outdated: plugin.outdated,
                    ..Arguments::default()
                }
            }
            (None, Some((command, env))) => {
                app.claude
                    .arguments(command, settings.shell.as_deref(), env)
            }
            _ => Arguments::default(),
        };
        let mut plan = sessions::plan(
            &app.claude.dir,
            &settings,
            &tab,
            record.as_ref(),
            &ours.text,
        );
        let foreign = plan
            .launch
            .resumed
            .then(|| app.store.read(|state| state.clone()))
            .and_then(|state| app.foreign_folder(&state, &tab, record.as_ref()));
        let elsewhere = plan
            .session
            .as_ref()
            .filter(|_| foreign.is_none())
            .and_then(|s| s.id.as_deref())
            .and_then(|session| app.session_holder(tab_id, session));
        if elsewhere.is_some() || foreign.is_some() {
            plan.without_the_session();
            // The record would bring the session back at the next start. One that
            // stays is met by the same rule.
            let _ = record::remove(&app.state_dir, &id);
        }
        let cwd = plan
            .ran_in
            .clone()
            .filter(|dir| app.folders.check(dir, FOLDER_TIMEOUT) == Some(true))
            .unwrap_or(folder);
        // Defaults in place of the file would start Claude without what the
        // profile there says.
        let mut refused = match understood {
            true => None,
            false => plan.without_claude().map(String::from),
        };
        if let (Some(fields), Some((command, env)), true) =
            (fields, &program, plan.launch.command.is_some())
        {
            let path = env
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
                .map(|(_, value)| value.as_os_str())
                .unwrap_or_default();
            // Without a shell the start fails and says why.
            if let Some(shell) = shell::resolve(settings.shell.as_deref(), path) {
                let capabilities = app.claude.capabilities(Asked::Program(command), env);
                let session = plan.session.as_ref().and_then(|s| s.id.as_deref());
                let names = plan.env.iter().map(|(name, _)| name.as_str());
                let added =
                    options::interface_variable(fields.options, names, capabilities.as_ref());
                let line = sessions::prepare(&Composing {
                    fields,
                    state_dir: &app.state_dir,
                    plugin_dir: plugin.dir.as_deref(),
                    resume_id: session.filter(|_| plan.launch.resumed),
                    capabilities: capabilities.as_ref(),
                    shell: &shell,
                    env,
                    cwd: Path::new(&cwd),
                });
                match line {
                    Ok(line) => {
                        plan.launch.command = Some(line);
                        plan.env.extend(added);
                    }
                    // Never started without what the profile says.
                    Err(why) => {
                        refused = Some(why);
                        plan.launch.command = None;
                        plan.launch.resumed = false;
                        plan.launch.notice = None;
                    }
                }
            }
        }
        // A session that runs in the background is not resumed: Claude Code would refuse.
        let attaching = lock(&app.attaching).remove(&tab_id);
        let (mut background, mut ask, mut attach) = (None, None, false);
        let session = plan.session.as_ref().and_then(|s| s.id.as_deref());
        let found = session
            .filter(|_| plan.launch.command.is_some())
            .and_then(|id| {
                let tab = Tab {
                    claude_session_id: Some(id.to_string()),
                    ..tab.clone()
                };
                background_tabs::find(&app, &tab, record.as_ref())
            });
        if let Some(found) = found {
            let job = found.job_id.clone().unwrap_or_default();
            let program = background_tabs::program(&app, &tab);
            let line = attaching
                .then(|| {
                    let path = program
                        .env
                        .iter()
                        .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
                        .map(|(_, value)| value.as_os_str())
                        .unwrap_or_default();
                    let shell = shell::resolve(settings.shell.as_deref(), path)?;
                    background_tabs::attach_line(&program, &job, Dialect::of(&shell))
                })
                .flatten();
            attach = line.is_some();
            ask = (!attach).then(|| program.name.clone());
            plan.launch.command = line;
            plan.launch.resumed = false;
            plan.launch.notice = None;
            background = Some(Background {
                job,
                activity: background_tabs::activity(&found),
                said: found.activity,
                attached: attach,
            });
        }
        let start = Start {
            resumed: plan.launch.resumed,
            claude: plan.session.is_some() && plan.launch.command.is_some(),
            attach,
            background: background.clone(),
            causes: Causes {
                outdated: ours.outdated.is_some(),
                files: ours.files_failed,
                no_args: plan.launch.no_args,
            },
        };
        // Its program is the tab's shell, so the tab is a shell tab like any other.
        let own_shell = sessions::own_shell(&settings, &tab.profile_id);
        let kind = start_kind(
            start.claude,
            plan.launch.command.is_some(),
            own_shell.is_some(),
        );
        if let Some(snapshot) = plan
            .session
            .as_ref()
            .and_then(|s| app.set_session(tab_id, s))
        {
            let _ = handle.emit("snapshot", snapshot);
        }
        let resumed_id = plan
            .session
            .as_ref()
            .and_then(|s| s.id.clone())
            .filter(|_| start.claude);
        let request = StartRequest {
            tab_id: id.clone(),
            generation,
            cols,
            rows,
            cwd: cwd.into(),
            shell: settings.shell.clone(),
            command: plan.launch.command.clone(),
            own_shell,
            env: plan.env,
            state_dir: app.state_dir.clone(),
            session: resumed_id,
        };
        let (exited, exit_id) = (handle.clone(), id.clone());
        let tracked = app.clone();
        let started = app.page.if_current(page, || {
            // Before the new events: what an old Claude still writes is not this one's.
            app.ptys.end_older(&id, generation);
            if let Some(session) = &request.session {
                app.ptys.wait_for_session(session);
            }
            if plan.session.is_some() {
                app.tracker
                    .register(&app.state_dir, tab_id, generation, start.clone());
            }
            let started = app.ptys.start(
                request,
                move |bytes| {
                    let _ = on_data.send(InvokeResponseBody::Raw(bytes));
                },
                move |code| {
                    tracked.tracker.ended(tab_id, generation);
                    let ending = state::session_ending();
                    if let Some(exit) = exit_to_report(exit_id, generation, code, ending) {
                        let _ = exited.emit("pty-exit", exit);
                    }
                },
            );
            if started.is_err() {
                app.tracker.failed(tab_id, generation);
            }
            started
        });
        let Some(started) = started else {
            return Ok(kind); // the page that asked is gone
        };
        match started {
            // Nothing to say: the window is on its way out.
            Err(PtyError::Closing) => return Ok(kind),
            other => other.map_err(|e| e.to_string())?,
        }
        // Closed while it was starting.
        if app.tab(tab_id).is_none() {
            app.forget_tab(tab_id);
            app.ptys.kill(&id);
            return Ok(kind);
        }
        if background.is_some() {
            let told = TabBackground {
                tab_id: id.clone(),
                background,
                ask,
            };
            let _ = handle.emit("tab-background", told);
        }
        if let Some(notice) = plan.launch.notice {
            let notice = TabNotice {
                code: notice.code(),
                detail: String::new(),
                tab_id: id.clone(),
            };
            let _ = handle.emit("notice", notice);
        }
        if let Some(why) = refused {
            let notice = TabNotice {
                code: "claude_not_started",
                detail: why,
                tab_id: id.clone(),
            };
            let _ = handle.emit("notice", notice);
        }
        let taken = elsewhere.map(|holder| ("session_elsewhere", holder.to_string()));
        let taken = taken.or(foreign.map(|folder| ("session_foreign", folder)));
        if let Some((code, detail)) = taken {
            let notice = TabNotice {
                code,
                detail,
                tab_id: id,
            };
            let _ = handle.emit("notice", notice);
        }
        if let Some(version) = ours.outdated.filter(|_| start.claude) {
            if !app.claude.outdated_said.swap(true, Ordering::SeqCst) {
                let notice = Notice {
                    code: "claude_outdated".into(),
                    detail: version.to_string(),
                };
                let _ = handle.emit("notice", notice);
            }
        }
        Ok(kind)
    })
    .await?
}

#[tauri::command]
pub fn pty_write(app: Store<'_>, request: Request<'_>) -> Answer<()> {
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .ok_or_else(|| format!("missing header {name}"))
    };
    let tab_id = header("x-tab")?;
    let generation = header("x-generation")?
        .parse()
        .map_err(|_| "invalid generation")?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("terminal input must be sent as bytes".into());
    };
    // Enter or a digit, as one key press sends it: perhaps the answer to a dialog.
    if matches!(bytes.as_slice(), b"\r" | [b'1'..=b'9']) {
        app.tracker.answered(tab_id, generation);
    }
    app.ptys.write(tab_id, generation, bytes.clone());
    Ok(())
}

#[tauri::command]
pub async fn pty_resize(
    app: Store<'_>,
    tab_id: String,
    generation: u64,
    cols: u16,
    rows: u16,
) -> Answer<()> {
    app.ptys.resize(&tab_id, generation, cols, rows);
    Ok(())
}

#[tauri::command]
pub fn pty_ack(app: Store<'_>, tab_id: String, generation: u64, bytes: usize) {
    app.ptys.ack(&tab_id, generation, bytes);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    text: String,
    saved_at: u64,
}

#[tauri::command]
pub async fn history_load(app: Store<'_>, tab_id: Uuid) -> Answer<Option<History>> {
    let app = app.inner().clone();
    blocking(move || {
        app.history_load(tab_id).map(|saved| History {
            text: saved.text,
            saved_at: saved.saved_at,
        })
    })
    .await
}

#[tauri::command]
pub async fn history_save(app: Store<'_>, request: Request<'_>) -> Answer<()> {
    let tab_id = request
        .headers()
        .get("x-tab")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or("missing header x-tab")?;
    let InvokeBody::Raw(text) = request.body() else {
        return Err("the history must be sent as bytes".into());
    };
    let (app, text) = (app.inner().clone(), text.clone());
    blocking(move || app.history_save(tab_id, &text))
        .await?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn history_clear(app: Store<'_>) -> Answer<()> {
    let app = app.inner().clone();
    blocking(move || app.history_clear())
        .await?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn history_flushed(app: Store<'_>) -> Answer<()> {
    app.history.flushed();
    Ok(())
}

pub fn busy_tabs(app: &Shared, tab_ids: &[String]) -> Vec<BusyTab> {
    listed(app.ptys.busy(tab_ids))
}

fn listed(busy: Vec<TabBusy>) -> Vec<BusyTab> {
    busy.into_iter()
        .map(|busy| BusyTab {
            tab_id: busy.tab_id,
            processes: busy.processes,
        })
        .collect()
}

#[tauri::command]
pub async fn pty_busy(
    app: Store<'_>,
    tab_ids: Vec<String>,
    // The page's regular look, which may be answered from the last one.
    poll: Option<bool>,
) -> Answer<Vec<BusyTab>> {
    let app = app.inner().clone();
    blocking(move || match poll {
        Some(true) => listed(app.ptys.busy_polled(&tab_ids)),
        _ => busy_tabs(&app, &tab_ids),
    })
    .await
}

#[tauri::command]
pub async fn open_url(handle: AppHandle, url: String) -> Answer<()> {
    let url = links::web_url(&url)?;
    blocking(move || {
        handle
            .opener()
            .open_url(url, None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await?
}

/// Fails when the state can not be saved: switched off at the start, or the disk refuses it.
/// What the page keeps for the next start depends on it.
#[tauri::command]
pub async fn state_persist(app: Store<'_>) -> Answer<()> {
    let app = app.inner().clone();
    blocking(move || state::persist(&app.store)).await?
}

#[tauri::command]
pub async fn close_ack(app: Store<'_>, round: u64) -> Answer<()> {
    close::ack(&app, round);
    Ok(())
}

#[tauri::command]
pub async fn close_confirm(handle: AppHandle, round: u64) {
    let confirmed = close::confirm_from_page(&handle.state::<Shared>(), round);
    if confirmed {
        let _ = blocking(move || state::exit(&handle)).await;
    }
}

#[tauri::command]
pub async fn close_cancel(app: Store<'_>, round: u64) -> Answer<()> {
    close::cancel(&app, round);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shell_tab_whose_folder_is_gone_starts_in_its_project() {
        let check = |folder: &str| match folder {
            r"C:\gone" => Some(false),
            r"C:\silent" => None,
            _ => Some(true),
        };
        let start = |cwd, project| start_folder(cwd, project, check);
        assert_eq!(start(r"C:\p\sub", Some(r"C:\p")).unwrap(), r"C:\p\sub");
        assert_eq!(start(r"C:\gone", Some(r"C:\p")).unwrap(), r"C:\p");
        for (cwd, project) in [
            (r"C:\gone", None),
            (r"C:\gone", Some(r"C:\gone")),
            (r"C:\silent", Some(r"C:\p")),
        ] {
            assert!(start(cwd, project).is_err(), "{cwd} {project:?}");
        }
    }

    #[test]
    fn a_tab_with_a_shell_of_its_own_saves_its_screen_as_a_shell_tab_does() {
        assert_eq!(start_kind(false, false, false), "plain");
        assert_eq!(start_kind(false, true, true), "plain");
        assert_eq!(start_kind(false, true, false), "command");
        assert_eq!(start_kind(true, true, false), "claude");
    }

    #[test]
    fn only_a_tab_known_to_be_no_claude_tab_leaves_its_folder() {
        let tab = |profile: &str, session: Option<&str>, talked: bool| Tab {
            profile_id: profile.into(),
            claude_session_id: session.map(String::from),
            had_conversation: talked,
            ..Tab::default()
        };
        let settings = Settings::default();
        let moves = |tab: Tab, understood| may_move(&settings, understood, &tab);
        assert!(moves(tab(SHELL_PROFILE_ID, None, false), true));
        assert!(moves(tab(SHELL_PROFILE_ID, None, false), false));
        // A deleted profile: the tab comes back as a shell.
        assert!(moves(tab("gone", None, false), true));
        assert!(!moves(tab("gone", Some("s"), false), true));
        assert!(!moves(tab("gone", None, true), true));
        assert!(!moves(tab("claude", None, false), true));
        // A profile whose program is the tab's shell moves as Shell does.
        use dogear_core::model::Profile;
        let mut own = Settings::default();
        own.profiles.push(Profile {
            id: "bash".into(),
            command: Some("bash".into()),
            own_shell: true,
            ..Profile::default()
        });
        assert!(may_move(&own, true, &tab("bash", None, false)));
        // Not understood: the settings are the defaults and say nothing of the file's profiles.
        assert!(!moves(tab("work", None, false), false));
        assert!(!moves(tab("claude", None, false), false));
    }

    use crate::state::{remove_draft, DRAFTS_DIR};
    use dogear_core::model::State;

    #[test]
    fn every_road_that_closes_tabs_drops_their_drafts_and_no_other() {
        let dir = tempfile::tempdir().unwrap();
        let drafts = dir.path().join(DRAFTS_DIR);
        std::fs::create_dir(&drafts).unwrap();
        let mut state = State::default();
        let (a, b) = (
            state.add_project(r"C:\a").unwrap(),
            state.add_project(r"C:\b").unwrap(),
        );
        let open = |state: &mut State, project, name: &str| {
            let id = Uuid::new_v4();
            let path = format!(r"C:\f\{name}");
            state.open_file(project, &path, None, id).unwrap();
            std::fs::write(drafts.join(format!("{id}.json")), "{}").unwrap();
            id
        };
        let one = open(&mut state, a, "1");
        let two = open(&mut state, a, "2");
        let grouped = open(&mut state, a, "3");
        let in_project = open(&mut state, b, "4");
        let stays = open(&mut state, a, "5");
        let terminal = state.create_tab(a, None, SHELL_PROFILE_ID).unwrap();
        let group = state.create_group(a, "g", None, &[grouped]).unwrap();
        let left = |id: Uuid| drafts.join(format!("{id}.json")).exists();

        type Road<'a> = Box<dyn FnOnce(&mut State) -> Result<(), RegistryError> + 'a>;
        let roads: [(Road, Uuid); 4] = [
            (Box::new(|s| s.close_tab(one)), one),
            (Box::new(|s| s.close_tabs(&[two])), two),
            (
                Box::new(|s| s.close_group(group, &[grouped]).map(drop)),
                grouped,
            ),
            (Box::new(|s| s.remove_project(b).map(drop)), in_project),
        ];
        for (road, closed) in roads {
            let ids = gone(&mut state, road).unwrap();
            assert_eq!(ids, [closed]);
            ids.iter().for_each(|&id| remove_draft(dir.path(), id));
            assert!(!left(closed) && left(stays));
        }
        assert!(gone(&mut state, |s| s.close_tabs(&[stays, Uuid::new_v4()])).is_err());
        assert_eq!(
            gone(&mut state, |s| s.close_tab(terminal)).unwrap(),
            [terminal]
        );
        assert!(left(stays));
    }

    #[test]
    fn a_shell_that_ends_with_the_windows_session_is_not_reported() {
        assert!(exit_to_report("t".into(), 1, 0, true).is_none());
        let exit = exit_to_report("t".into(), 2, 7, false).unwrap();
        assert_eq!((exit.generation, exit.code), (2, 7));
    }
}
