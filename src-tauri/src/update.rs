//! Whether a newer release is published, asked only when the user asks: a `HEAD` request for the
//! page of the latest release, whose redirect names its tag.

use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::Url;
use windows_sys::Win32::Networking::WinHttp::*;

pub const LATEST: &str = "https://github.com/macerier/DogEar/releases/latest";
/// Where GitHub leads when nothing is published.
const RELEASES: &str = "https://github.com/macerier/DogEar/releases";
const TAG: &str = "https://github.com/macerier/DogEar/releases/tag/v";

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Update {
    Newer {
        version: String,
        url: String,
    },
    /// The installed one is the published one, or newer.
    Current,
    NoRelease,
    Offline,
    Unreadable,
}

/// Three numbers and nothing else.
pub fn parse_version(text: &str) -> Option<(u32, u32, u32)> {
    let mut parts = text.split('.').map(|part| {
        part.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| part.parse::<u32>().ok())
            .flatten()
    });
    let version = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(version)
}

/// What the answer to the request means for the `installed` version.
fn read(status: u32, location: Option<&str>, installed: &str) -> Update {
    if status == 404 {
        return Update::NoRelease;
    }
    let Some(location) = location.filter(|_| matches!(status, 301 | 302 | 303 | 307 | 308)) else {
        return Update::Unreadable;
    };
    if location == RELEASES {
        return Update::NoRelease;
    }
    let tag = location.strip_prefix(TAG);
    let (Some(tag), Some(published), Some(installed)) =
        (tag, tag.and_then(parse_version), parse_version(installed))
    else {
        return Update::Unreadable;
    };
    match published > installed {
        true => Update::Newer {
            version: tag.to_string(),
            url: location.to_string(),
        },
        false => Update::Current,
    }
}

/// Asks `address`, giving up after `limit` whatever the network does. Blocks.
pub fn check(address: &str, installed: &str, limit: Duration) -> Update {
    let (send, answer) = mpsc::channel();
    let address = address.to_string();
    thread::spawn(move || {
        let _ = send.send(head(&address, limit));
    });
    match answer.recv_timeout(limit) {
        Ok(Ok((status, location))) => read(status, location.as_deref(), installed),
        Ok(Err(failure)) => failure,
        Err(_) => Update::Offline,
    }
}

struct Handle(*mut c_void);

impl Handle {
    fn new(handle: *mut c_void) -> Result<Self, Update> {
        match handle.is_null() {
            true => Err(failure()),
            false => Ok(Self(handle)),
        }
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: a handle WinHTTP returned, closed once.
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

/// Why the last call of WinHTTP failed.
fn failure() -> Update {
    match std::io::Error::last_os_error().raw_os_error() {
        Some(code) if code as u32 == ERROR_WINHTTP_INVALID_SERVER_RESPONSE => Update::Unreadable,
        _ => Update::Offline,
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// The status and the `Location` of the answer; no redirect is followed.
fn head(address: &str, limit: Duration) -> Result<(u32, Option<String>), Update> {
    let url = Url::parse(address).map_err(|_| Update::Unreadable)?;
    let (Some(host), Some(port)) = (url.host_str(), url.port_or_known_default()) else {
        return Err(Update::Unreadable);
    };
    let (host, path, verb, agent) = (wide(host), wide(url.path()), wide("HEAD"), wide("DogEar"));
    let secure = match url.scheme() {
        "https" => WINHTTP_FLAG_SECURE,
        _ => 0,
    };
    let millis = i32::try_from(limit.as_millis()).unwrap_or(i32::MAX);
    // No cookies and no sign-in: the request says nothing about the user.
    let off = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
    // SAFETY: the strings are terminated and outlive the calls, every handle is checked and
    // closed by `Handle`, and each buffer is passed with its size.
    unsafe {
        let session = Handle::new(WinHttpOpen(
            agent.as_ptr(),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            null(),
            null(),
            0,
        ))?;
        WinHttpSetTimeouts(session.0, millis, millis, millis, millis);
        let connection = Handle::new(WinHttpConnect(session.0, host.as_ptr(), port, 0))?;
        let request = Handle::new(WinHttpOpenRequest(
            connection.0,
            verb.as_ptr(),
            path.as_ptr(),
            null(),
            null(),
            null(),
            secure,
        ))?;
        if WinHttpSetOption(
            request.0,
            WINHTTP_OPTION_DISABLE_FEATURE,
            (&raw const off).cast(),
            size_of::<u32>() as u32,
        ) == 0
            || WinHttpSendRequest(request.0, null(), 0, null(), 0, 0, 0) == 0
            || WinHttpReceiveResponse(request.0, null_mut()) == 0
        {
            return Err(failure());
        }
        let mut status = 0u32;
        let mut length = size_of::<u32>() as u32;
        if WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            (&raw mut status).cast(),
            &mut length,
            null_mut(),
        ) == 0
        {
            return Err(Update::Unreadable);
        }
        // Long enough for any address this is compared with; a longer one is not read.
        let mut buffer = [0u16; 512];
        let mut length = size_of_val(&buffer) as u32;
        let found = WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_LOCATION,
            null(),
            buffer.as_mut_ptr().cast(),
            &mut length,
            null_mut(),
        ) != 0;
        let location = found.then(|| String::from_utf16_lossy(&buffer[..length as usize / 2]));
        Ok((status, location))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    const LONG: Duration = Duration::from_secs(10);

    #[test]
    fn versions_are_three_numbers() {
        assert_eq!(parse_version("0.1.10"), Some((0, 1, 10)));
        for bad in [
            "",
            "1.2",
            "1.2.3.4",
            "1.2.x",
            "v1.2.3",
            "1.2.+3",
            "1.2.3-beta",
            "1..3",
        ] {
            assert_eq!(parse_version(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_location_names_the_release() {
        let at = |tag: &str| format!("{TAG}{tag}");
        let newer = |version: &str| Update::Newer {
            version: version.into(),
            url: at(version),
        };
        let of = |location: &str, installed: &str| read(302, Some(location), installed);
        // As numbers, not as text.
        assert_eq!(of(&at("0.1.10"), "0.1.9"), newer("0.1.10"));
        assert_eq!(of(&at("1.0.0"), "0.9.9"), newer("1.0.0"));
        assert_eq!(of(&at("0.1.2"), "0.1.2"), Update::Current);
        assert_eq!(of(&at("0.1.9"), "0.1.10"), Update::Current);
        assert_eq!(of(RELEASES, "0.1.2"), Update::NoRelease);
        assert_eq!(read(404, None, "0.1.2"), Update::NoRelease);
        for bad in [
            "https://github.com/macerier/DogEar/releases/tag/0.2.0",
            "https://github.com/someone/DogEar/releases/tag/v0.2.0",
            "https://example.com/macerier/DogEar/releases/tag/v0.2.0",
            "http://github.com/macerier/DogEar/releases/tag/v0.2.0",
            "https://github.com/login",
            "/macerier/DogEar/releases/tag/v0.2.0",
        ] {
            assert_eq!(of(bad, "0.1.2"), Update::Unreadable, "{bad}");
        }
        assert_eq!(of(&at("0.2.0/../x"), "0.1.2"), Update::Unreadable);
        assert_eq!(read(302, None, "0.1.2"), Update::Unreadable);
        assert_eq!(read(200, Some(&at("9.9.9")), "0.1.2"), Update::Unreadable);
        assert_eq!(read(500, None, "0.1.2"), Update::Unreadable);
    }

    /// Answers one request with `answer` and gives back what was asked.
    fn server(answer: String) -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/releases/latest", listener.local_addr().unwrap());
        let served = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut byte = [0];
            while !request.ends_with(b"\r\n\r\n") && stream.read(&mut byte).unwrap() == 1 {
                request.push(byte[0]);
            }
            stream.write_all(answer.as_bytes()).unwrap();
            String::from_utf8(request).unwrap()
        });
        (address, served)
    }

    fn redirect(location: &str) -> String {
        format!("HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\n\r\n")
    }

    #[test]
    fn a_head_request_that_says_only_the_name_of_the_app() {
        let (address, served) = server(redirect(&format!("{TAG}0.2.0")));
        let found = check(&address, "0.1.2", LONG);
        assert_eq!(
            found,
            Update::Newer {
                version: "0.2.0".into(),
                url: format!("{TAG}0.2.0")
            }
        );
        let request = served.join().unwrap();
        let mut lines = request.lines();
        assert_eq!(lines.next(), Some("HEAD /releases/latest HTTP/1.1"));
        let mut names: Vec<&str> = lines
            .filter_map(|line| line.split_once(':'))
            .map(|(name, _)| name)
            .collect();
        names.sort_unstable();
        assert_eq!(names, ["Connection", "Host", "User-Agent"], "{request}");
        assert!(request.contains("User-Agent: DogEar\r\n"), "{request}");
    }

    #[test]
    fn redirects_are_not_followed() {
        let next = TcpListener::bind("127.0.0.1:0").unwrap();
        next.set_nonblocking(true).unwrap();
        let there = format!("http://{}/", next.local_addr().unwrap());
        let (address, served) = server(redirect(&there));
        assert_eq!(check(&address, "0.1.2", LONG), Update::Unreadable);
        served.join().unwrap();
        assert!(next.accept().is_err());
    }

    #[test]
    fn no_answer_is_offline_and_nonsense_is_unreadable() {
        let closed = {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            format!("http://{}/", listener.local_addr().unwrap())
        };
        assert_eq!(check(&closed, "0.1.2", LONG), Update::Offline);
        let silent = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/", silent.local_addr().unwrap());
        let limit = Duration::from_millis(400);
        let asked = std::time::Instant::now();
        assert_eq!(check(&address, "0.1.2", limit), Update::Offline);
        assert!(asked.elapsed() < Duration::from_secs(5));
        let (address, served) = server("nonsense\r\n\r\n".into());
        assert_eq!(check(&address, "0.1.2", LONG), Update::Unreadable);
        served.join().unwrap();
    }
}
