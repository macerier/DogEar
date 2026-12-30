//! The panes of one area: a tree of splits whose leaves are tabs, and the operations on it.
//! An area is `(panes, active tab, tabs in order)`; no tree means one pane that shows the
//! active tab. A failed operation changes nothing.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum PaneNode {
    Leaf {
        tab: Uuid,
    },
    Split {
        split: Axis,
        children: Vec<PaneNode>,
        /// Fractions of the whole, one for each child.
        #[serde(default)]
        sizes: Vec<f64>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Axis {
    /// Side by side.
    Row,
    Column,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Left,
    Right,
    Up,
    Down,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PaneError {
    #[error("the tab is not one of this window or project: {0}")]
    UnknownTab(Uuid),
    #[error("the tab is in no pane: {0}")]
    NotShown(Uuid),
    #[error("there is no other tab to show")]
    NoOtherTab,
    #[error("there is only one pane")]
    OnlyPane,
    #[error("no split at this place")]
    BadPath,
    #[error("the sizes do not fit the split")]
    BadSizes,
}

impl PaneError {
    /// The name in the shared cases.
    pub fn code(&self) -> &'static str {
        match self {
            Self::UnknownTab(_) => "unknownTab",
            Self::NotShown(_) => "notShown",
            Self::NoOtherTab => "noOtherTab",
            Self::OnlyPane => "onlyPane",
            Self::BadPath => "badPath",
            Self::BadSizes => "badSizes",
        }
    }
}

impl PaneNode {
    /// The tabs of the leaves, in order.
    pub fn tabs(&self) -> Vec<Uuid> {
        match self {
            Self::Leaf { tab } => vec![*tab],
            Self::Split { children, .. } => children.iter().flat_map(Self::tabs).collect(),
        }
    }

    pub fn contains(&self, id: Uuid) -> bool {
        match self {
            Self::Leaf { tab } => *tab == id,
            Self::Split { children, .. } => children.iter().any(|c| c.contains(id)),
        }
    }

    fn first(&self) -> Option<Uuid> {
        match self {
            Self::Leaf { tab } => Some(*tab),
            Self::Split { children, .. } => children.first()?.first(),
        }
    }

    fn last(&self) -> Option<Uuid> {
        match self {
            Self::Leaf { tab } => Some(*tab),
            Self::Split { children, .. } => children.last()?.last(),
        }
    }

    /// Renames leaves all at once, so that two can change places.
    fn map(&mut self, to: &impl Fn(Uuid) -> Uuid) {
        match self {
            Self::Leaf { tab } => *tab = to(*tab),
            Self::Split { children, .. } => children.iter_mut().for_each(|c| c.map(to)),
        }
    }

    /// Takes the leaf of a tab out of the split it is in. Returns the leaf next to it in the
    /// sibling that got its share; `None` when there is no such split.
    fn remove(&mut self, id: Uuid) -> Option<Uuid> {
        let Self::Split {
            children, sizes, ..
        } = self
        else {
            return None;
        };
        let leaf = Self::Leaf { tab: id };
        let Some(at) = children.iter().position(|c| *c == leaf) else {
            return children.iter_mut().find_map(|c| c.remove(id));
        };
        if children.len() < 2 {
            return None;
        }
        children.remove(at);
        let share = sizes.remove(at);
        let heir = at.saturating_sub(1);
        sizes[heir] += share;
        if at > 0 {
            children[heir].last()
        } else {
            children[heir].first()
        }
    }

    /// Splits the leaf of `target` in half, `tab` on `side`.
    fn split_leaf(&mut self, target: Uuid, side: Side, tab: Uuid) {
        match self {
            Self::Leaf { tab: at } if *at == target => {
                let mut children = vec![Self::Leaf { tab: target }, Self::Leaf { tab }];
                if matches!(side, Side::Left | Side::Up) {
                    children.reverse();
                }
                *self = Self::Split {
                    split: match side {
                        Side::Left | Side::Right => Axis::Row,
                        Side::Up | Side::Down => Axis::Column,
                    },
                    children,
                    sizes: vec![0.5, 0.5],
                };
            }
            Self::Leaf { .. } => {}
            Self::Split { children, .. } => {
                for child in children {
                    child.split_leaf(target, side, tab);
                }
            }
        }
    }

    /// Flattens splits of the direction of their parent and replaces a split of one child
    /// with it. A split with no child stays for the caller to drop.
    fn flatten(&mut self) {
        let Self::Split {
            split,
            children,
            sizes,
        } = self
        else {
            return;
        };
        let (mut flat, mut shares) = (Vec::new(), Vec::new());
        for (mut child, size) in std::mem::take(children).into_iter().zip(sizes.drain(..)) {
            child.flatten();
            match child {
                Self::Split {
                    split: inner,
                    children,
                    sizes,
                } if inner == *split => {
                    flat.extend(children);
                    shares.extend(sizes.into_iter().map(|s| s * size));
                }
                child => {
                    flat.push(child);
                    shares.push(size);
                }
            }
        }
        (*children, *sizes) = (flat, shares);
        if children.len() == 1 {
            *self = children.remove(0);
        }
    }

    /// Without the leaves that `keep` refuses, with equal sizes where they make no sense.
    fn pruned(self, keep: &mut impl FnMut(Uuid) -> bool) -> Option<Self> {
        let (split, children, mut sizes) = match self {
            Self::Leaf { tab } => return keep(tab).then_some(Self::Leaf { tab }),
            Self::Split {
                split,
                children,
                sizes,
            } => (split, children, sizes),
        };
        let sum: f64 = sizes.iter().sum();
        let sound = sizes.len() == children.len()
            && sizes.iter().all(|s| s.is_finite() && *s > 0.0)
            && (sum - 1.0).abs() <= 1e-6;
        if !sound {
            sizes = vec![1.0 / children.len() as f64; children.len()];
        }
        let mut kept = Vec::new();
        let mut shares = Vec::new();
        // The share of a dropped child goes where that of a closed pane goes.
        let mut waiting = 0.0;
        for (child, size) in children.into_iter().zip(sizes) {
            match child.pruned(keep) {
                Some(child) => {
                    kept.push(child);
                    shares.push(size + std::mem::take(&mut waiting));
                }
                None => match shares.last_mut() {
                    Some(before) => *before += size,
                    None => waiting += size,
                },
            }
        }
        (!kept.is_empty()).then_some(Self::Split {
            split,
            children: kept,
            sizes: shares,
        })
    }
}

/// Stores a tree in its canonical form: flat, and nothing for a single pane.
fn store(panes: &mut Option<PaneNode>, mut tree: PaneNode) {
    tree.flatten();
    *panes = matches!(tree, PaneNode::Split { .. }).then_some(tree);
}

fn shows(panes: &Option<PaneNode>, active: Option<Uuid>, tab: Uuid) -> bool {
    match panes {
        Some(tree) => tree.contains(tab),
        None => active == Some(tab),
    }
}

/// The tree with the single pane written out.
fn tree_of(panes: &Option<PaneNode>, shown: Uuid) -> PaneNode {
    panes.clone().unwrap_or(PaneNode::Leaf { tab: shown })
}

fn known(tabs: &[Uuid], tab: Uuid) -> Result<(), PaneError> {
    tabs.contains(&tab)
        .then_some(())
        .ok_or(PaneError::UnknownTab(tab))
}

/// The first tab of the area in no pane, looking forward from `from` and then from the start.
fn next_hidden(tree: &PaneNode, tabs: &[Uuid], from: Uuid, gone: &HashSet<Uuid>) -> Option<Uuid> {
    let start = tabs.iter().position(|t| *t == from).map_or(0, |at| at + 1);
    let after = tabs[start..].iter().chain(&tabs[..start]);
    after
        .copied()
        .find(|t| *t != from && !gone.contains(t) && !tree.contains(*t))
}

pub fn split(
    panes: &mut Option<PaneNode>,
    active: &mut Option<Uuid>,
    tabs: &[Uuid],
    target: Uuid,
    side: Side,
    tab: Uuid,
) -> Result<(), PaneError> {
    known(tabs, target)?;
    known(tabs, tab)?;
    if !shows(panes, *active, target) {
        return Err(PaneError::NotShown(target));
    }
    let mut tree = tree_of(panes, target);
    if tab == target {
        let other = next_hidden(&tree, tabs, tab, &HashSet::new()).ok_or(PaneError::NoOtherTab)?;
        tree.map(&|t| if t == tab { other } else { t });
        tree.split_leaf(other, side, tab);
    } else {
        if tree.remove(tab).is_some() {
            tree.flatten();
        }
        tree.split_leaf(target, side, tab);
    }
    store(panes, tree);
    *active = Some(tab);
    Ok(())
}

/// Shows `tab` in the pane of `target`; two visible tabs change places.
pub fn place(
    panes: &mut Option<PaneNode>,
    active: &mut Option<Uuid>,
    tabs: &[Uuid],
    target: Uuid,
    tab: Uuid,
) -> Result<(), PaneError> {
    known(tabs, target)?;
    known(tabs, tab)?;
    if !shows(panes, *active, target) {
        return Err(PaneError::NotShown(target));
    }
    if let Some(tree) = panes {
        tree.map(&|t| match t {
            t if t == target => tab,
            t if t == tab => target,
            t => t,
        });
    }
    *active = Some(tab);
    Ok(())
}

/// The tab stays in the area, in no pane.
pub fn close_pane(
    panes: &mut Option<PaneNode>,
    active: &mut Option<Uuid>,
    tab: Uuid,
) -> Result<(), PaneError> {
    let Some(mut tree) = panes.clone() else {
        return Err(PaneError::OnlyPane);
    };
    if !tree.contains(tab) {
        return Err(PaneError::NotShown(tab));
    }
    let nearest = tree.remove(tab).ok_or(PaneError::OnlyPane)?;
    if *active == Some(tab) {
        *active = Some(nearest);
    }
    store(panes, tree);
    Ok(())
}

/// `path` is the indexes of the children from the root to the split.
pub fn resize(
    panes: &mut Option<PaneNode>,
    path: &[usize],
    sizes: &[f64],
) -> Result<(), PaneError> {
    let mut node = panes.as_mut().ok_or(PaneError::BadPath)?;
    for &index in path {
        let PaneNode::Split { children, .. } = node else {
            return Err(PaneError::BadPath);
        };
        node = children.get_mut(index).ok_or(PaneError::BadPath)?;
    }
    let PaneNode::Split {
        children,
        sizes: old,
        ..
    } = node
    else {
        return Err(PaneError::BadPath);
    };
    let sum: f64 = sizes.iter().sum();
    let new: Vec<f64> = sizes.iter().map(|s| s / sum).collect();
    let fits = |s: &f64| s.is_finite() && *s > 0.0;
    if sizes.len() != children.len() || !sizes.iter().all(fits) || !new.iter().all(fits) {
        return Err(PaneError::BadSizes);
    }
    *old = new;
    Ok(())
}

/// A visible tab becomes active; a hidden one takes the pane of the active tab.
pub fn activate(
    panes: &mut Option<PaneNode>,
    active: &mut Option<Uuid>,
    tabs: &[Uuid],
    tab: Uuid,
) -> Result<(), PaneError> {
    known(tabs, tab)?;
    if let (Some(tree), Some(current)) = (panes, *active) {
        if !tree.contains(tab) {
            tree.map(&|t| if t == current { tab } else { t });
        }
    }
    *active = Some(tab);
    Ok(())
}

/// Tabs are about to leave the area. `tabs` is the order with them still in it.
pub fn leave(
    panes: &mut Option<PaneNode>,
    active: &mut Option<Uuid>,
    tabs: &[Uuid],
    gone: &[Uuid],
) {
    let gone: HashSet<Uuid> = gone.iter().copied().collect();
    let Some(mut tree) = panes.clone() else {
        // The next tab that stays takes over, else the one before.
        if let Some(at) = tabs
            .iter()
            .position(|t| Some(*t) == *active && gone.contains(t))
        {
            let stays = |t: &&Uuid| !gone.contains(*t);
            let after = tabs[at..].iter().find(stays);
            *active = after
                .or_else(|| tabs[..at].iter().rev().find(stays))
                .copied();
        }
        return;
    };
    for &tab in tabs.iter().filter(|t| gone.contains(t)) {
        if !tree.contains(tab) {
            continue;
        }
        let takes_over = match next_hidden(&tree, tabs, tab, &gone) {
            Some(other) => {
                tree.map(&|t| if t == tab { other } else { t });
                other
            }
            None => match tree.remove(tab) {
                Some(nearest) => {
                    tree.flatten();
                    nearest
                }
                // The last pane, and no tab is left to show.
                None => {
                    (*panes, *active) = (None, None);
                    return;
                }
            },
        };
        if *active == Some(tab) {
            *active = Some(takes_over);
        }
    }
    store(panes, tree);
}

/// Makes what a file holds fit the area: unknown and repeated tabs are dropped, bad sizes
/// are made equal, and the active tab is one that is shown.
pub(crate) fn repair(panes: &mut Option<PaneNode>, active: &mut Option<Uuid>, tabs: &[Uuid]) {
    let area: HashSet<Uuid> = tabs.iter().copied().collect();
    let mut seen = HashSet::new();
    let tree = panes
        .take()
        .and_then(|tree| tree.pruned(&mut |t| area.contains(&t) && seen.insert(t)));
    let first = tree.as_ref().and_then(PaneNode::first);
    if !active.is_some_and(|t| area.contains(&t)) {
        *active = first.or_else(|| tabs.first().copied());
    }
    if let Some(tree) = tree {
        store(panes, tree);
    }
    if panes
        .as_ref()
        .is_some_and(|tree| !active.is_some_and(|t| tree.contains(t)))
    {
        *active = first;
    }
}

/// A `panes` value that cannot be read counts as none.
pub(crate) fn panes_or_none<'de, D: serde::Deserializer<'de>>(
    value: D,
) -> Result<Option<PaneNode>, D::Error> {
    let value = serde_json::Value::deserialize(value)?;
    Ok(serde_json::from_value(value).ok())
}
