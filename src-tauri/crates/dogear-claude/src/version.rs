//! Which Claude Code a tab would run, asked with `claude --version` once for
//! each program file.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::fmt;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc, Condvar, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

/// The first one that knows hooks in the exec form.
pub const MINIMUM: Version = Version(2, 1, 139);
/// Longest `claude --version` may take.
const LIMIT: Duration = Duration::from_secs(10);
const OUTPUT_LIMIT: u64 = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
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

#[derive(Default)]
struct Probe {
    /// `None` while the program runs.
    answer: Mutex<Option<Option<Version>>>,
    done: Condvar,
}

type Stamp = (PathBuf, u64, Option<SystemTime>);

/// The last version each program gave, on disk, for when the answer is late.
#[derive(Debug, Serialize, Deserialize)]
struct Known {
    program: PathBuf,
    length: u64,
    modified: Option<SystemTime>,
    version: (u32, u32, u32),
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

    fn get(&self, (program, length, modified): &Stamp) -> Option<Version> {
        let found = self.read().into_iter().find(|known| {
            known.program == *program && known.length == *length && known.modified == *modified
        })?;
        let (major, minor, patch) = found.version;
        Some(Version(major, minor, patch))
    }

    fn keep(&self, (program, length, modified): Stamp, version: Version) {
        let Some(file) = &self.file else { return };
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        let mut all = self.read();
        all.retain(|known| known.program != program);
        all.push(Known {
            program,
            length,
            modified,
            version: (version.0, version.1, version.2),
        });
        if let Ok(bytes) = serde_json::to_vec(&all) {
            let _ = fs::write(file, bytes);
        }
    }
}

#[derive(Default)]
pub struct VersionCheck {
    probes: Mutex<HashMap<Stamp, Arc<Probe>>>,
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

    /// The version of the `claude` that `command` names by its path, else of the
    /// one found with the `PATH` in `env`, which is also the environment it is
    /// asked in. Waits at most `wait` for the answer, then takes the one
    /// remembered for this program file; `None` when it is not known.
    pub fn get(
        &self,
        env: &[(OsString, OsString)],
        command: Option<&str>,
        folder: &Path,
        wait: Duration,
    ) -> Option<Version> {
        let on_path = || {
            let path = env
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))?;
            find_claude(&path.1)
        };
        let program = command.and_then(named_claude).or_else(on_path)?;
        let meta = std::fs::metadata(&program).ok()?;
        let stamp = (program.clone(), meta.len(), meta.modified().ok());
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
}

impl Probe {
    fn failed(&self) -> bool {
        let answer = self.answer.lock().unwrap_or_else(PoisonError::into_inner);
        *answer == Some(None)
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
        *answered
            .answer
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(version);
        answered.done.notify_all();
    });
    probe
}

fn ask(
    program: &Path,
    env: Vec<(OsString, OsString)>,
    folder: &Path,
    limit: Duration,
) -> Option<Version> {
    let mut command = Command::new(program);
    command
        .arg("--version")
        .env_clear()
        .envs(env)
        .current_dir(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().ok()?;
    let stdout = child.stdout.take()?;
    // A launcher may leave a process behind that keeps the pipe open, so the
    // reader is not waited for past the limit.
    let (send, output) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        if stdout.take(OUTPUT_LIMIT).read_to_end(&mut bytes).is_ok() {
            let _ = send.send(bytes);
        }
    });
    let output = output.recv_timeout(limit);
    let _ = child.kill();
    let _ = child.wait();
    parse(&String::from_utf8_lossy(&output.ok()?))
}
