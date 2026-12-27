//! Parses JSON with comments and trailing commas, keeping the place of every
//! value, so that a file can be changed without rewriting it.

use std::ops::Range;

use serde_json::Value;

const DEPTH_LIMIT: usize = 100;

#[derive(Debug)]
pub enum Kind {
    Object,
    Array,
    Scalar(Value),
}

#[derive(Debug)]
pub struct Node {
    pub start: usize,
    pub end: usize,
    pub kind: Kind,
    /// Members of an object or elements of an array.
    pub children: Vec<Child>,
}

#[derive(Debug)]
pub struct Child {
    pub key: Option<String>,
    /// Where the key starts, or the value in an array.
    pub start: usize,
    pub value: Node,
    pub comma: Option<usize>,
}

impl Node {
    pub fn is_object(&self) -> bool {
        matches!(self.kind, Kind::Object)
    }

    pub fn is_array(&self) -> bool {
        matches!(self.kind, Kind::Array)
    }

    /// The last member with this key wins, as when Claude Code reads the file.
    pub fn get(&self, key: &str) -> Option<&Node> {
        self.children
            .iter()
            .rev()
            .find(|c| c.key.as_deref() == Some(key))
            .map(|c| &c.value)
    }

    pub fn scalar(&self) -> Option<&Value> {
        match &self.kind {
            Kind::Scalar(value) => Some(value),
            _ => None,
        }
    }

    pub fn to_value(&self) -> Value {
        match &self.kind {
            Kind::Scalar(value) => value.clone(),
            Kind::Array => self.children.iter().map(|c| c.value.to_value()).collect(),
            Kind::Object => Value::Object(
                self.children
                    .iter()
                    .map(|c| (c.key.clone().unwrap_or_default(), c.value.to_value()))
                    .collect(),
            ),
        }
    }
}

#[derive(Debug)]
pub struct Document {
    pub root: Node,
    pub line_comments: Vec<Range<usize>>,
    pub block_comments: Vec<Range<usize>>,
    pub trailing_commas: bool,
}

impl Document {
    pub fn is_strict(&self) -> bool {
        self.line_comments.is_empty() && self.block_comments.is_empty() && !self.trailing_commas
    }
}

struct Parser<'a> {
    text: &'a str,
    at: usize,
    line_comments: Vec<Range<usize>>,
    block_comments: Vec<Range<usize>>,
    trailing_commas: bool,
}

pub fn parse(text: &str) -> Result<Document, String> {
    let mut parser = Parser {
        text,
        at: 0,
        line_comments: Vec::new(),
        block_comments: Vec::new(),
        trailing_commas: false,
    };
    parser.trivia()?;
    let root = parser.value(0)?;
    parser.trivia()?;
    if parser.at != text.len() {
        return Err(parser.error("unexpected text after the value"));
    }
    Ok(Document {
        root,
        line_comments: parser.line_comments,
        block_comments: parser.block_comments,
        trailing_commas: parser.trailing_commas,
    })
}

impl Parser<'_> {
    fn peek(&self) -> Option<u8> {
        self.text.as_bytes().get(self.at).copied()
    }

    fn error(&self, what: &str) -> String {
        let line = self.text[..self.at].matches('\n').count() + 1;
        format!("invalid JSON at line {line}: {what}")
    }

    fn trivia(&mut self) -> Result<(), String> {
        loop {
            let rest = &self.text[self.at..];
            if rest.starts_with([' ', '\t', '\r', '\n']) {
                self.at += 1;
            } else if rest.starts_with("//") {
                let len = rest.find(['\r', '\n']).unwrap_or(rest.len());
                self.line_comments.push(self.at..self.at + len);
                self.at += len;
            } else if let Some(inside) = rest.strip_prefix("/*") {
                let Some(len) = inside.find("*/") else {
                    return Err(self.error("a comment is not closed"));
                };
                self.block_comments.push(self.at..self.at + len + 4);
                self.at += len + 4;
            } else {
                return Ok(());
            }
        }
    }

    fn value(&mut self, depth: usize) -> Result<Node, String> {
        if depth > DEPTH_LIMIT {
            return Err(self.error("nested too deeply"));
        }
        let start = self.at;
        let (kind, children) = match self.peek() {
            Some(b'{') => (Kind::Object, self.container(b'}', depth)?),
            Some(b'[') => (Kind::Array, self.container(b']', depth)?),
            Some(b'"') => (Kind::Scalar(Value::String(self.string()?)), Vec::new()),
            _ => {
                let rest = &self.text[start..];
                let len = rest
                    .find(|c: char| !(c.is_ascii_alphanumeric() || "+-.".contains(c)))
                    .unwrap_or(rest.len());
                let value = serde_json::from_str(&rest[..len])
                    .map_err(|_| self.error("expected a value"))?;
                self.at += len;
                (Kind::Scalar(value), Vec::new())
            }
        };
        Ok(Node {
            start,
            end: self.at,
            kind,
            children,
        })
    }

    fn string(&mut self) -> Result<String, String> {
        let start = self.at;
        let mut escaped = false;
        for (i, b) in self.text.bytes().enumerate().skip(start + 1) {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                let value = serde_json::from_str(&self.text[start..=i])
                    .map_err(|_| self.error("a string is not valid"))?;
                self.at = i + 1;
                return Ok(value);
            }
        }
        Err(self.error("a string is not closed"))
    }

    fn container(&mut self, close: u8, depth: usize) -> Result<Vec<Child>, String> {
        let mut children: Vec<Child> = Vec::new();
        self.at += 1;
        loop {
            self.trivia()?;
            if self.peek() == Some(close) {
                self.trailing_commas |= children.last().is_some_and(|c| c.comma.is_some());
                self.at += 1;
                return Ok(children);
            }
            if children.last().is_some_and(|c| c.comma.is_none()) {
                return Err(self.error("expected a comma or the end"));
            }
            let start = self.at;
            let mut key = None;
            if close == b'}' {
                if self.peek() != Some(b'"') {
                    return Err(self.error("expected a key"));
                }
                key = Some(self.string()?);
                self.trivia()?;
                if self.peek() != Some(b':') {
                    return Err(self.error("expected a colon"));
                }
                self.at += 1;
                self.trivia()?;
            }
            let value = self.value(depth + 1)?;
            self.trivia()?;
            let comma = (self.peek() == Some(b',')).then_some(self.at);
            self.at += usize::from(comma.is_some());
            children.push(Child {
                key,
                start,
                value,
                comma,
            });
        }
    }
}
