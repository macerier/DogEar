//! Lenient reading of the JSON files.

use serde_json::{Map, Value};

/// Parses a file that must hold an object. A UTF-8 byte order mark is accepted.
pub(crate) fn parse_object(bytes: &[u8]) -> Result<Map<String, Value>, String> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    match serde_json::from_slice(bytes) {
        Ok(Value::Object(object)) => Ok(object),
        Ok(_) => Err("the content is not a JSON object".into()),
        Err(error) => Err(error.to_string()),
    }
}

/// Turns a numeric field into an integer within limits, so that a fraction or a
/// huge value does not make the whole file unreadable. Other types are left
/// for deserialization to reject.
pub(crate) fn clamp_integer(object: &mut Map<String, Value>, key: &str, min: i64, max: i64) {
    if let Some(number) = object.get(key).and_then(Value::as_f64) {
        // The conversion saturates.
        let integer = (number.round() as i64).clamp(min, max);
        object.insert(key.into(), integer.into());
    }
}
