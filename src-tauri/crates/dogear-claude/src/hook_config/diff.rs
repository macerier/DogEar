//! Line difference for the preview.

use serde::Serialize;

/// Above this the middle part is shown as removed and added as a whole.
const TABLE_LIMIT: usize = 4_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffKind {
    Same,
    Add,
    Remove,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DiffLine {
    pub kind: DiffKind,
    pub text: String,
}

pub fn lines(old: &str, new: &str) -> Vec<DiffLine> {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    let head = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let tail = a[head..]
        .iter()
        .rev()
        .zip(b[head..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let (x, y) = (&a[head..a.len() - tail], &b[head..b.len() - tail]);

    let mut out = Vec::new();
    let mut push = |kind, text: &str| {
        out.push(DiffLine {
            kind,
            text: text.to_string(),
        })
    };
    a[..head].iter().for_each(|l| push(DiffKind::Same, l));

    // Longest common subsequence of what is left.
    let width = y.len() + 1;
    let cells = (x.len() + 1) * width;
    let table = (cells <= TABLE_LIMIT).then(|| {
        let mut table = vec![0u32; cells];
        for i in (0..x.len()).rev() {
            for j in (0..y.len()).rev() {
                table[i * width + j] = if x[i] == y[j] {
                    table[(i + 1) * width + j + 1] + 1
                } else {
                    table[(i + 1) * width + j].max(table[i * width + j + 1])
                };
            }
        }
        table
    });
    let (mut i, mut j) = (0, 0);
    if let Some(table) = table {
        while i < x.len() && j < y.len() {
            if x[i] == y[j] {
                push(DiffKind::Same, x[i]);
                i += 1;
                j += 1;
            } else if table[(i + 1) * width + j] >= table[i * width + j + 1] {
                push(DiffKind::Remove, x[i]);
                i += 1;
            } else {
                push(DiffKind::Add, y[j]);
                j += 1;
            }
        }
    }
    x[i..].iter().for_each(|l| push(DiffKind::Remove, l));
    y[j..].iter().for_each(|l| push(DiffKind::Add, l));

    a[a.len() - tail..]
        .iter()
        .for_each(|l| push(DiffKind::Same, l));
    out
}
