//! Pictures, told by their content, and the bytes of one for the page to draw.

use std::io::Read;
use std::path::Path;

use crate::text::{open_to_read, SNIFF};
use crate::{paths, FilesError, Result, OPEN_LIMIT};

/// Above this a picture is not read. As `OPEN_LIMIT`: `open` answers `TooLarge` before any
/// content is read, pictures included.
pub const IMAGE_LIMIT: u64 = OPEN_LIMIT;

/// What `head`, the start of a file of `len` bytes, is the start of. Enough of each header is
/// checked that a text which begins with the same letters is not taken for a picture.
pub(crate) fn mime(head: &[u8], len: u64) -> Option<&'static str> {
    let le16 = |at: usize| Some(u16::from_le_bytes(head.get(at..at + 2)?.try_into().ok()?));
    let le32 = |at: usize| Some(u32::from_le_bytes(head.get(at..at + 4)?.try_into().ok()?));
    if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        return (head.len() >= 24 && &head[8..16] == b"\0\0\0\rIHDR").then_some("image/png");
    }
    if head.starts_with(b"\xff\xd8\xff") {
        let marker = *head.get(3)?;
        let length = u16::from_be_bytes(head.get(4..6)?.try_into().ok()?);
        let first = matches!(marker, 0xc0..=0xcf | 0xdb..=0xfe);
        return (first && length >= 2).then_some("image/jpeg");
    }
    if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        let packed = *head.get(10)?;
        let colors = if packed & 0x80 != 0 {
            3 << ((packed & 7) + 1)
        } else {
            0
        };
        let block = matches!(head.get(13 + colors), Some(0x21 | 0x2c | 0x3b));
        // A text has no NUL, and a GIF has them in its first frame.
        return (block && head.contains(&0)).then_some("image/gif");
    }
    if head.starts_with(b"BM") {
        let reserved = le32(6)? == 0;
        let header = le32(14)?;
        let known = matches!(header, 12 | 40 | 52 | 56 | 64 | 108 | 124);
        return (reserved && known && le32(10)? >= 14 + header).then_some("image/bmp");
    }
    if head.starts_with(b"RIFF") {
        let webp = head.get(8..12) == Some(b"WEBP")
            && matches!(head.get(12..16), Some(b"VP8 " | b"VP8L" | b"VP8X"));
        return webp.then_some("image/webp");
    }
    if head.starts_with(b"\0\0\x01\0") {
        let count = u64::from(le16(4)?);
        let (size, offset) = (u64::from(le32(14)?), u64::from(le32(18)?));
        let entry = *head.get(9)? == 0 && le16(10)? <= 1 && size > 0;
        let inside = offset >= 6 + 16 * count && offset + size <= len;
        return ((1..=255).contains(&count) && entry && inside).then_some("image/x-icon");
    }
    if head.get(4..8) == Some(b"ftyp") {
        let end = u32::from_be_bytes(head.get(0..4)?.try_into().ok()?) as usize;
        if end < 16 {
            return None;
        }
        let mut brands = head
            .get(8..12)?
            .chunks(4)
            .chain(head.get(16..end)?.chunks(4));
        return brands
            .any(|brand| brand == b"avif" || brand == b"avis")
            .then_some("image/avif");
    }
    None
}

/// The bytes of the picture at `path`; anything else is refused.
pub fn image_read(path: &Path) -> Result<Vec<u8>> {
    paths::exact_name(path)?;
    let file = open_to_read(&paths::plain(path))?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(FilesError::NotAFile);
    }
    read_image(file, meta.len(), IMAGE_LIMIT)
}

/// `len` is what the metadata said; the file may have grown since.
fn read_image(file: impl Read, len: u64, limit: u64) -> Result<Vec<u8>> {
    if len > limit {
        return Err(FilesError::ImageTooLarge);
    }
    let mut bytes = Vec::with_capacity(len as usize);
    file.take(limit + 1).read_to_end(&mut bytes)?;
    let size = bytes.len() as u64;
    if size > limit {
        return Err(FilesError::ImageTooLarge);
    }
    if mime(&bytes[..bytes.len().min(SNIFF)], size).is_none() {
        return Err(FilesError::NotAnImage);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests;
