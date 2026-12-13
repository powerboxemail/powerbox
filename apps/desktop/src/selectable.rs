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

/// Snaps any byte index onto a valid UTF-8 char boundary within `0..=text.len()`.
pub fn clamp_char_boundary(text: &str, idx: usize) -> usize {
    let mut i = idx.min(text.len());
    while i > 0 && !text.is_char_boundary(i) {
        i -= 1;
    }
    i
}

/// Expands a double-click byte index to the surrounding word (`alphanumeric` or `_`/`-`/`@`/`.`).
pub fn word_range_at(text: &str, idx: usize) -> Range<usize> {
    if text.is_empty() {
        return 0..0;
    }
    let pos = clamp_char_boundary(text, idx).min(text.len());
    let is_word = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | '@' | '.');

    let mut start = pos;
    for (i, ch) in text[..pos].char_indices().rev() {
        if is_word(ch) {
            start = i;
        } else {
            break;
        }
    }

    let mut end = pos;
    for (rel, ch) in text[pos..].char_indices() {
        if is_word(ch) {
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
}
