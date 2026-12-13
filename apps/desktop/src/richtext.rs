use std::ops::Range;

use crate::theme::sanitize_display_text;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RichSpanKind {
    Bold,
    Italic,
    Code,
    Heading,
    Link { url: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RichSpan {
    pub range: Range<usize>,
    pub kind: RichSpanKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmailLink {
    pub label: String,
    pub url: String,
    pub domain: String,
    pub is_mailto: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlockedImage {
    pub alt: String,
    pub url: String,
    pub domain: String,
}

#[derive(Debug, Clone, Default)]
pub struct ParsedEmailBody {
    pub text: String,
    pub spans: Vec<RichSpan>,
    pub links: Vec<EmailLink>,
    pub blocked_images: Vec<BlockedImage>,
}

impl ParsedEmailBody {
    pub fn link_at_index(&self, byte_idx: usize) -> Option<&str> {
        for span in &self.spans {
            if let RichSpanKind::Link { url } = &span.kind
                && span.range.start <= byte_idx
                && byte_idx < span.range.end
            {
                return Some(url.as_str());
            }
        }
        None
    }
}

/// Validates and normalizes an outbound URL. Only `https://`, `http://`, and `mailto:` are allowed.
pub fn validate_safe_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return None;
    }
    if trimmed.chars().any(|c| c.is_control() || matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')) {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        let after_scheme = trimmed.split_once("://")?.1;
        let host = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
        if host.is_empty() || host.contains(char::is_whitespace) {
            return None;
        }
        return Some(trimmed.to_string());
    }
    if lower.starts_with("mailto:") {
        let addr = &trimmed[7..];
        if addr.contains('@') && !addr.contains(char::is_whitespace) {
            return Some(trimmed.to_string());
        }
    }
    None
}

pub fn extract_url_domain(url: &str) -> String {
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("mailto:") {
        return url[7..]
            .split('?')
            .next()
            .unwrap_or("")
            .to_string();
    }
    if let Some((_, rest)) = url.split_once("://") {
        return rest
            .split(['/', '?', '#'])
            .next()
            .unwrap_or("")
            .to_string();
    }
    String::new()
}

fn looks_like_html(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    const MARKERS: &[&str] = &[
        "<p", "<br", "<div", "<html", "<body", "<a ", "<strong", "<b ", "<b>", "<em", "<i ",
        "<i>", "<ul", "<ol", "<li", "<h1", "<h2", "<h3", "<table", "<img", "<blockquote",
        "<span", "<code", "<pre",
    ];
    MARKERS.iter().any(|m| lower.contains(m))
}

/// Parses an email body (HTML or plain text) into safe, selectable rich text with styled spans,
/// allowlisted clickable links, and blocked remote images (privacy-first).
pub fn parse_email_body(raw: &str) -> ParsedEmailBody {
    if looks_like_html(raw) {
        parse_html_body(raw)
    } else {
        parse_plain_body(raw)
    }
}

fn parse_plain_body(raw: &str) -> ParsedEmailBody {
    let clean = sanitize_display_text(raw);
    let mut parsed = ParsedEmailBody {
        text: clean.clone(),
        ..Default::default()
    };
    scan_inline_code(&clean, &mut parsed.spans);
    scan_plain_urls(&clean, &mut parsed.spans, &mut parsed.links);
    parsed
}

fn scan_inline_code(text: &str, spans: &mut Vec<RichSpan>) {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'`'
            && let Some(rel_end) = text[i + 1..].find('`')
        {
            let end = i + 1 + rel_end;
            let slice = &text[i + 1..end];
            if !slice.is_empty() && !slice.contains('\n') && slice.len() <= 120 {
                spans.push(RichSpan {
                    range: i..end + 1,
                    kind: RichSpanKind::Code,
                });
                i = end + 1;
                continue;
            }
        }
        i += 1;
    }
}

fn scan_plain_urls(text: &str, spans: &mut Vec<RichSpan>, links: &mut Vec<EmailLink>) {
    let mut i = 0;
    let bytes = text.as_bytes();
    while i < bytes.len() {
        let rest = &text[i..];
        let matched = rest.starts_with("https://")
            || rest.starts_with("http://")
            || rest.starts_with("mailto:");
        if matched {
            // Find end of token at whitespace or enclosing delimiters.
            let mut end = i;
            for (rel, ch) in rest.char_indices() {
                if ch.is_whitespace() || matches!(ch, '<' | '>' | '"' | '\'' | '`') {
                    break;
                }
                end = i + rel + ch.len_utf8();
            }
            // Trim trailing sentence punctuation (`.,;:!?) ]`).
            while end > i {
                let Some(last) = text[i..end].chars().next_back() else {
                    break;
                };
                if matches!(last, '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']' | '}') {
                    // Keep balanced closing paren if URL itself contains '('.
                    if last == ')' && text[i..end].contains('(') {
                        break;
                    }
                    end -= last.len_utf8();
                } else {
                    break;
                }
            }
            let candidate = &text[i..end];
            if let Some(safe) = validate_safe_url(candidate) {
                let overlap = spans.iter().any(|s| {
                    matches!(s.kind, RichSpanKind::Link { .. })
                        && s.range.start < end
                        && i < s.range.end
                });
                if !overlap {
                    spans.push(RichSpan {
                        range: i..end,
                        kind: RichSpanKind::Link { url: safe.clone() },
                    });
                    push_unique_link(links, candidate.to_string(), safe);
                }
            }
            i = end.max(i + 1);
        } else if let Some(ch) = rest.chars().next() {
            i += ch.len_utf8();
        } else {
            break;
        }
    }
}

fn push_unique_link(links: &mut Vec<EmailLink>, label: String, url: String) {
    if links.iter().any(|l| l.url == url) {
        return;
    }
    let is_mailto = url.to_ascii_lowercase().starts_with("mailto:");
    let domain = extract_url_domain(&url);
    links.push(EmailLink {
        label,
        url,
        domain,
        is_mailto,
    });
}

fn parse_html_body(raw: &str) -> ParsedEmailBody {
    let mut out = String::with_capacity(raw.len());
    let mut spans = Vec::new();
    let mut links = Vec::new();
    let mut blocked_images = Vec::new();

    let mut bold_start: Option<usize> = None;
    let mut italic_start: Option<usize> = None;
    let mut code_start: Option<usize> = None;
    let mut heading_start: Option<usize> = None;
    let mut link_stack: Option<(usize, String)> = None;
    let mut skip_tag: Option<&'static str> = None;

    let bytes = raw.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'<'
            && let Some(rel_close) = raw[i + 1..].find('>')
        {
            let tag_inner = raw[i + 1..i + 1 + rel_close].trim();
            i += rel_close + 2;

            // HTML comment <!-- ... -->
            if tag_inner.starts_with("!--") {
                continue;
            }

            let is_closing = tag_inner.starts_with('/');
            let body = if is_closing {
                tag_inner[1..].trim()
            } else {
                tag_inner
            };
            let name = body
                .split(|c: char| c.is_whitespace() || c == '/')
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();

            if let Some(skip) = skip_tag {
                if is_closing && name == skip {
                    skip_tag = None;
                }
                continue;
            }

            if !is_closing && matches!(name.as_str(), "script" | "style" | "iframe" | "head" | "noscript") {
                skip_tag = Some(match name.as_str() {
                    "script" => "script",
                    "style" => "style",
                    "iframe" => "iframe",
                    "head" => "head",
                    _ => "noscript",
                });
                continue;
            }

            match (name.as_str(), is_closing) {
                ("br", _) => out.push('\n'),
                ("p" | "div" | "tr" | "blockquote", false) => {
                    ensure_paragraph_break(&mut out);
                }
                ("p" | "div" | "blockquote" | "ul" | "ol" | "table", true) => {
                    ensure_paragraph_break(&mut out);
                }
                ("li", false) => {
                    ensure_newline(&mut out);
                    out.push_str("• ");
                }
                ("li", true) => ensure_newline(&mut out),
                ("h1" | "h2" | "h3" | "h4", false) => {
                    ensure_paragraph_break(&mut out);
                    heading_start = Some(out.len());
                }
                ("h1" | "h2" | "h3" | "h4", true) => {
                    if let Some(start) = heading_start.take()
                        && start < out.len()
                    {
                        spans.push(RichSpan {
                            range: start..out.len(),
                            kind: RichSpanKind::Heading,
                        });
                    }
                    ensure_paragraph_break(&mut out);
                }
                ("strong" | "b", false) => {
                    if bold_start.is_none() {
                        bold_start = Some(out.len());
                    }
                }
                ("strong" | "b", true) => {
                    if let Some(start) = bold_start.take()
                        && start < out.len()
                    {
                        spans.push(RichSpan {
                            range: start..out.len(),
                            kind: RichSpanKind::Bold,
                        });
                    }
                }
                ("em" | "i", false) => {
                    if italic_start.is_none() {
                        italic_start = Some(out.len());
                    }
                }
                ("em" | "i", true) => {
                    if let Some(start) = italic_start.take()
                        && start < out.len()
                    {
                        spans.push(RichSpan {
                            range: start..out.len(),
                            kind: RichSpanKind::Italic,
                        });
                    }
                }
                ("code" | "pre", false) => {
                    if code_start.is_none() {
                        code_start = Some(out.len());
                    }
                }
                ("code" | "pre", true) => {
                    if let Some(start) = code_start.take()
                        && start < out.len()
                    {
                        spans.push(RichSpan {
                            range: start..out.len(),
                            kind: RichSpanKind::Code,
                        });
                    }
                }
                ("a", false) => {
                    if let Some(href) = extract_html_attr(body, "href")
                        && let Some(safe) = validate_safe_url(&decode_html_entities(&href))
                    {
                        link_stack = Some((out.len(), safe));
                    }
                }
                ("a", true) => {
                    if let Some((start, url)) = link_stack.take()
                        && start < out.len()
                    {
                        let label = out[start..].trim().to_string();
                        spans.push(RichSpan {
                            range: start..out.len(),
                            kind: RichSpanKind::Link { url: url.clone() },
                        });
                        push_unique_link(
                            &mut links,
                            if label.is_empty() { url.clone() } else { label },
                            url,
                        );
                    }
                }
                ("img", false) => {
                    if let Some(src) = extract_html_attr(body, "src")
                        && let Some(safe) = validate_safe_url(&decode_html_entities(&src))
                    {
                        let alt = extract_html_attr(body, "alt")
                            .map(|a| sanitize_display_text(&decode_html_entities(&a)))
                            .unwrap_or_default();
                        let domain = extract_url_domain(&safe);
                        if !blocked_images.iter().any(|img: &BlockedImage| img.url == safe) {
                            blocked_images.push(BlockedImage {
                                alt: alt.clone(),
                                url: safe,
                                domain,
                            });
                        }
                        if !alt.is_empty() {
                            out.push_str(&format!("[Image: {alt}]"));
                        }
                    }
                }
                ("hr", false) => {
                    ensure_newline(&mut out);
                    out.push_str("────────");
                    ensure_newline(&mut out);
                }
                _ => {}
            }
            continue;
        }

        // Plain text chunk up to next '<'.
        let next_lt = raw[i..].find('<').map(|rel| i + rel).unwrap_or(raw.len());
        let chunk = &raw[i..next_lt];
        i = next_lt;
        if skip_tag.is_some() {
            continue;
        }
        let decoded = sanitize_display_text(&decode_html_entities(chunk));
        append_collapsed_whitespace(&mut out, &decoded);
    }

    // Trim trailing whitespace while clamping spans safely.
    let trimmed_len = out.trim_end().len();
    out.truncate(trimmed_len);
    spans.retain_mut(|s| {
        s.range.start = s.range.start.min(out.len());
        s.range.end = s.range.end.min(out.len());
        s.range.start < s.range.end
    });

    // Also linkify any bare URLs inside HTML text not already wrapped in <a>.
    scan_plain_urls(&out, &mut spans, &mut links);

    ParsedEmailBody {
        text: out,
        spans,
        links,
        blocked_images,
    }
}

fn ensure_newline(out: &mut String) {
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
}

fn ensure_paragraph_break(out: &mut String) {
    if out.is_empty() {
        return;
    }
    if out.ends_with("\n\n") {
        return;
    }
    if out.ends_with('\n') {
        out.push('\n');
    } else {
        out.push_str("\n\n");
    }
}

fn append_collapsed_whitespace(out: &mut String, chunk: &str) {
    let mut prev_space = out.is_empty() || out.ends_with([' ', '\n', '\t']);
    for ch in chunk.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
}

fn extract_html_attr(tag_body: &str, attr_name: &str) -> Option<String> {
    let lower = tag_body.to_ascii_lowercase();
    let needle = format!("{attr_name}=");
    let mut search_from = 0;
    while let Some(rel) = lower[search_from..].find(&needle) {
        let idx = search_from + rel;
        let boundary_ok = idx == 0
            || tag_body.as_bytes()[idx - 1].is_ascii_whitespace()
            || tag_body.as_bytes()[idx - 1] == b'/';
        if !boundary_ok {
            search_from = idx + needle.len();
            continue;
        }
        let val_start = idx + needle.len();
        let rest = tag_body[val_start..].trim_start();
        if let Some(quoted) = rest.strip_prefix('"') {
            return quoted.split('"').next().map(ToString::to_string);
        }
        if let Some(quoted) = rest.strip_prefix('\'') {
            return quoted.split('\'').next().map(ToString::to_string);
        }
        return rest
            .split(|c: char| c.is_whitespace() || c == '>')
            .next()
            .map(ToString::to_string);
    }
    None
}

fn decode_html_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp + 1..];
        if let Some(semi) = rest.find(';').filter(|&s| s <= 12) {
            let entity = &rest[..semi];
            let decoded = match entity {
                "amp" => Some("&".to_string()),
                "lt" => Some("<".to_string()),
                "gt" => Some(">".to_string()),
                "quot" => Some("\"".to_string()),
                "apos" | "#39" => Some("'".to_string()),
                "nbsp" => Some(" ".to_string()),
                "mdash" => Some("—".to_string()),
                "ndash" => Some("–".to_string()),
                "hellip" => Some("…".to_string()),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string())
                }
                _ if entity.starts_with('#') => entity[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                _ => None,
            };
            if let Some(rep) = decoded {
                out.push_str(&rep);
                rest = &rest[semi + 1..];
            } else {
                out.push('&');
            }
        } else {
            out.push('&');
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_parser_renders_rich_formatting_strips_scripts_and_blocks_tracking_images() {
        let html = r#"
            <h2>Release Notes</h2>
            <script>alert('xss')</script>
            <p>Check out <strong>Powerbox</strong> at <a href="https://powerbox.email/docs">the docs</a>
            or email <a href="mailto:hi@powerbox.email">us</a>.
            <a href="javascript:alert(1)">Bad link</a></p>
            <ul><li>Zero Electron</li><li><code>powerbox-core</code> FTS5</li></ul>
            <img src="https://track.example.com/pixel.gif" alt="Hero banner" />
        "#;
        let parsed = parse_email_body(html);
        assert!(!parsed.text.contains("alert"));
        assert!(parsed.text.contains("Release Notes"));
        assert!(parsed.text.contains("• Zero Electron"));
        assert!(parsed.text.contains("powerbox-core"));
        assert_eq!(parsed.links.len(), 2);
        assert_eq!(parsed.links[0].url, "https://powerbox.email/docs");
        assert!(parsed.links[1].is_mailto);
        assert_eq!(parsed.blocked_images.len(), 1);
        assert_eq!(parsed.blocked_images[0].domain, "track.example.com");
        // Verify span lookup works at the link text offset.
        let docs_pos = parsed.text.find("the docs").unwrap();
        assert_eq!(
            parsed.link_at_index(docs_pos + 2),
            Some("https://powerbox.email/docs")
        );
    }

    #[test]
    fn plain_text_parser_detects_urls_trims_punctuation_and_inline_code() {
        let body = "Run `powerbox init` and open https://powerbox.email/setup. Or mailto:support@acme.dev!";
        let parsed = parse_email_body(body);
        assert_eq!(parsed.links.len(), 2);
        assert_eq!(parsed.links[0].url, "https://powerbox.email/setup");
        assert_eq!(parsed.links[1].url, "mailto:support@acme.dev");
        assert!(parsed.spans.iter().any(|s| s.kind == RichSpanKind::Code));
    }

    #[test]
    fn validate_safe_url_rejects_dangerous_schemes() {
        assert!(validate_safe_url("https://powerbox.email").is_some());
        assert!(validate_safe_url("mailto:a@b.com").is_some());
        assert!(validate_safe_url("javascript:alert(1)").is_none());
        assert!(validate_safe_url("file:///etc/passwd").is_none());
        assert!(validate_safe_url("data:text/html,<h1>x</h1>").is_none());
    }
}
