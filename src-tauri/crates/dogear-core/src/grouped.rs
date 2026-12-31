//! Lists whose members of one group are next to each other: the tabs of a project, and the
//! projects.

use uuid::Uuid;

use crate::model::{Group, Project, Tab};

pub(crate) trait Grouped {
    fn id(&self) -> Uuid;
    fn group(&self) -> Option<Uuid>;
    fn set_group(&mut self, group: Option<Uuid>);
}

impl Grouped for Tab {
    fn id(&self) -> Uuid {
        self.id
    }
    fn group(&self) -> Option<Uuid> {
        self.group_id
    }
    fn set_group(&mut self, group: Option<Uuid>) {
        self.group_id = group;
    }
}

impl Grouped for Project {
    fn id(&self) -> Uuid {
        self.id
    }
    fn group(&self) -> Option<Uuid> {
        self.project_group_id
    }
    fn set_group(&mut self, group: Option<Uuid>) {
        self.project_group_id = group;
    }
}

/// Puts the members of each group together, where the first of them is, and takes out of
/// any group those of one that does not exist.
pub(crate) fn regroup<T: Grouped>(items: &mut Vec<T>, groups: &[Group]) {
    for item in items.iter_mut() {
        if item
            .group()
            .is_some_and(|id| !groups.iter().any(|g| g.id == id))
        {
            item.set_group(None);
        }
    }
    let mut rest = std::mem::take(items);
    while !rest.is_empty() {
        let group = rest[0].group();
        if group.is_none() {
            items.push(rest.remove(0));
            continue;
        }
        let (block, others): (Vec<T>, Vec<T>) =
            rest.into_iter().partition(|item| item.group() == group);
        items.extend(block);
        rest = others;
    }
}

/// Where an item added to the group goes; the end of the list without one.
pub(crate) fn end_of<T: Grouped>(items: &[T], group: Option<Uuid>) -> usize {
    group
        .and_then(|id| items.iter().rposition(|i| i.group() == Some(id)))
        .map_or(items.len(), |last| last + 1)
}

/// The first member of the group that the item at `at` is in, or `at`.
fn start_of_block<T: Grouped>(items: &[T], at: usize) -> usize {
    let group = items[at].group();
    if group.is_none() {
        return at;
    }
    items.iter().position(|i| i.group() == group).unwrap_or(at)
}

/// Puts the item at `index` into a group, or out of any, just before another one; `None` is
/// the end of the group, or of the list. The group and `before` have to exist.
pub(crate) fn move_item<T: Grouped>(
    items: &mut Vec<T>,
    groups: &[Group],
    index: usize,
    group: Option<Uuid>,
    before: Option<Uuid>,
) {
    // Before itself means where it is.
    let before = match before {
        Some(before) if before == items[index].id() => items.get(index + 1).map(Grouped::id),
        before => before,
    };
    let mut item = items.remove(index);
    item.set_group(group);
    let members = group.is_some() && items.iter().any(|i| i.group() == group);
    let at = match before.and_then(|before| items.iter().position(|i| i.id() == before)) {
        // An item outside a group says nothing about the place inside it.
        Some(at) if members && items[at].group() != group => end_of(items, group),
        Some(at) if members => at,
        Some(at) => start_of_block(items, at),
        None => end_of(items, group),
    };
    items.insert(at, item);
    regroup(items, groups);
}

/// The chosen items move together, into the group, to where the first of them is.
pub(crate) fn gather<T: Grouped>(
    items: &mut Vec<T>,
    groups: &[Group],
    chosen: &[Uuid],
    group: Uuid,
) {
    let chosen = |item: &T| chosen.contains(&item.id());
    let Some(at) = items.iter().position(chosen) else {
        return;
    };
    let (mut block, rest): (Vec<T>, Vec<T>) = std::mem::take(items).into_iter().partition(chosen);
    for item in &mut block {
        item.set_group(Some(group));
    }
    *items = rest;
    items.splice(at..at, block);
    regroup(items, groups);
}

/// Moves the members of a group together before an item, or before its group if it has
/// one; `None` is the end. `before` has to exist. An empty group has no place to change.
pub(crate) fn move_block<T: Grouped>(items: &mut Vec<T>, group: Uuid, before: Option<Uuid>) {
    let position = |items: &[T]| before.and_then(|b| items.iter().position(|i| i.id() == b));
    if position(items).is_some_and(|at| items[at].group() == Some(group)) {
        return;
    }
    let (block, rest): (Vec<T>, Vec<T>) = std::mem::take(items)
        .into_iter()
        .partition(|item| item.group() == Some(group));
    *items = rest;
    let at = position(items).map_or(items.len(), |at| start_of_block(items, at));
    items.splice(at..at, block);
}
