//! The appearance Windows Terminal shows, read from the text of its
//! `settings.json`. Nothing here writes, and only [`find_wt_settings`] looks at
//! the disk.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value};

use crate::jsonc;
use crate::model::{ColorScheme, Settings};
use crate::schemes::{builtin_schemes, DEFAULT_SCHEME};

/// What Windows Terminal shows when a file says nothing.
const WT_FONT: &str = "Cascadia Mono";
const WT_POINTS: f64 = 12.0;
const WT_SCHEME: &str = "Campbell";
const WT_CURSOR: &str = "bar";
/// The colors a scheme of Windows Terminal may leave out, and what they are then.
const WT_SCHEME_DEFAULTS: [(&str, &str); 4] = [
    ("background", "#0c0c0c"),
    ("foreground", "#cccccc"),
    ("cursorColor", "#ffffff"),
    ("selectionBackground", "#ffffff"),
];
const ANSI: [&str; 16] = [
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "purple",
    "cyan",
    "white",
    "brightBlack",
    "brightRed",
    "brightGreen",
    "brightYellow",
    "brightBlue",
    "brightPurple",
    "brightCyan",
    "brightWhite",
];

/// The settings an import can set.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Appearance {
    pub font_family: String,
    /// CSS pixels.
    pub font_size: f64,
    pub font_weight: String,
    pub color_scheme: String,
    pub cursor_shape: String,
    pub copy_on_select: bool,
    /// The scheme named by `color_scheme`, when it is not a built-in one.
    pub scheme: Option<ColorScheme>,
}

/// The first `settings.json` of an installation under `%LOCALAPPDATA%`.
pub fn find_wt_settings(local_appdata: &Path) -> Option<PathBuf> {
    let package = |name: &str| {
        local_appdata
            .join("Packages")
            .join(format!("Microsoft.{name}_8wekyb3d8bbwe"))
            .join("LocalState")
    };
    [
        package("WindowsTerminal"),
        package("WindowsTerminalPreview"),
        package("WindowsTerminalCanary"),
        local_appdata.join("Microsoft").join("Windows Terminal"),
    ]
    .into_iter()
    .map(|folder| folder.join("settings.json"))
    .find(|file| file.is_file())
}

/// `None` when the text is not settings of Windows Terminal. `defaults` gives
/// the fonts to fall back on when a face is missing from the machine.
pub fn import_appearance(text: &str, defaults: &Settings) -> Option<Appearance> {
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let Value::Object(root) = jsonc::parse(text).ok()?.root.to_value() else {
        return None;
    };
    let layers = layers(&root);

    let face = first(&layers, |layer| {
        let face = font(layer, "face", "fontFace")?.find_map(Value::as_str)?;
        (!face.trim().is_empty()).then(|| face.to_string())
    });
    let points = first(&layers, |layer| {
        font(layer, "size", "fontSize")?
            .filter_map(Value::as_f64)
            .find(|size| *size > 0.0)
    });
    let weight = first(&layers, |layer| {
        font(layer, "weight", "fontWeight")?.find_map(weight)
    });
    let cursor_shape = first(&layers, |layer| {
        cursor_shape(layer.get("cursorShape")?.as_str()?)
    });
    let (color_scheme, scheme) = scheme(&root, &layers);

    Some(Appearance {
        font_family: families(face.as_deref().unwrap_or(WT_FONT), &defaults.font_family),
        font_size: (points.unwrap_or(WT_POINTS) * 96.0 / 72.0).clamp(6.0, 72.0),
        font_weight: weight.unwrap_or_else(|| "normal".into()),
        color_scheme,
        cursor_shape: cursor_shape.unwrap_or(WT_CURSOR).into(),
        copy_on_select: root.get("copyOnSelect").and_then(Value::as_bool) == Some(true),
        scheme,
    })
}

/// Each field still at its default takes the value found; a field that was
/// changed stays.
pub fn apply_import(settings: &mut Settings, found: &Appearance) {
    let defaults = Settings::default();
    if settings.font_family == defaults.font_family {
        settings.font_family.clone_from(&found.font_family);
    }
    if settings.font_size == defaults.font_size {
        settings.font_size = found.font_size;
    }
    if settings.font_weight == defaults.font_weight {
        settings.font_weight.clone_from(&found.font_weight);
    }
    if settings.cursor_shape == defaults.cursor_shape {
        settings.cursor_shape.clone_from(&found.cursor_shape);
    }
    if settings.copy_on_select == defaults.copy_on_select {
        settings.copy_on_select = found.copy_on_select;
    }
    if settings.color_scheme == defaults.color_scheme {
        settings.color_scheme.clone_from(&found.color_scheme);
        if let Some(scheme) = &found.scheme {
            if !settings
                .custom_schemes
                .iter()
                .any(|s| s.name == scheme.name)
            {
                settings.custom_schemes.push(scheme.clone());
            }
        }
    }
}

/// The default profile, then `profiles.defaults`.
fn layers(root: &Map<String, Value>) -> Vec<&Map<String, Value>> {
    let (defaults, list) = match root.get("profiles") {
        Some(Value::Object(profiles)) => (
            profiles.get("defaults").and_then(Value::as_object),
            profiles.get("list").and_then(Value::as_array),
        ),
        // The older form is the list alone.
        Some(Value::Array(list)) => (None, Some(list)),
        _ => (None, None),
    };
    let wanted = root.get("defaultProfile").and_then(Value::as_str);
    let profile = wanted.and_then(|wanted| {
        let profiles = || list.into_iter().flatten().filter_map(Value::as_object);
        profiles()
            .find(|p| text_of(p, "guid").is_some_and(|guid| guid.eq_ignore_ascii_case(wanted)))
            .or_else(|| profiles().find(|p| text_of(p, "name") == Some(wanted)))
    });
    profile.into_iter().chain(defaults).collect()
}

fn text_of<'a>(object: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    object.get(key).and_then(Value::as_str)
}

/// What the first layer that has a usable value says.
fn first<'a, T>(
    layers: &[&'a Map<String, Value>],
    read: impl Fn(&'a Map<String, Value>) -> Option<T>,
) -> Option<T> {
    layers.iter().copied().find_map(read)
}

/// The values of a font property in one layer, the newer spelling first.
fn font<'a>(
    layer: &'a Map<String, Value>,
    new: &str,
    old: &str,
) -> Option<impl Iterator<Item = &'a Value>> {
    let new = layer.get("font").and_then(|font| font.get(new));
    Some(new.into_iter().chain(layer.get(old)))
}

fn weight(value: &Value) -> Option<String> {
    let number = match value {
        Value::Number(number) => number.as_f64()?,
        Value::String(name) => match name.as_str() {
            "thin" => 100.0,
            "extra-light" => 200.0,
            "light" => 300.0,
            "semi-light" => 350.0,
            "normal" => 400.0,
            "medium" => 500.0,
            "semi-bold" => 600.0,
            "bold" => 700.0,
            "extra-bold" => 800.0,
            "black" => 900.0,
            "extra-black" => 950.0,
            _ => return None,
        },
        _ => return None,
    };
    Some(
        match ((number / 100.0).round() * 100.0).clamp(100.0, 900.0) as u32 {
            400 => "normal".into(),
            700 => "bold".into(),
            hundreds => hundreds.to_string(),
        },
    )
}

fn cursor_shape(theirs: &str) -> Option<&'static str> {
    match theirs {
        "bar" => Some("bar"),
        "underscore" | "doubleUnderscore" | "vintage" => Some("underline"),
        "filledBox" | "emptyBox" => Some("block"),
        _ => None,
    }
}

/// A CSS font list: the faces of Windows Terminal, then our own to fall back on.
fn families(face: &str, fallback: &str) -> String {
    let mut all: Vec<&str> = Vec::new();
    for name in face.split(',').chain(fallback.split(',')) {
        let name = name.trim().trim_matches(['"', '\'']).trim();
        if !name.is_empty() && !all.iter().any(|n| n.eq_ignore_ascii_case(name)) {
            all.push(name);
        }
    }
    let written: Vec<String> = all.into_iter().map(css_family).collect();
    written.join(", ")
}

/// Quoted when CSS would not read the name as it is.
fn css_family(name: &str) -> String {
    let word = |word: &str| {
        word.starts_with(|c: char| c.is_alphabetic())
            && word
                .chars()
                .all(|c| c.is_alphanumeric() || "-_".contains(c))
    };
    if name.split_whitespace().all(word) {
        name.to_string()
    } else {
        format!("\"{}\"", name.replace(['\\', '"'], ""))
    }
}

/// `#rgb`, `#rrggbb` or `#rrggbbaa` as `#rrggbb`.
fn color(value: &Value) -> Option<String> {
    let hex = value.as_str()?.strip_prefix('#')?;
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let long = match hex.len() {
        3 => hex.chars().flat_map(|c| [c, c]).collect(),
        6 | 8 => hex[..6].to_string(),
        _ => return None,
    };
    Some(format!("#{}", long.to_ascii_lowercase()))
}

/// A scheme of the file; `None` when one of the 16 colors is missing.
fn own_scheme(value: &Value) -> Option<ColorScheme> {
    let name = value.get("name")?.as_str()?;
    let mut colors = Vec::with_capacity(20);
    for (key, default) in WT_SCHEME_DEFAULTS {
        let given = value.get(key).and_then(color);
        colors.push(given.unwrap_or_else(|| default.to_string()));
    }
    for key in ANSI {
        colors.push(value.get(key).and_then(color)?);
    }
    Some(ColorScheme::new(name, colors.try_into().ok()?))
}

/// The name of the scheme to use, and the scheme when it is not a built-in one.
/// A name that is not known shows as `DogEar`.
fn scheme(
    root: &Map<String, Value>,
    layers: &[&Map<String, Value>],
) -> (String, Option<ColorScheme>) {
    let name = first(layers, |layer| {
        let value = layer.get("colorScheme")?;
        // A pair follows the theme of Windows Terminal; ours is dark.
        value.as_str().or_else(|| value.get("dark")?.as_str())
    })
    .unwrap_or(WT_SCHEME);
    let builtin = builtin_schemes();
    let own = root
        .get("schemes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(own_scheme)
        .find(|s| s.name == name);
    let base = own
        .or_else(|| builtin.iter().find(|s| s.name == name).cloned())
        .or_else(|| builtin.iter().find(|s| s.name == DEFAULT_SCHEME).cloned());
    let Some(base) = base else {
        return (DEFAULT_SCHEME.into(), None);
    };

    let mut shown = base.clone();
    for (field, key) in [
        (&mut shown.background, "background"),
        (&mut shown.foreground, "foreground"),
        (&mut shown.cursor, "cursorColor"),
        (&mut shown.selection, "selectionBackground"),
    ] {
        if let Some(own) = first(layers, |layer| color(layer.get(key)?)) {
            *field = own;
        }
    }
    if shown != base {
        shown.name = format!("{} (Windows Terminal)", base.name);
    }
    let name = shown.name.clone();
    let known = builtin.contains(&shown);
    (name, (!known).then_some(shown))
}
