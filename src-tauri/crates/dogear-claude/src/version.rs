//! Which Claude Code a tab would run, asked with `claude --version` once for
//! each program file, and what it knows, asked once for each version.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::fmt;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc, Condvar, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};

use crate::capabilities::{self, Capabilities};

/// The first one that knows hooks in the exec form.
pub const MINIMUM: Version = Version(2, 1, 139);
/// Longest `claude --version` may take.
const LIMIT: Duration = Duration::from_secs(10);
const OUTPUT_LIMIT: u64 = 4096;
const HELP_LIMIT: u64 = 256 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Version(pub u32, pub u32, pub u32);

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

/// From a line like `2.1.358 (Claude Code)`. Anything else says nothing, so
/// that another program's version never counts as an old Claude.
pub fn parse(output: &str) -> Option<Version> {
    output.lines().find_map(|line| {
        let number = line.trim().strip_suffix("(Claude Code)")?.trim();
        // A pre-release such as `2.1.0-beta.1`.
        let number = number.split(['-', '+']).next()?;
        let mut parts = number.split('.').map(|part| part.parse::<u32>().ok());
        let version = Version(parts.next()??, parts.next()??, parts.next()??);
        parts.next().is_none().then_some(version)
    })
}

/// `claude.exe`, else `claude.cmd`, in the first folder of `path` that has one.
pub fn find_claude(path: &OsStr) -> Option<PathBuf> {
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| ["claude.exe", "claude.cmd"].map(|name| dir.join(name)))
        .find(|candidate| candidate.is_file())
}

/// The program the first word of `command` names, when that is an absolute path,
/// quoted or not and with or without `& ` before it, to a `claude.exe` or
/// `claude.cmd` that exists.
pub fn named_claude(command: &str) -> Option<PathBuf> {
    let text = command.trim_start();
    let text = text.strip_prefix('&').unwrap_or(text).trim_start();
    let word = match text.chars().next()? {
        '"' => text[1..].split_once('"')?.0.to_string(),
        // A quote inside single quotes is written twice.
        '\'' => {
            let mut rest = text[1..].chars();
            let mut word = String::new();
            loop {
                match rest.next()? {
                    '\'' if rest.as_str().starts_with('\'') => {
                        rest.next();
                        word.push('\'');
                    }
                    '\'' => break word,
                    c => word.push(c),
                }
            }
        }
        _ => text.split_whitespace().next()?.to_string(),
    };
    let program = PathBuf::from(word);
    let is = |part: Option<&OsStr>, names: &[&str]| {
        part.is_some_and(|part| names.iter().any(|name| part.eq_ignore_ascii_case(name)))
    };
    let claude = is(program.file_stem(), &["claude"]) && is(program.extension(), &["exe", "cmd"]);
    (claude && program.is_absolute() && program.is_file()).then_some(program)
}

/// Which Claude Code is meant.
#[derive(Clone, Copy, Debug)]
pub enum Asked<'a> {
    /// The one on the `PATH`.
    Path,
    /// The `claude` a command names by its path, else the one on the `PATH`.
    Command(&'a str),
    /// The program of a profile set up with fields, a name or a full path.
    /// Nothing else answers for it.
    Program(&'a str),
}

impl<'a> From<Option<&'a str>> for Asked<'a> {
    fn from(command: Option<&'a str>) -> Self {
        command.map_or(Self::Path, Self::Command)
    }
}

/// The file of a profile's program, when it is one that may be run with
/// `--version` before Claude is started: an `.exe` or `.cmd` whose name begins
/// with `claude`. Another program might act on any argument it is given.
fn askable(program: &str, path: Option<&OsStr>) -> Option<PathBuf> {
    let name = match program.trim().trim_matches('"') {
        "" => "claude",
        name => name,
    };
    let is_program = |file: &Path| {
        file.extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("exe") || e.eq_ignore_ascii_case("cmd"))
    };
    let names = match is_program(Path::new(name)) {
        true => vec![name.to_string()],
        false => vec![format!("{name}.exe"), format!("{name}.cmd")],
    };
    let found = if name.contains(['\\', '/', ':']) {
        names
            .iter()
            .map(PathBuf::from)
            .find(|file| file.is_absolute() && file.is_file())
    } else {
        std::env::split_paths(path?)
            .filter(|dir| dir.is_absolute())
            .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
            .find(|file| file.is_file())
    };
    found.filter(|file| {
        let stem = file.file_stem().unwrap_or_default().to_string_lossy();
        stem.to_ascii_lowercase().starts_with("claude")
    })
}

struct Probe<T = Version> {
    /// `None` while the program runs.
    answer: Mutex<Option<Option<T>>>,
    done: Condvar,
}

impl<T> Default for Probe<T> {
    fn default() -> Self {
        Self {
            answer: Mutex::default(),
            done: Condvar::new(),
        }
    }
}

type Stamp = (PathBuf, u64, Option<SystemTime>);
type Helps = HashMap<(Stamp, Version), Arc<Probe<Capabilities>>>;

/// The last version each program gave, on disk, for when the answer is late.
#[derive(Debug, Serialize, Deserialize)]
struct Known {
    program: PathBuf,
    length: u64,
    modified: Option<SystemTime>,
    version: (u32, u32, u32),
    #[serde(default, skip_serializing_if = "Option::is_none")]
    capabilities: Option<Capabilities>,
}

#[derive(Default)]
struct Memory {
    file: Option<PathBuf>,
    /// Held while the file is read and written.
    writing: Mutex<()>,
}

impl Memory {
    fn read(&self) -> Vec<Known> {
        let bytes = self.file.as_ref().and_then(|file| fs::read(file).ok());
        bytes
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn find(&self, (program, length, modified): &Stamp) -> Option<Known> {
        self.read().into_iter().find(|known| {
            known.program == *program && known.length == *length && known.modified == *modified
        })
    }

    fn get(&self, stamp: &Stamp) -> Option<Version> {
        let (major, minor, patch) = self.find(stamp)?.version;
        Some(Version(major, minor, patch))
    }

    fn capabilities(&self, stamp: &Stamp, version: Version) -> Option<Capabilities> {
        let known = self.find(stamp)?;
        (known.version == (version.0, version.1, version.2))
            .then_some(known.capabilities)
            .flatten()
    }

    /// What was learned about the same version is not lost.
    fn keep(&self, stamp: Stamp, version: Version) {
        self.write(stamp, version, None);
    }

    fn write(&self, stamp: Stamp, version: Version, capabilities: Option<Capabilities>) {
        let Some(file) = &self.file else { return };
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        let capabilities = capabilities.or_else(|| self.capabilities(&stamp, version));
        let (program, length, modified) = stamp;
        let mut all = self.read();
        all.retain(|known| known.program != program);
        all.push(Known {
            program,
            length,
            modified,
            version: (version.0, version.1, version.2),
            capabilities,
        });
        if let Ok(bytes) = serde_json::to_vec(&all) {
            let _ = fs::write(file, bytes);
        }
    }
}

#[derive(Default)]
pub struct VersionCheck {
    probes: Mutex<HashMap<Stamp, Arc<Probe>>>,
    /// By program file and the version it gave.
    helps: Mutex<Helps>,
    memory: Arc<Memory>,
}

impl VersionCheck {
    /// As the default, but what is learned is also kept in `file`.
    pub fn remembering(file: PathBuf) -> Self {
        let memory = Memory {
            file: Some(file),
            ..Memory::default()
        };
        Self {
            memory: Arc::new(memory),
            ..Self::default()
        }
    }

    /// The version of the Claude Code `asked` for, looked up with the `PATH`
    /// in `env`, which is also the environment it is asked in. Waits at most `wait` for the answer, then takes the one
    /// remembered for this program file; `None` when it is not known.
    pub fn get<'a>(
        &self,
        env: &[(OsString, OsString)],
        asked: impl Into<Asked<'a>>,
        folder: &Path,
        wait: Duration,
    ) -> Option<Version> {
        let stamp = stamp(env, asked.into())?;
        let probe = {
            let mut probes = self.probes.lock().unwrap_or_else(PoisonError::into_inner);
            // A failure is not kept: the next start of a tab asks again.
            if probes.get(&stamp).is_some_and(|probe| probe.failed()) {
                probes.remove(&stamp);
            }
            probes
                .entry(stamp.clone())
                .or_insert_with(|| start(stamp.clone(), env, folder, self.memory.clone()))
                .clone()
        };
        let answer = probe.answer.lock().unwrap_or_else(PoisonError::into_inner);
        let (answer, _) = probe
            .done
            .wait_timeout_while(answer, wait, |answer| answer.is_none())
            .unwrap_or_else(PoisonError::into_inner);
        answer.flatten().or_else(|| self.memory.get(&stamp))
    }

    /// What the `claude` that [`Self::get`] would ask knows. Asked with
    /// `--help` once for each version. `None` when it is not known, and then
    /// everything is taken to be there. Waits at most `wait` in all.
    pub fn capabilities<'a>(
        &self,
        env: &[(OsString, OsString)],
        asked: impl Into<Asked<'a>>,
        folder: &Path,
        wait: Duration,
    ) -> Option<Capabilities> {
        let started = Instant::now();
        let asked = asked.into();
        let version = self.get(env, asked, folder, wait)?;
        let stamp = stamp(env, asked)?;
        if let Some(known) = self.memory.capabilities(&stamp, version) {
            return Some(known);
        }
        let probe = {
            let mut helps = self.helps.lock().unwrap_or_else(PoisonError::into_inner);
            let key = (stamp, version);
            if helps.get(&key).is_some_and(|probe| probe.failed()) {
                helps.remove(&key);
            }
            helps
                .entry(key.clone())
                .or_insert_with(|| start_help(key, env, folder, self.memory.clone()))
                .clone()
        };
        let answer = probe.answer.lock().unwrap_or_else(PoisonError::into_inner);
        let (answer, _) = probe
            .done
            .wait_timeout_while(answer, wait.saturating_sub(started.elapsed()), |answer| {
                answer.is_none()
            })
            .unwrap_or_else(PoisonError::into_inner);
        answer.clone().flatten()
    }
}

fn stamp(env: &[(OsString, OsString)], asked: Asked) -> Option<Stamp> {
    let path = env
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
        .map(|(_, value)| value.as_os_str());
    let on_path = || path.and_then(find_claude);
    let program = match asked {
        Asked::Path => on_path(),
        Asked::Command(command) => named_claude(command).or_else(on_path),
        Asked::Program(program) => askable(program, path),
    }?;
    let meta = std::fs::metadata(&program).ok()?;
    Some((program, meta.len(), meta.modified().ok()))
}

impl<T> Probe<T> {
    fn failed(&self) -> bool {
        let answer = self.answer.lock().unwrap_or_else(PoisonError::into_inner);
        matches!(*answer, Some(None))
    }

    fn set(&self, value: Option<T>) {
        *self.answer.lock().unwrap_or_else(PoisonError::into_inner) = Some(value);
        self.done.notify_all();
    }
}

fn start(
    stamp: Stamp,
    env: &[(OsString, OsString)],
    folder: &Path,
    memory: Arc<Memory>,
) -> Arc<Probe> {
    let (env, folder) = (env.to_vec(), folder.to_path_buf());
    let probe = Arc::new(Probe::default());
    let answered = probe.clone();
    thread::spawn(move || {
        let version = ask(&stamp.0, env, &folder, LIMIT);
        // Before the answer is out, so that whoever has it finds it kept.
        if let Some(version) = version {
            memory.keep(stamp, version);
        }
        answered.set(version);
    });
    probe
}

fn start_help(
    (stamp, version): (Stamp, Version),
    env: &[(OsString, OsString)],
    folder: &Path,
    memory: Arc<Memory>,
) -> Arc<Probe<Capabilities>> {
    let (env, folder) = (env.to_vec(), folder.to_path_buf());
    let probe = Arc::new(Probe::default());
    let answered = probe.clone();
    thread::spawn(move || {
        let found = ask_help(&stamp.0, &env, &folder, version);
        // Only a whole answer is kept; the rest is asked again another time.
        if let Some(found) = found.as_ref().filter(|found| found.complete()) {
            memory.write(stamp, version, Some(found.clone()));
        }
        answered.set(found);
    });
    probe
}

fn ask_help(
    program: &Path,
    env: &[(OsString, OsString)],
    folder: &Path,
    version: Version,
) -> Option<Capabilities> {
    let run = |args: &[&str], errors| run(program, args, env, folder, errors, HELP_LIMIT, LIMIT);
    let mut found = capabilities::parse_help(&run(&["--help"], false)?)?;
    found.version = Some((version.0, version.1, version.2));
    // An option with a value, given alone, never starts a session. Those
    // without one must not be tried this way.
    for name in capabilities::HIDDEN {
        let answer = run(&[name], true).and_then(|text| capabilities::parse_probe(&text));
        if let Some(known) = answer {
            found.hidden.insert(name.to_string(), known);
        }
    }
    Some(found)
}

fn ask(
    program: &Path,
    env: Vec<(OsString, OsString)>,
    folder: &Path,
    limit: Duration,
) -> Option<Version> {
    let output = run(
        program,
        &["--version"],
        &env,
        folder,
        false,
        OUTPUT_LIMIT,
        limit,
    )?;
    parse(&output)
}

/// What the program writes to its output, or with `errors` to its error output.
fn run(
    program: &Path,
    args: &[&str],
    env: &[(OsString, OsString)],
    folder: &Path,
    errors: bool,
    most: u64,
    limit: Duration,
) -> Option<String> {
    let (stdout, stderr) = match errors {
        false => (Stdio::piped(), Stdio::null()),
        true => (Stdio::null(), Stdio::piped()),
    };
    let mut command = Command::new(program);
    command
        .args(args)
        .env_clear()
        .envs(env.iter().map(|(name, value)| (name, value)))
        .current_dir(folder)
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(stderr);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().ok()?;
    let pipe: Box<dyn Read + Send> = match errors {
        false => Box::new(child.stdout.take()?),
        true => Box::new(child.stderr.take()?),
    };
    // A launcher may leave a process behind that keeps the pipe open, so the
    // reader is not waited for past the limit.
    let (send, output) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        if pipe.take(most).read_to_end(&mut bytes).is_ok() {
            let _ = send.send(bytes);
        }
    });
    let output = output.recv_timeout(limit);
    let _ = child.kill();
    let _ = child.wait();
    Some(String::from_utf8_lossy(&output.ok()?).into_owned())
}
