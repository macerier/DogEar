//! What a tab knows about its Claude session and what it starts with. No Tauri, no threads.

use std::collections::BTreeSet;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use dogear_claude::capabilities::Capabilities;
use dogear_claude::launch::{self, find_transcript, in_folder_of, Launch, LaunchInput};
use dogear_claude::options::{self, BuildInput, Problem, EXECUTABLE};
use dogear_claude::profile_files::{clean_up, profile_dir, write_files, ProfileFile};
use dogear_claude::record::SessionRecord;
use dogear_claude::transcripts::{first_cwd, TitleFollower};
use dogear_core::model::{
    ClaudeOptions, Profile, ProfileKind, Settings, State, Tab, SHELL_PROFILE_ID,
};
use dogear_pty::args::{resolve_program, Dialect};
use dogear_pty::shell::Shell;
use uuid::Uuid;

/// The part of a tab that follows its Claude session.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TabSession {
    pub id: Option<String>,
    pub title: Option<String>,
    pub had_conversation: bool,
}

impl TabSession {
    pub fn of(tab: &Tab) -> Self {
        Self {
            id: tab.claude_session_id.clone(),
            title: tab.session_title.clone(),
            had_conversation: tab.had_conversation,
        }
    }

    /// What the tab holds once the hook's record is taken into account. The record wins; a
    /// different session has no title and no conversation yet.
    pub fn after(self, record: Option<&SessionRecord>) -> Self {
        let Some(record) = record else { return self };
        let same = match (&self.id, &record.session_id) {
            (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
            (a, b) => a == b,
        };
        if same {
            return self;
        }
        Self {
            id: record.session_id.clone(),
            ..Self::default()
        }
    }
}

/// The profile of a tab, `None` when it is no longer in the settings.
fn profile_of<'a>(settings: &'a Settings, id: &str) -> Option<&'a Profile> {
    settings.profiles.iter().find(|p| p.id == id)
}

pub fn is_claude(settings: &Settings, profile_id: &str) -> bool {
    profile_of(settings, profile_id).is_some_and(|p| p.kind == ProfileKind::Claude)
}

/// The command and the variables of the profile, when it is one that starts Claude.
pub fn claude_program(
    settings: &Settings,
    profile_id: &str,
) -> Option<(String, Vec<(String, String)>)> {
    profile_of(settings, profile_id)
        .filter(|p| p.kind == ProfileKind::Claude)
        .and_then(|p| {
            let command = match Fields::of(p) {
                Some(fields) => fields.executable.to_string(),
                None => p.command.clone()?,
            };
            Some((command, p.env.clone().into_iter().collect()))
        })
}

/// A Claude profile set up with fields.
pub struct Fields<'a> {
    pub id: &'a str,
    pub options: &'a ClaudeOptions,
    /// A name or a path; empty for `claude`.
    pub executable: &'a str,
}

pub fn fields_of<'a>(settings: &'a Settings, profile_id: &str) -> Option<Fields<'a>> {
    profile_of(settings, profile_id).and_then(Fields::of)
}

impl<'a> Fields<'a> {
    pub fn of(profile: &'a Profile) -> Option<Self> {
        let options = profile.claude_options.as_ref();
        let options = options.filter(|_| profile.kind == ProfileKind::Claude)?;
        Some(Self {
            id: &profile.id,
            options,
            executable: profile.command.as_deref().unwrap_or_default(),
        })
    }
}

/// What building the line of a profile with fields takes.
pub struct Composing<'a> {
    pub fields: Fields<'a>,
    pub state_dir: &'a Path,
    pub plugin_dir: Option<&'a Path>,
    pub resume_id: Option<&'a str>,
    pub capabilities: Option<&'a Capabilities>,
    pub shell: &'a Shell,
    /// The environment of the tab.
    pub env: &'a [(OsString, OsString)],
    pub cwd: &'a Path,
}

/// The line and the files it points at. Writes nothing.
pub fn compose(input: &Composing) -> Result<(String, Vec<ProfileFile>), Problem> {
    let var = |wanted: &str| {
        input
            .env
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(wanted))
            .map(|(_, value)| value.as_os_str())
    };
    let files_dir = profile_dir(input.state_dir, input.fields.id);
    let built = options::build(&BuildInput {
        options: input.fields.options,
        executable: input.fields.executable,
        files_dir: &files_dir,
        plugin_dir: input.plugin_dir,
        resume_id: input.resume_id,
        capabilities: input.capabilities,
    })?;
    let dialect = Dialect::of(input.shell);
    let program = resolve_program(
        &built.executable,
        var("PATH").unwrap_or_default(),
        var("PATHEXT"),
        Some(input.cwd),
        dialect,
    );
    let line = options::line(&built, dialect, program.program)?;
    Ok((line.text, built.files))
}

/// [`compose`], with the files written: the line to run, or why Claude is not
/// to be started, in a sentence that names the field.
pub fn prepare(input: &Composing) -> Result<String, String> {
    let (line, files) = compose(input).map_err(|problem| problem.to_string())?;
    for file in &files {
        write_files(input.state_dir, input.fields.id, std::slice::from_ref(file)).map_err(
            |error| {
                let field = options::file_field(&file.name).label();
                format!("{field}: its file could not be written ({error}).")
            },
        )?;
    }
    Ok(line)
}

/// Removes the files of profiles that no profile needs any more. Only while no
/// session runs.
pub fn clean_up_files(state_dir: &Path, settings: &Settings) -> std::io::Result<()> {
    let current: Vec<(&str, Vec<ProfileFile>)> = settings
        .profiles
        .iter()
        .filter_map(Fields::of)
        .map(|fields| (fields.id, options::files(fields.options)))
        .collect();
    let current: Vec<(&str, &[ProfileFile])> = current
        .iter()
        .map(|(id, files)| (*id, files.as_slice()))
        .collect();
    clean_up(state_dir, &current)
}

/// Brings the Claude tabs of a loaded state up to what the hook last recorded. Returns whether
/// anything changed.
pub fn reconcile(
    state: &mut State,
    settings: &Settings,
    record: impl Fn(Uuid) -> Option<SessionRecord>,
) -> bool {
    let mut changed = false;
    for tab in state.projects.iter_mut().flat_map(|p| &mut p.tabs) {
        if !is_claude(settings, &tab.profile_id) {
            continue;
        }
        let before = TabSession::of(tab);
        let after = before.clone().after(record(tab.id).as_ref());
        if after != before {
            tab.claude_session_id = after.id;
            tab.session_title = after.title;
            tab.had_conversation = after.had_conversation;
            changed = true;
        }
    }
    changed
}

/// The tabs that no longer exist and left a record or events behind.
pub fn orphan_records(state: &State, files: impl IntoIterator<Item = String>) -> Vec<String> {
    let tabs: Vec<String> = state
        .projects
        .iter()
        .flat_map(|p| &p.tabs)
        .map(|t| t.id.to_string())
        .collect();
    let gone: BTreeSet<String> = files
        .into_iter()
        .filter_map(|file| {
            file.strip_suffix(".json")
                .or_else(|| file.strip_suffix(".events"))
                .map(String::from)
        })
        .filter(|id| launch::is_uuid(id) && !tabs.iter().any(|t| t.eq_ignore_ascii_case(id)))
        .collect();
    gone.into_iter().collect()
}

/// What a terminal of a tab starts with.
#[derive(Debug, PartialEq)]
pub struct Plan {
    pub launch: Launch,
    pub env: Vec<(String, String)>,
    /// Set for a Claude profile: what the tab holds from now on.
    pub session: Option<TabSession>,
    /// Where the resumed session ran, when its transcript is not in the folder of the tab's
    /// working folder: the terminal starts there, if that folder still exists.
    pub ran_in: Option<String>,
}

pub fn plan(
    claude_dir: &Path,
    settings: &Settings,
    tab: &Tab,
    record: Option<&SessionRecord>,
    claude_args: &str,
) -> Plan {
    let profile = profile_of(settings, &tab.profile_id)
        .cloned()
        .or_else(|| (tab.profile_id == SHELL_PROFILE_ID).then(Profile::shell));
    let mut session = None;
    let mut transcript = None;
    let claude_command = profile
        .as_ref()
        .filter(|p| p.kind == ProfileKind::Claude)
        .and_then(|p| {
            let bare = p.claude_options.as_ref().map(|_| EXECUTABLE);
            let named = p.command.as_deref();
            named
                .filter(|c| bare.is_none() || !c.trim().is_empty())
                .or(bare)
        });
    let what = match (&profile, claude_command) {
        (None, _) => launch::Profile::Deleted,
        (Some(profile), Some(command)) => {
            let mut now = TabSession::of(tab).after(record);
            let recorded = record.and_then(|r| r.transcript_path.as_deref());
            transcript = now
                .id
                .as_deref()
                .and_then(|id| find_transcript(claude_dir, recorded, &tab.cwd, id));
            now.had_conversation |= transcript.is_some();
            session = Some(now);
            launch::Profile::Claude {
                command,
                resume_template: profile.resume_template.as_deref(),
                launch_template: profile.launch_template.as_deref(),
            }
        }
        (Some(profile), None) => launch::Profile::Plain(profile.command.as_deref()),
    };
    let launch = launch::decide(&LaunchInput {
        profile: what,
        session_id: session.as_ref().and_then(|s| s.id.as_deref()),
        transcript_exists: transcript.is_some(),
        had_conversation: session.as_ref().is_some_and(|s| s.had_conversation),
        claude_args,
    });
    let ran_in = transcript
        .filter(|path| launch.resumed && !in_folder_of(path, &tab.cwd))
        .and_then(|path| {
            let id = session.as_ref()?.id.as_deref()?;
            let there = |cwd: &str| !cwd.is_empty() && in_folder_of(&path, cwd);
            // Only the record of this very session says where it ran, and it may
            // name a folder Claude changed to later.
            record
                .filter(|r| {
                    r.session_id
                        .as_deref()
                        .is_some_and(|other| other.eq_ignore_ascii_case(id))
                })
                .map(|r| r.cwd.clone())
                .filter(|cwd| there(cwd))
                .or_else(|| first_cwd(&path, there))
        });
    Plan {
        ran_in,
        launch,
        env: profile
            .map(|p| p.env.into_iter().collect())
            .unwrap_or_default(),
        session,
    }
}

impl Plan {
    /// While the settings are not understood: what a profile allows is not
    /// known, so a Claude tab is a shell that keeps its session. Says why, when
    /// Claude would have been started.
    pub fn without_claude(&mut self) -> Option<&'static str> {
        self.session.as_ref()?;
        self.launch.command.take()?;
        self.launch.resumed = false;
        self.launch.notice = None;
        Some(
            "settings.json could not be understood or read, so what this profile allows is not \
             known. Correct the file, then restart DogEar or save a setting; the session is kept.",
        )
    }

    /// For a tab whose session another tab has: a plain shell, and from here on
    /// a Claude tab without a session.
    pub fn without_the_session(&mut self) {
        self.launch = Launch {
            command: None,
            resumed: false,
            notice: None,
            no_args: false,
        };
        self.session = Some(TabSession::default());
        self.ran_in = None;
    }
}

/// The tab that has the session `id` in place of `tab_id`: one that is running
/// it, otherwise one that comes before in the order shown.
pub fn holder(
    state: &State,
    settings: &Settings,
    tab_id: Uuid,
    id: &str,
    record: impl Fn(Uuid) -> Option<SessionRecord>,
    running: impl Fn(Uuid) -> bool,
) -> Option<Uuid> {
    let mut before = true;
    let mut earlier = None;
    for tab in state.projects.iter().flat_map(|p| &p.tabs) {
        if tab.id == tab_id {
            before = false;
            continue;
        }
        let has_it = is_claude(settings, &tab.profile_id)
            && TabSession::of(tab)
                .after(record(tab.id).as_ref())
                .id
                .is_some_and(|other| other.eq_ignore_ascii_case(id));
        if !has_it {
            continue;
        }
        if running(tab.id) {
            return Some(tab.id);
        }
        if before {
            earlier = earlier.or(Some(tab.id));
        }
    }
    earlier
}

/// Passes between two searches of every project folder for a transcript that is not where
/// the hook said.
const SEARCH_EVERY: u32 = 10;

/// What is known about the transcript of a running tab's session.
#[derive(Default)]
pub struct Follow {
    id: Option<String>,
    titles: TitleFollower,
    transcript: Option<PathBuf>,
    /// Size and time of the transcript when it was last read.
    stamp: Option<(u64, Option<SystemTime>)>,
    passes: u32,
}

impl Follow {
    /// What the tab holds now, from the record and from what the transcript gained.
    pub fn update(
        &mut self,
        claude_dir: &Path,
        cwd: &str,
        current: TabSession,
        record: Option<&SessionRecord>,
    ) -> TabSession {
        let mut next = current.after(record);
        let Some(id) = next.id.clone() else {
            *self = Self::default();
            return next;
        };
        if self.id.as_deref() != Some(&id) {
            *self = Self {
                id: Some(id.clone()),
                ..Self::default()
            };
        }
        if self.transcript.is_none() {
            let recorded = record.and_then(|r| r.transcript_path.as_deref());
            let there = recorded.is_some_and(|path| Path::new(path).is_file());
            if there || self.passes.is_multiple_of(SEARCH_EVERY) {
                self.transcript = find_transcript(claude_dir, recorded, cwd, &id);
            }
            self.passes = self.passes.wrapping_add(1);
        }
        let Some(path) = &self.transcript else {
            return next;
        };
        let Ok(meta) = fs::metadata(path) else {
            self.transcript = None;
            return next;
        };
        next.had_conversation = true;
        let stamp = Some((meta.len(), meta.modified().ok()));
        if stamp != self.stamp {
            // A failed read is tried again at the next pass.
            if let Ok(title) = self.titles.read(path) {
                self.stamp = stamp;
                next.title = title.or(next.title);
            }
        }
        next
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use dogear_claude::launch::LaunchNotice;
    use dogear_core::model::Project;

    const ONE: &str = "11111111-1111-4111-8111-111111111111";
    const TWO: &str = "22222222-2222-4222-8222-222222222222";

    fn record(id: Option<&str>) -> SessionRecord {
        SessionRecord {
            version: 1,
            session_id: id.map(String::from),
            transcript_path: None,
            cwd: String::new(),
            event: "SessionStart".into(),
            source: None,
            at: 1,
        }
    }

    fn tab(profile: &str, id: Option<&str>) -> Tab {
        Tab {
            profile_id: profile.into(),
            cwd: r"C:\work\demo".into(),
            claude_session_id: id.map(String::from),
            session_title: id.map(|_| "named".into()),
            had_conversation: id.is_some(),
            ..Tab::default()
        }
    }

    fn state(tabs: Vec<Tab>) -> State {
        State {
            projects: vec![Project {
                tabs,
                ..Project::default()
            }],
            ..State::default()
        }
    }

    fn transcript(claude: &Path, id: &str, lines: &str) -> PathBuf {
        let folder = claude.join("projects").join("C--work-demo");
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join(format!("{id}.jsonl"));
        fs::write(&path, lines).unwrap();
        path
    }

    #[test]
    fn the_record_wins_and_a_new_session_starts_bare() {
        let held = TabSession::of(&tab("claude", Some(ONE)));
        assert_eq!(held.clone().after(None), held);
        let upper = record(Some(&ONE.to_uppercase()));
        assert_eq!(held.clone().after(Some(&upper)), held);
        let other = held.clone().after(Some(&record(Some(TWO))));
        assert_eq!(other.id.as_deref(), Some(TWO));
        assert_eq!((other.title, other.had_conversation), (None, false));
        // Claude was left with /exit.
        assert_eq!(held.after(Some(&record(None))), TabSession::default());
    }

    #[test]
    fn an_empty_program_is_claude() {
        let mut settings = Settings::default();
        let mut profile = Profile::claude();
        profile.id = "bare".into();
        profile.command = Some(" ".into());
        profile.claude_options = Some(Default::default());
        settings.profiles.push(profile);
        let planned = plan(Path::new("."), &settings, &tab("bare", None), None, "");
        assert_eq!(planned.launch.command.as_deref(), Some("claude"));
    }

    #[test]
    fn without_understood_settings_claude_is_held_back_and_the_session_kept() {
        let settings = Settings::default();
        let mut planned = plan(
            Path::new("."),
            &settings,
            &tab("claude", Some(ONE)),
            None,
            "",
        );
        assert!(planned.launch.command.is_some());
        assert!(planned.without_claude().is_some());
        assert_eq!(planned.launch.command, None);
        assert!(!planned.launch.resumed);
        assert_eq!(planned.session.unwrap().id.as_deref(), Some(ONE));
        let mut shell = plan(Path::new("."), &settings, &tab("shell", None), None, "");
        assert_eq!(shell.without_claude(), None);
    }

    #[test]
    fn only_claude_tabs_are_reconciled() {
        let settings = Settings::default();
        let mut state = state(vec![
            tab("claude", Some(ONE)),
            tab("shell", Some(ONE)),
            tab("gone", Some(ONE)),
        ]);
        assert!(!reconcile(&mut state, &settings, |_| None));
        assert!(reconcile(&mut state, &settings, |_| Some(record(Some(
            TWO
        )))));
        let ids: Vec<_> = state.projects[0]
            .tabs
            .iter()
            .map(|t| t.claude_session_id.clone().unwrap())
            .collect();
        assert_eq!(ids, [TWO, ONE, ONE]);
    }

    #[test]
    fn records_of_unknown_tabs_are_orphans() {
        let state = state(vec![tab("claude", None)]);
        let known = format!("{}.json", state.projects[0].tabs[0].id);
        let files = [
            known,
            format!("{TWO}.json"),
            format!("{TWO}.events"),
            "notes.json".into(),
        ];
        assert_eq!(orphan_records(&state, files), [TWO]);
    }

    #[test]
    fn a_tab_resumes_the_recorded_session_when_its_transcript_exists() {
        let dir = tempfile::tempdir().unwrap();
        transcript(dir.path(), TWO, "{}\n");
        let settings = Settings::default();
        let planned = plan(
            dir.path(),
            &settings,
            &tab("claude", Some(ONE)),
            Some(&record(Some(TWO))),
            "--plugin-dir p",
        );
        assert!(planned.launch.resumed);
        assert_eq!(
            planned.launch.command.unwrap(),
            format!("claude --resume {TWO} --plugin-dir p")
        );
        let session = planned.session.unwrap();
        assert_eq!(session.id.as_deref(), Some(TWO));
        assert!(session.had_conversation);
    }

    /// A profile with its own `CLAUDE_CONFIG_DIR` keeps its transcripts there.
    #[test]
    fn the_recorded_transcript_is_found_in_another_claude_folder() {
        let dir = tempfile::tempdir().unwrap();
        let theirs = tempfile::tempdir().unwrap();
        let mut written = record(Some(ONE));
        let path = transcript(theirs.path(), ONE, "{}\n");
        written.transcript_path = Some(path.to_string_lossy().into_owned());
        let held = tab("claude", Some(ONE));
        let planned = plan(dir.path(), &Settings::default(), &held, Some(&written), "");
        assert!(planned.launch.resumed);
        assert_eq!(planned.ran_in, None);
    }

    #[test]
    fn a_session_that_ran_in_another_folder_says_where() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Settings::default();
        let held = tab("claude", Some(ONE));
        let mut there = record(Some(ONE));
        there.cwd = r"C:\work\other".into();
        let ran_in =
            |record: &SessionRecord| plan(dir.path(), &settings, &held, Some(record), "").ran_in;

        // In the folder of the tab's own working folder.
        let own = transcript(dir.path(), ONE, "{}\n");
        assert_eq!(ran_in(&there), None);

        fs::remove_file(own).unwrap();
        let other = dir.path().join("projects").join("C--work-other");
        fs::create_dir_all(&other).unwrap();
        fs::write(other.join(format!("{ONE}.jsonl")), "{}\n").unwrap();
        assert_eq!(ran_in(&there).as_deref(), Some(r"C:\work\other"));
        there.cwd.clear();
        assert_eq!(ran_in(&there), None);
        assert_eq!(plan(dir.path(), &settings, &held, None, "").ran_in, None);
    }

    #[test]
    fn a_session_belongs_to_the_tab_that_runs_it_else_to_the_first_one() {
        let settings = Settings::default();
        let upper = ONE.to_uppercase();
        let state = state(vec![
            tab("shell", Some(ONE)),
            tab("claude", Some(ONE)),
            tab("claude", Some(&upper)),
        ]);
        let ids: Vec<Uuid> = state.projects[0].tabs.iter().map(|t| t.id).collect();
        let of = |me: usize, running: &[usize]| {
            holder(
                &state,
                &settings,
                ids[me],
                ONE,
                |_| None,
                |tab| running.iter().any(|&r| ids[r] == tab),
            )
        };
        assert_eq!(of(1, &[]), None, "the first one resumes");
        assert_eq!(of(2, &[]), Some(ids[1]));
        assert_eq!(of(1, &[2]), Some(ids[2]), "restarted while the other runs");
        // What the hook recorded counts.
        let gone = |_| Some(record(None));
        assert_eq!(
            holder(&state, &settings, ids[2], ONE, gone, |_| false),
            None
        );
    }

    #[test]
    fn a_lost_transcript_a_deleted_profile_and_a_shell() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Settings::default();
        let lost = plan(dir.path(), &settings, &tab("claude", Some(ONE)), None, "");
        assert_eq!(lost.launch.command.as_deref(), Some("claude"));
        assert_eq!(lost.launch.notice, Some(LaunchNotice::SessionMissing));
        let deleted = plan(dir.path(), &settings, &tab("gone", Some(ONE)), None, "");
        assert_eq!(deleted.launch.command, None);
        assert_eq!(deleted.launch.notice, Some(LaunchNotice::ProfileMissing));
        assert_eq!(deleted.session, None);
        let shell = plan(dir.path(), &settings, &tab("shell", None), None, "");
        assert_eq!((shell.launch.command, shell.launch.notice), (None, None));
        assert_eq!(shell.session, None);
    }

    #[test]
    fn the_follower_finds_titles_and_starts_over_for_another_session() {
        let dir = tempfile::tempdir().unwrap();
        let mut follow = Follow::default();
        // As the hook writes it, with where the transcript will be.
        let update = |follow: &mut Follow, held, id: Option<&str>| {
            let mut written = record(id);
            written.transcript_path = id.map(|id| {
                let path = dir.path().join("projects").join("C--work-demo");
                path.join(format!("{id}.jsonl"))
                    .to_string_lossy()
                    .into_owned()
            });
            follow.update(dir.path(), r"C:\work\demo", held, Some(&written))
        };
        let held = update(&mut follow, TabSession::default(), Some(ONE));
        assert_eq!(held.id.as_deref(), Some(ONE));
        assert!(!held.had_conversation, "no transcript yet");

        let title =
            |name: &str| format!("{{\"type\":\"custom-title\",\"customTitle\":\"{name}\"}}\n");
        transcript(dir.path(), ONE, &title("first"));
        let held = update(&mut follow, held, Some(ONE));
        assert!(held.had_conversation);
        assert_eq!(held.title.as_deref(), Some("first"));
        transcript(dir.path(), ONE, &(title("first") + &title("second")));
        let held = update(&mut follow, held, Some(ONE));
        assert_eq!(held.title.as_deref(), Some("second"));

        transcript(dir.path(), TWO, "{}\n");
        let held = update(&mut follow, held, Some(TWO));
        assert_eq!(
            (held.id.as_deref(), held.title.as_deref()),
            (Some(TWO), None)
        );
        let held = update(&mut follow, held, None);
        assert_eq!(held, TabSession::default());
    }

    #[test]
    fn a_missing_transcript_is_not_searched_for_at_every_pass() {
        let dir = tempfile::tempdir().unwrap();
        let mut follow = Follow::default();
        let held = TabSession::of(&tab("claude", Some(ONE)));
        let held = follow.update(dir.path(), r"C:\work\demo", held, None);
        transcript(dir.path(), ONE, "{}\n");
        let held = follow.update(dir.path(), r"C:\work\demo", held, None);
        assert_eq!(follow.transcript, None, "searched again at once");
        assert_eq!(held.id.as_deref(), Some(ONE));
    }

    #[test]
    fn the_folder_of_a_resumed_session_must_be_the_one_of_its_transcript() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Settings::default();
        let held = tab("claude", Some(ONE));
        let other = dir.path().join("projects").join("C--work-other");
        fs::create_dir_all(&other).unwrap();
        let cwd = |c: &str| format!("{{\"cwd\":{}}}\n", serde_json::to_string(c).unwrap());
        let lines = cwd(r"C:\work\other\sub") + &cwd(r"C:\work\other");
        fs::write(other.join(format!("{ONE}.jsonl")), lines).unwrap();
        let mut moved = record(Some(ONE));
        moved.cwd = r"C:\work\other\sub".into();
        for record in [Some(&moved), None] {
            let ran_in = plan(dir.path(), &settings, &held, record, "").ran_in;
            assert_eq!(ran_in.as_deref(), Some(r"C:\work\other"));
        }
    }
}

#[cfg(test)]
mod compose_tests {
    use super::*;
    use dogear_pty::shell::ShellKind;

    fn line(shell: &str, kind: ShellKind, options: ClaudeOptions) -> Result<String, String> {
        let shell = Shell {
            path: shell.into(),
            kind,
        };
        compose(&Composing {
            fields: Fields {
                id: "work",
                options: &options,
                executable: "",
            },
            state_dir: Path::new(r"C:\state"),
            plugin_dir: Some(Path::new(r"C:\state\plugin")),
            resume_id: None,
            capabilities: None,
            shell: &shell,
            env: &[],
            cwd: Path::new(r"C:\"),
        })
        .map(|(line, _)| line)
        .map_err(|problem| problem.to_string())
    }

    #[test]
    fn git_bash_is_not_given_what_it_would_take_for_a_path() {
        let bash = |options| line("bash.exe", ShellKind::Other, options);
        let tool = |tool: &str| ClaudeOptions {
            allowed_tools: vec![tool.into()],
            ..ClaudeOptions::default()
        };
        let why = bash(tool("/x")).unwrap_err();
        assert!(why.starts_with("Allowed tools: Git Bash"), "{why}");
        assert!(bash(tool("Read(/x)")).is_ok());
        let extra = ClaudeOptions {
            extra_args: Some("--name=/x".into()),
            ..ClaudeOptions::default()
        };
        assert!(bash(extra.clone()).is_err());
        assert!(line("pwsh.exe", ShellKind::PowerShell, extra).is_ok());
    }
}
