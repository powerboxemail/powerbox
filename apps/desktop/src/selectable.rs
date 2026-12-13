use std::ops::Range;

/// Tracks active text selection inside a rendered email body or quoted block.
#[derive(Debug, Clone)]
pub struct TextSelection {
    pub block_id: String,
    pub text: String,
    pub anchor: usize,
    pub head: usize,
    pub dragging: bool,
}

impl TextSelection {
    pub fn range(&self) -> Option<Range<usize>> {
        let a = clamp_char_boundary(&self.text, self.anchor);
        let b = clamp_char_boundary(&self.text, self.head);
        let (start, end) = if a <= b { (a, b) } else { (b, a) };
        if start < end {
            Some(start..end)
        } else {
            None
        }
    }

    pub fn selected_str(&self) -> Option<&str> {
        let range = self.range()?;
        self.text.get(range)
    }
}

/// Caret + selection state for an editable text field (single-line or multiline).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct InputCursor {
    pub anchor: usize,
    pub head: usize,
    pub dragging: bool,
}

impl InputCursor {
    pub fn at_end(text: &str) -> Self {
        let end = text.len();
        Self {
            anchor: end,
            head: end,
            dragging: false,
        }
    }

    pub fn clamp(&mut self, text: &str) {
        self.anchor = clamp_char_boundary(text, self.anchor);
        self.head = clamp_char_boundary(text, self.head);
    }

    pub fn set_caret(&mut self, text: &str, pos: usize) {
        let p = clamp_char_boundary(text, pos);
        self.anchor = p;
        self.head = p;
    }

    pub fn select_all(&mut self, text: &str) {
        self.anchor = 0;
        self.head = text.len();
        self.dragging = false;
    }

    pub fn range(&self, text: &str) -> Option<Range<usize>> {
        let a = clamp_char_boundary(text, self.anchor);
        let b = clamp_char_boundary(text, self.head);
        let (s, e) = if a <= b { (a, b) } else { (b, a) };
        if s < e { Some(s..e) } else { None }
    }

    pub fn selected_str<'a>(&self, text: &'a str) -> Option<&'a str> {
        let r = self.range(text)?;
        text.get(r)
    }

    pub fn move_left(&mut self, text: &str, by_word: bool, to_line_start: bool, extend: bool) {
        self.clamp(text);
        if !extend
            && !by_word
            && !to_line_start
            && let Some(r) = self.range(text)
        {
            self.anchor = r.start;
            self.head = r.start;
            return;
        }
        let next = if to_line_start {
            line_start_at(text, self.head)
        } else if by_word {
            prev_word_boundary(text, self.head)
        } else {
            prev_char_boundary(text, self.head)
        };
        self.head = next;
        if !extend {
            self.anchor = next;
        }
    }

    pub fn move_right(&mut self, text: &str, by_word: bool, to_line_end: bool, extend: bool) {
        self.clamp(text);
        if !extend
            && !by_word
            && !to_line_end
            && let Some(r) = self.range(text)
        {
            self.anchor = r.end;
            self.head = r.end;
            return;
        }
        let next = if to_line_end {
            line_end_at(text, self.head)
        } else if by_word {
            next_word_boundary(text, self.head)
        } else {
            next_char_boundary(text, self.head)
        };
        self.head = next;
        if !extend {
            self.anchor = next;
        }
    }

    pub fn move_vertical(&mut self, text: &str, up: bool, extend: bool) {
        self.clamp(text);
        let cur_start = line_start_at(text, self.head);
        let col_chars = text[cur_start..self.head].chars().count();
        let next = if up {
            if cur_start == 0 {
                0
            } else {
                let prev_end = cur_start - 1; // byte index of '\n'
                let prev_start = line_start_at(text, prev_end);
                byte_at_char_col(&text[prev_start..prev_end], col_chars) + prev_start
            }
        } else {
            let cur_end = line_end_at(text, self.head);
            if cur_end >= text.len() {
                text.len()
            } else {
                let next_start = cur_end + 1;
                let next_end = line_end_at(text, next_start);
                byte_at_char_col(&text[next_start..next_end], col_chars) + next_start
            }
        };
        self.head = next;
        if !extend {
            self.anchor = next;
        }
    }

    pub fn insert_str(&mut self, text: &mut String, s: &str) {
        self.clamp(text);
        let (start, end) = self
            .range(text)
            .map(|r| (r.start, r.end))
            .unwrap_or((self.head, self.head));
        text.replace_range(start..end, s);
        let pos = start + s.len();
        self.anchor = pos;
        self.head = pos;
    }

    pub fn backspace(&mut self, text: &mut String, by_word: bool, to_line_start: bool) {
        self.clamp(text);
        if let Some(r) = self.range(text) {
            text.replace_range(r.clone(), "");
            self.anchor = r.start;
            self.head = r.start;
            return;
        }
        if self.head == 0 {
            return;
        }
        let target = if to_line_start {
            let ls = line_start_at(text, self.head);
            if ls == self.head && ls > 0 {
                ls - 1
            } else {
                ls
            }
        } else if by_word {
            prev_word_boundary(text, self.head)
        } else {
            prev_char_boundary(text, self.head)
        };
        text.replace_range(target..self.head, "");
        self.anchor = target;
        self.head = target;
    }

    pub fn delete_forward(&mut self, text: &mut String, by_word: bool) {
        self.clamp(text);
        if let Some(r) = self.range(text) {
            text.replace_range(r.clone(), "");
            self.anchor = r.start;
            self.head = r.start;
            return;
        }
        if self.head >= text.len() {
            return;
        }
        let target = if by_word {
            next_word_boundary(text, self.head)
        } else {
            next_char_boundary(text, self.head)
        };
        text.replace_range(self.head..target, "");
    }

    pub fn cut(&mut self, text: &mut String) -> Option<String> {
        self.clamp(text);
        let r = self.range(text)?;
        let out = text[r.clone()].to_string();
        text.replace_range(r.clone(), "");
        self.anchor = r.start;
        self.head = r.start;
        Some(out)
    }

    /// Formats `text` for rendering when focused:
    /// - If a selection range exists, returns `(text, Some(range), None)` (no caret bar inserted).
    /// - Otherwise inserts a thin vertical bar `│` (3 bytes) at `head` and returns `(display, None, Some(caret_range))`.
    pub fn render_focused(&self, text: &str) -> (String, Option<Range<usize>>, Option<Range<usize>>) {
        let mut c = *self;
        c.clamp(text);
        if let Some(sel) = c.range(text) {
            return (text.to_string(), Some(sel), None);
        }
        let caret = "│";
        let mut out = String::with_capacity(text.len() + caret.len());
        out.push_str(&text[..c.head]);
        out.push_str(caret);
        out.push_str(&text[c.head..]);
        (out, None, Some(c.head..c.head + caret.len()))
    }

    /// Maps a byte index from `render_focused` back onto a valid byte index in the underlying `text`.
    pub fn display_idx_to_text_idx(&self, text: &str, display_idx: usize) -> usize {
        let mut c = *self;
        c.clamp(text);
        if c.range(text).is_some() {
            return clamp_char_boundary(text, display_idx);
        }
        let caret_len = "│".len();
        let mapped = if display_idx <= c.head {
            display_idx
        } else {
            display_idx.saturating_sub(caret_len)
        };
        clamp_char_boundary(text, mapped)
    }
}

/// Snaps any byte index onto a valid UTF-8 char boundary within `0..=text.len()`.
pub fn clamp_char_boundary(text: &str, idx: usize) -> usize {
    let mut i = idx.min(text.len());
    while i > 0 && !text.is_char_boundary(i) {
        i -= 1;
    }
    i
}

pub fn prev_char_boundary(text: &str, idx: usize) -> usize {
    let pos = clamp_char_boundary(text, idx);
    text[..pos]
        .char_indices()
        .next_back()
        .map(|(i, _)| i)
        .unwrap_or(0)
}

pub fn next_char_boundary(text: &str, idx: usize) -> usize {
    let pos = clamp_char_boundary(text, idx);
    text[pos..]
        .chars()
        .next()
        .map(|ch| pos + ch.len_utf8())
        .unwrap_or(text.len())
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-' | '@' | '.')
}

pub fn prev_word_boundary(text: &str, idx: usize) -> usize {
    let pos = clamp_char_boundary(text, idx);
    let mut iter = text[..pos].char_indices().rev().peekable();
    // Skip whitespace / non-word separators first.
    while let Some(&(_, ch)) = iter.peek() {
        if is_word_char(ch) {
            break;
        }
        iter.next();
    }
    let mut start = iter.peek().map(|&(i, _)| i).unwrap_or(0);
    for (i, ch) in iter {
        if is_word_char(ch) {
            start = i;
        } else {
            break;
        }
    }
    start
}

pub fn next_word_boundary(text: &str, idx: usize) -> usize {
    let pos = clamp_char_boundary(text, idx);
    let mut iter = text[pos..].char_indices().peekable();
    while let Some(&(_, ch)) = iter.peek() {
        if is_word_char(ch) {
            break;
        }
        iter.next();
    }
    let mut end = pos;
    for (rel, ch) in iter {
        if is_word_char(ch) {
            end = pos + rel + ch.len_utf8();
        } else {
            return pos + rel;
        }
    }
    end.max(pos)
}

pub fn line_start_at(text: &str, idx: usize) -> usize {
    let pos = clamp_char_boundary(text, idx);
    text[..pos].rfind('\n').map(|i| i + 1).unwrap_or(0)
}

pub fn line_end_at(text: &str, idx: usize) -> usize {
    let pos = clamp_char_boundary(text, idx);
    text[pos..].find('\n').map(|rel| pos + rel).unwrap_or(text.len())
}

fn byte_at_char_col(line: &str, col: usize) -> usize {
    line.char_indices()
        .nth(col)
        .map(|(i, _)| i)
        .unwrap_or(line.len())
}

/// Expands a double-click byte index to the surrounding word (`alphanumeric` or `_`/`-`/`@`/`.`).
pub fn word_range_at(text: &str, idx: usize) -> Range<usize> {
    if text.is_empty() {
        return 0..0;
    }
    let pos = clamp_char_boundary(text, idx).min(text.len());

    let mut start = pos;
    for (i, ch) in text[..pos].char_indices().rev() {
        if is_word_char(ch) {
            start = i;
        } else {
            break;
        }
    }

    let mut end = pos;
    for (rel, ch) in text[pos..].char_indices() {
        if is_word_char(ch) {
            end = pos + rel + ch.len_utf8();
        } else {
            break;
        }
    }
    start..end
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selection_handles_utf8_boundaries_and_word_double_click() {
        let text = "Email maya@northstar.co — instant search!";
        let r = word_range_at(text, 8);
        assert_eq!(&text[r], "maya@northstar.co");

        let sel = TextSelection {
            block_id: "m1".into(),
            text: text.into(),
            anchor: 24,
            head: 6,
            dragging: false,
        };
        assert_eq!(sel.selected_str(), Some("maya@northstar.co "));
    }

    #[test]
    fn input_cursor_edits_words_lines_selections_and_utf8_cleanly() {
        let mut s = String::from("hello café\nsecond line");
        let mut c = InputCursor::at_end(&s);

        // Move up a line preserving column, then jump to line start and insert.
        c.move_vertical(&s, true, false);
        assert_eq!(c.head, "hello café".len());
        c.move_left(&s, true, false, true);
        assert_eq!(c.selected_str(&s), Some("café"));
        c.insert_str(&mut s, "world");
        assert_eq!(s, "hello world\nsecond line");

        // Backspace word and forward delete.
        c.backspace(&mut s, true, false);
        assert_eq!(s, "hello \nsecond line");
        c.delete_forward(&mut s, false);
        assert_eq!(s, "hello second line");

        // Select all & cut.
        c.select_all(&s);
        assert_eq!(c.cut(&mut s), Some("hello second line".into()));
        assert_eq!(s, "");
    }
}
