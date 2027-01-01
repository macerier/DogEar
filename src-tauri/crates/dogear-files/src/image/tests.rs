use std::fs;

use super::*;
use crate::{open, Opened};

fn png() -> Vec<u8> {
    let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
    bytes.extend([0, 0, 0, 4, 0, 0, 0, 3, 8, 6, 0, 0, 0, 1, 2, 3, 4]);
    bytes
}

fn gif() -> Vec<u8> {
    let mut bytes = b"GIF89a\x01\0\x01\0\x80\0\0".to_vec();
    bytes.extend([0, 0, 0, 255, 255, 255, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0]);
    bytes
}

fn bmp() -> Vec<u8> {
    let mut bytes = b"BM".to_vec();
    for field in [58u32, 0, 54, 40, 1, 1] {
        bytes.extend(field.to_le_bytes());
    }
    bytes.resize(58, 0);
    bytes
}

fn ico() -> Vec<u8> {
    let mut bytes = vec![0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 32, 0];
    bytes.extend(4u32.to_le_bytes());
    bytes.extend(22u32.to_le_bytes());
    bytes.extend([1, 2, 3, 4]);
    bytes
}

fn pictures() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("image/png", png()),
        (
            "image/jpeg",
            b"\xff\xd8\xff\xe0\0\x10JFIF\0\x01\x01".to_vec(),
        ),
        ("image/gif", gif()),
        ("image/bmp", bmp()),
        ("image/webp", b"RIFF\x1a\0\0\0WEBPVP8L\x0d\0\0\0".to_vec()),
        ("image/x-icon", ico()),
        (
            "image/avif",
            b"\0\0\0\x1cftypavif\0\0\0\0avifmif1miaf".to_vec(),
        ),
        ("image/avif", b"\0\0\0\x18ftypmif1\0\0\0\0mif1avif".to_vec()),
    ]
}

fn of(bytes: &[u8]) -> Option<&'static str> {
    mime(bytes, bytes.len() as u64)
}

#[test]
fn each_format_is_told_by_its_header() {
    for (expected, bytes) in pictures() {
        assert_eq!(of(&bytes), Some(expected));
    }
}

#[test]
fn a_header_cut_short_is_no_picture() {
    for (expected, bytes) in pictures() {
        for cut in [0, 2, 3, 5] {
            assert_eq!(of(&bytes[..cut]), None, "{expected} cut to {cut}");
        }
    }
}

#[test]
fn what_only_begins_like_one_is_no_picture() {
    let texts: [&[u8]; 8] = [
        b"BM is the initials of a text file, long enough to look like a header.\n",
        b"GIF89a is the version most files have, and this is a note about it.\n",
        // A comma where the first block of a GIF would be.
        b"GIF89a, then, more, words, and no NUL anywhere in this line at all\n",
        b"RIFF files hold WEBP pictures, among other things\n",
        b"\0\0\x01\0\0\0 a binary file with no icon in it",
        b"\0\0\x01\xba\x44\0\x04\0\x04\x01\x01\x89\xc3\xf8\0\0\x01\xbb\0\x12\x80\0",
        b"\0\0\0\x18ftypisom\0\0\x02\0isomiso2",
        b"\x89PNG\r\n\x1a\nnot a header chunk",
    ];
    for text in texts {
        assert_eq!(of(text), None, "{}", String::from_utf8_lossy(text));
    }
    // An icon whose picture would end past the file.
    let icon = ico();
    assert_eq!(mime(&icon, icon.len() as u64 - 1), None);
}

#[test]
fn open_answers_a_picture_whatever_the_name_says() {
    let dir = tempfile::tempdir().unwrap();
    for name in ["a.png", "a.txt", "a", "a.jpg"] {
        let path = dir.path().join(name);
        fs::write(&path, png()).unwrap();
        let Opened::Image {
            size,
            mime,
            modified,
            ..
        } = open(&path).unwrap()
        else {
            panic!("{name} was not taken for a picture");
        };
        assert_eq!((size, mime), (png().len() as u64, "image/png"));
        assert!(modified > 0);
        assert_eq!(image_read(&path).unwrap(), png());
    }
}

#[test]
fn a_text_named_as_a_picture_stays_a_text() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.png");
    fs::write(&path, "BM: not a picture\n").unwrap();
    assert!(matches!(open(&path).unwrap(), Opened::Text(_)));
    assert!(matches!(image_read(&path), Err(FilesError::NotAnImage)));
}

#[test]
fn over_the_limit_is_too_large_and_is_not_read() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("huge.png");
    fs::write(&path, png()).unwrap();
    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_len(IMAGE_LIMIT + 1).unwrap();
    drop(file);
    assert!(matches!(open(&path).unwrap(), Opened::TooLarge { .. }));
    assert!(matches!(image_read(&path), Err(FilesError::ImageTooLarge)));
    // By the metadata alone: nothing is taken from the reader.
    let mut rest: &[u8] = &png();
    assert!(read_image(&mut rest, 100, 50).is_err());
    assert_eq!(rest, png());
}

#[test]
fn a_file_that_grows_is_not_read_past_the_limit() {
    let mut grown = png();
    grown.resize(1000, 0);
    let mut rest: &[u8] = &grown;
    let found = read_image(&mut rest, 40, 100);
    assert!(matches!(found, Err(FilesError::ImageTooLarge)));
    assert_eq!(rest.len(), 1000 - 101);
}

#[test]
fn what_is_not_there_or_not_a_file_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    assert!(image_read(&dir.path().join("none.png")).is_err());
    assert!(image_read(dir.path()).is_err());
}
