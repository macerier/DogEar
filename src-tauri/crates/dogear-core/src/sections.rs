//! The sections of the sidebar, in the order shown.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::json::clamp_integer;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SectionId {
    Projects,
    Past,
    Files,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarSection {
    pub id: SectionId,
    pub collapsed: bool,
    /// The projects are never hidden.
    pub hidden: bool,
    /// Not used for the projects, which take the room that is left.
    pub height: i64,
}

/// In the default order, which is that of [`SectionId`].
pub(crate) fn default_sections(files_height: i64) -> Vec<SidebarSection> {
    let section = |id, collapsed, height| SidebarSection {
        id,
        collapsed,
        hidden: false,
        height,
    };
    vec![
        section(SectionId::Projects, false, 0),
        section(SectionId::Past, true, 220),
        section(SectionId::Files, false, files_height),
    ]
}

/// Leaves each section once, a missing one before the first that follows it by default.
pub(crate) fn repair_sections(sections: &mut Vec<SidebarSection>, files_height: i64) {
    let mut seen = HashSet::new();
    sections.retain(|section| seen.insert(section.id));
    for default in default_sections(files_height) {
        if seen.contains(&default.id) {
            continue;
        }
        let at = sections
            .iter()
            .position(|s| s.id as usize > default.id as usize)
            .unwrap_or(sections.len());
        sections.insert(at, default);
    }
    for section in sections {
        if section.id == SectionId::Projects {
            (section.hidden, section.height) = (false, 0);
        } else {
            section.height = section.height.clamp(80, 1200);
        }
    }
}

/// An entry that cannot be read, or a whole list that cannot, counts as not there.
pub(crate) fn readable_sections<'de, D: serde::Deserializer<'de>>(
    value: D,
) -> Result<Vec<SidebarSection>, D::Error> {
    let Value::Array(items) = Value::deserialize(value)? else {
        return Ok(Vec::new());
    };
    let read = |mut item: Value| {
        if let Value::Object(section) = &mut item {
            clamp_integer(section, "height", i64::MIN, i64::MAX);
        }
        serde_json::from_value(item).ok()
    };
    Ok(items.into_iter().filter_map(read).collect())
}
