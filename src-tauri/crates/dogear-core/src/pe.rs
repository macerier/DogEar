//! The one thing read from program images: whether a program has a console.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

/// PE subsystem of a program with windows of its own.
pub const SUBSYSTEM_GUI: u16 = 2;
/// PE subsystem of a console program.
pub const SUBSYSTEM_CONSOLE: u16 = 3;

/// The subsystem field of a PE image.
pub fn subsystem(path: &str) -> Option<u16> {
    let mut file = File::open(path).ok()?;
    let mut dos = [0u8; 64];
    file.read_exact(&mut dos).ok()?;
    if &dos[..2] != b"MZ" {
        return None;
    }
    let header = u32::from_le_bytes(dos[60..64].try_into().ok()?);
    file.seek(SeekFrom::Start(header.into())).ok()?;
    // Signature, file header (20 bytes) and the optional header up to the subsystem, which is
    // at the same place for 32 and 64 bit images.
    let mut pe = [0u8; 4 + 20 + 70];
    file.read_exact(&mut pe).ok()?;
    (&pe[..4] == b"PE\0\0").then(|| u16::from_le_bytes([pe[92], pe[93]]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(windows)]
    fn the_subsystem_is_read_from_the_image() {
        let windows = std::env::var("SystemRoot").unwrap();
        let cmd = format!(r"{windows}\System32\cmd.exe");
        assert_eq!(subsystem(&cmd), Some(SUBSYSTEM_CONSOLE));
        assert_eq!(
            subsystem(&format!(r"{windows}\explorer.exe")),
            Some(SUBSYSTEM_GUI)
        );
        assert_eq!(subsystem(&format!(r"{windows}\win.ini")), None);
        assert_eq!(subsystem(&format!(r"{windows}\no-such.exe")), None);
    }
}
