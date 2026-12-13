use gpui::{hsla, rgb, Hsla, Rgba};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeId {
    Cobalt,
    Amethyst,
    Ocean,
    Forest,
    Ember,
    Rose,
    Graphite,
}

impl ThemeId {
    pub const ALL: [ThemeId; 7] = [
        ThemeId::Cobalt,
        ThemeId::Amethyst,
        ThemeId::Ocean,
        ThemeId::Forest,
        ThemeId::Ember,
        ThemeId::Rose,
        ThemeId::Graphite,
    ];

    pub fn label(self) -> &'static str {
        match self {
            ThemeId::Cobalt => "Cobalt",
            ThemeId::Amethyst => "Amethyst",
            ThemeId::Ocean => "Ocean",
            ThemeId::Forest => "Forest",
            ThemeId::Ember => "Ember",
            ThemeId::Rose => "Rose",
            ThemeId::Graphite => "Graphite",
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            ThemeId::Cobalt => "cobalt",
            ThemeId::Amethyst => "amethyst",
            ThemeId::Ocean => "ocean",
            ThemeId::Forest => "forest",
            ThemeId::Ember => "ember",
            ThemeId::Rose => "rose",
            ThemeId::Graphite => "graphite",
        }
    }

    pub fn from_key(key: &str) -> Self {
        match key.trim().to_ascii_lowercase().as_str() {
            "amethyst" => ThemeId::Amethyst,
            "ocean" => ThemeId::Ocean,
            "forest" => ThemeId::Forest,
            "ember" => ThemeId::Ember,
            "rose" => ThemeId::Rose,
            "graphite" => ThemeId::Graphite,
            _ => ThemeId::Cobalt,
        }
    }

    pub fn swatch(self) -> Rgba {
        match self {
            ThemeId::Cobalt => rgb(0x3a2df0),
            ThemeId::Amethyst => rgb(0x6b35a8),
            ThemeId::Ocean => rgb(0x0b7c99),
            ThemeId::Forest => rgb(0x1f7a4a),
            ThemeId::Ember => rgb(0xc2410c),
            ThemeId::Rose => rgb(0xc0265e),
            ThemeId::Graphite => rgb(0x27272a),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Palette {
    pub dark: bool,
    pub bg: Rgba,
    pub side: Rgba,
    pub surface: Rgba,
    pub surface_2: Rgba,
    pub border: Rgba,
    pub border_strong: Rgba,
    pub text: Rgba,
    pub text_2: Rgba,
    pub text_3: Rgba,
    pub accent: Rgba,
    pub accent_hover: Rgba,
    pub accent_text: Rgba,
    pub on_accent: Rgba,
    pub logo: Rgba,
    pub soft: Rgba,
    pub soft_strong: Rgba,
    pub hover: Rgba,
    pub danger: Rgba,
    pub success: Rgba,
    pub warn_bg: Rgba,
    pub warn_text: Rgba,
    pub star: Rgba,
}

impl Palette {
    /// Mirrors Powerbox Web's OKLCH theme tokens from `apps/web/src/style.css`.
    pub fn resolve(theme: ThemeId, dark: bool) -> Self {
        let (accent, accent_hover, accent_text, on_accent, logo, soft_light, soft_dark) =
            match theme {
                ThemeId::Cobalt => (
                    if dark { rgb(0x7d76ff) } else { rgb(0x3a2df0) },
                    if dark { rgb(0x908aff) } else { rgb(0x2f23d4) },
                    if dark { rgb(0xa39eff) } else { rgb(0x3428d9) },
                    if dark { rgb(0x0c0a2e) } else { rgb(0xffffff) },
                    rgb(0x3a2df0),
                    rgb(0xebeafd),
                    rgb(0x272544),
                ),
                ThemeId::Amethyst => (
                    if dark { rgb(0xb68ef0) } else { rgb(0x6b35a8) },
                    if dark { rgb(0xc5a3f5) } else { rgb(0x5c2c91) },
                    if dark { rgb(0xc9a9f7) } else { rgb(0x612f99) },
                    if dark { rgb(0x1d0b33) } else { rgb(0xffffff) },
                    if dark { rgb(0x9d6ae6) } else { rgb(0x6b35a8) },
                    rgb(0xf2ebf9),
                    rgb(0x2d223d),
                ),
                ThemeId::Ocean => (
                    if dark { rgb(0x4cc6e0) } else { rgb(0x0b6e8a) },
                    if dark { rgb(0x6ad1e6) } else { rgb(0x095c73) },
                    if dark { rgb(0x6cd3e8) } else { rgb(0x09627a) },
                    if dark { rgb(0x04222b) } else { rgb(0xffffff) },
                    if dark { rgb(0x2fb3d0) } else { rgb(0x0b7c99) },
                    rgb(0xe7f4f8),
                    rgb(0x192e36),
                ),
                ThemeId::Forest => (
                    if dark { rgb(0x5fd18f) } else { rgb(0x1d7044) },
                    if dark { rgb(0x78dba1) } else { rgb(0x175c37) },
                    if dark { rgb(0x7cdca3) } else { rgb(0x19633c) },
                    if dark { rgb(0x062214) } else { rgb(0xffffff) },
                    if dark { rgb(0x3fbf78) } else { rgb(0x1f7a4a) },
                    rgb(0xe8f5ee),
                    rgb(0x192e23),
                ),
                ThemeId::Ember => (
                    if dark { rgb(0xff9a5c) } else { rgb(0xb93c0a) },
                    if dark { rgb(0xffad7a) } else { rgb(0x9e3208) },
                    if dark { rgb(0xffac78) } else { rgb(0xa83609) },
                    if dark { rgb(0x2b0e02) } else { rgb(0xffffff) },
                    if dark { rgb(0xf97f3a) } else { rgb(0xc2410c) },
                    rgb(0xfbeee8),
                    rgb(0x33221b),
                ),
                ThemeId::Rose => (
                    if dark { rgb(0xff7aa8) } else { rgb(0xb8245a) },
                    if dark { rgb(0xff94b8) } else { rgb(0x9c1e4c) },
                    if dark { rgb(0xff94b8) } else { rgb(0xa62051) },
                    if dark { rgb(0x2e0615) } else { rgb(0xffffff) },
                    if dark { rgb(0xf2558e) } else { rgb(0xc0265e) },
                    rgb(0xfbeaf0),
                    rgb(0x341d28),
                ),
                ThemeId::Graphite => (
                    if dark { rgb(0xececf0) } else { rgb(0x1f1f23) },
                    if dark { rgb(0xffffff) } else { rgb(0x313138) },
                    if dark { rgb(0xf2f2f5) } else { rgb(0x1f1f23) },
                    if dark { rgb(0x111114) } else { rgb(0xffffff) },
                    if dark { rgb(0xececf0) } else { rgb(0x1f1f23) },
                    rgb(0xededf1),
                    rgb(0x2a2a30),
                ),
            };

        if dark {
            Self {
                dark: true,
                bg: rgb(0x13121a),
                side: rgb(0x191822),
                surface: rgb(0x1e1d28),
                surface_2: rgb(0x272634),
                border: rgb(0x2f2e3e),
                border_strong: rgb(0x46455a),
                text: rgb(0xf5f5f9),
                text_2: rgb(0xc4c3d1),
                text_3: rgb(0x9493a6),
                accent,
                accent_hover,
                accent_text,
                on_accent,
                logo,
                soft: soft_dark,
                soft_strong: rgb(0x333058),
                hover: rgb(0x252433),
                danger: rgb(0xff8089),
                success: rgb(0x5fd18f),
                warn_bg: rgb(0x3b2c12),
                warn_text: rgb(0xf5c35b),
                star: rgb(0xf0b429),
            }
        } else {
            Self {
                dark: false,
                bg: rgb(0xf9f9fc),
                side: rgb(0xf3f3f9),
                surface: rgb(0xffffff),
                surface_2: rgb(0xf1f1f7),
                border: rgb(0xe6e5ef),
                border_strong: rgb(0xcac9d8),
                text: rgb(0x1c1b29),
                text_2: rgb(0x525166),
                text_3: rgb(0x747387),
                accent,
                accent_hover,
                accent_text,
                on_accent,
                logo,
                soft: soft_light,
                soft_strong: rgb(0xdad8fc),
                hover: rgb(0xeeeef5),
                danger: rgb(0xc4202f),
                success: rgb(0x167a45),
                warn_bg: rgb(0xfef3c7),
                warn_text: rgb(0x8a5a00),
                star: rgb(0xe8a100),
            }
        }
    }
}

/// Deterministic avatar hue matching `apps/web/src/ui/data.ts`.
pub fn hue_of(seed: &str) -> f32 {
    let mut h: u32 = 0;
    for ch in seed.chars() {
        h = (h.wrapping_mul(31).wrapping_add(ch as u32)) % 360;
    }
    (h as f32) / 360.0
}

pub fn avatar_colors(seed: &str, dark: bool) -> (Hsla, Hsla) {
    let h = hue_of(seed);
    if dark {
        (hsla(h, 0.42, 0.28, 1.0), hsla(h, 0.72, 0.84, 1.0))
    } else {
        (hsla(h, 0.58, 0.90, 1.0), hsla(h, 0.56, 0.32, 1.0))
    }
}

/// 1–2 uppercase initials matching `apps/web/src/ui/data.ts`.
pub fn initials(name: &str) -> String {
    let base = name.split('@').next().unwrap_or(name);
    let words: Vec<&str> = base
        .split(|c: char| c.is_whitespace() || c == '.' || c == '_' || c == '-')
        .filter(|s| !s.is_empty())
        .collect();
    let mut out = String::new();
    if let Some(ch) = words.first().and_then(|w| w.chars().next()) {
        out.extend(ch.to_uppercase());
    }
    if let Some(ch) = words.get(1).and_then(|w| w.chars().next()) {
        out.extend(ch.to_uppercase());
    }
    if out.is_empty() {
        "?".into()
    } else {
        out
    }
}

/// Strips dangerous bidi override / invisible control characters from untrusted
/// email headers or bodies to prevent display spoofing.
pub fn sanitize_display_text(input: &str) -> String {
    input
        .chars()
        .filter(|&c| {
            !matches!(
                c,
                '\u{0000}'..='\u{0008}'
                    | '\u{000B}'..='\u{000C}'
                    | '\u{000E}'..='\u{001F}'
                    | '\u{007F}'
                    | '\u{202A}'..='\u{202E}'
                    | '\u{2066}'..='\u{2069}'
            )
        })
        .collect()
}

pub fn format_short_time(ms: i64, now_ms: i64) -> String {
    let diff_s = (now_ms - ms).max(0) / 1000;
    if diff_s < 60 {
        return "now".into();
    }
    if diff_s < 3600 {
        return format!("{}m", diff_s / 60);
    }
    if diff_s < 86_400 {
        return format!("{}h", diff_s / 3600);
    }
    let days = diff_s / 86_400;
    if days < 7 {
        return format!("{days}d");
    }
    format!("{}w", days / 7)
}

pub fn format_relative(ms: i64, now_ms: i64) -> String {
    let diff_s = (now_ms - ms).max(0) / 1000;
    if diff_s < 45 {
        return "just now".into();
    }
    if diff_s < 3600 {
        let m = diff_s / 60;
        return if m == 1 {
            "1 minute ago".into()
        } else {
            format!("{m} minutes ago")
        };
    }
    if diff_s < 86_400 {
        let h = diff_s / 3600;
        return if h == 1 {
            "1 hour ago".into()
        } else {
            format!("{h} hours ago")
        };
    }
    let d = diff_s / 86_400;
    if d == 1 {
        "yesterday".into()
    } else {
        format!("{d} days ago")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_bidi_override_and_control_characters() {
        let spoofed = "invoice\u{202E}fdp.exe\u{202C}\u{0000}\nLine 2";
        assert_eq!(sanitize_display_text(spoofed), "invoicefdp.exe\nLine 2");
    }

    #[test]
    fn initials_and_palette_resolve_cleanly() {
        assert_eq!(initials("Maya Lin"), "ML");
        assert_eq!(initials("alex@acme.dev"), "A");
        for theme in ThemeId::ALL {
            let light = Palette::resolve(theme, false);
            let dark = Palette::resolve(theme, true);
            assert!(!light.dark);
            assert!(dark.dark);
        }
    }
}
