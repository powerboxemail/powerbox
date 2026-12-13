use std::borrow::Cow;

use gpui::{div, prelude::*, px, rgb, svg, AssetSource, IntoElement, Result, Rgba, SharedString};

pub struct PowerboxAssets;

macro_rules! icon_svg {
    ($body:literal) => {
        concat!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">"#,
            $body,
            r#"</svg>"#
        )
    };
}

const ICONS: &[(&str, &str)] = &[
    (
        "icons/inbox.svg",
        icon_svg!(
            r#"<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>"#
        ),
    ),
    (
        "icons/star.svg",
        icon_svg!(
            r#"<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>"#
        ),
    ),
    (
        "icons/star-filled.svg",
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>"#,
    ),
    (
        "icons/clock.svg",
        icon_svg!(r#"<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>"#),
    ),
    (
        "icons/send.svg",
        icon_svg!(
            r#"<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>"#
        ),
    ),
    (
        "icons/file-pen.svg",
        icon_svg!(
            r#"<path d="M12 22h6a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v10"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10.4 12.6a2 2 0 1 1 3 3L8 21l-4 1 1-4Z"/>"#
        ),
    ),
    (
        "icons/archive.svg",
        icon_svg!(
            r#"<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>"#
        ),
    ),
    (
        "icons/trash.svg",
        icon_svg!(
            r#"<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>"#
        ),
    ),
    (
        "icons/pencil.svg",
        icon_svg!(
            r#"<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>"#
        ),
    ),
    (
        "icons/search.svg",
        icon_svg!(r#"<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>"#),
    ),
    (
        "icons/refresh.svg",
        icon_svg!(
            r#"<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>"#
        ),
    ),
    (
        "icons/reply.svg",
        icon_svg!(
            r#"<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>"#
        ),
    ),
    (
        "icons/reply-all.svg",
        icon_svg!(
            r#"<polyline points="7 17 2 12 7 7"/><polyline points="12 17 7 12 12 7"/><path d="M22 18v-2a4 4 0 0 0-4-4H7"/>"#
        ),
    ),
    (
        "icons/forward.svg",
        icon_svg!(
            r#"<polyline points="15 17 20 12 15 7"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>"#
        ),
    ),
    (
        "icons/mail.svg",
        icon_svg!(
            r#"<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>"#
        ),
    ),
    (
        "icons/bell-off.svg",
        icon_svg!(
            r#"<path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5"/><path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/><path d="m2 2 20 20"/>"#
        ),
    ),
    (
        "icons/user-plus.svg",
        icon_svg!(
            r#"<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="22" x2="16" y1="11" y2="11"/>"#
        ),
    ),
    (
        "icons/user-check.svg",
        icon_svg!(
            r#"<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><polyline points="16 11 18 13 22 9"/>"#
        ),
    ),
    (
        "icons/paperclip.svg",
        icon_svg!(
            r#"<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>"#
        ),
    ),
    (
        "icons/panel-left.svg",
        icon_svg!(r#"<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>"#),
    ),
    (
        "icons/sun.svg",
        icon_svg!(
            r#"<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>"#
        ),
    ),
    (
        "icons/moon.svg",
        icon_svg!(r#"<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>"#),
    ),
    (
        "icons/keyboard.svg",
        icon_svg!(
            r#"<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01"/><path d="M10 8h.01"/><path d="M14 8h.01"/><path d="M18 8h.01"/><path d="M8 12h.01"/><path d="M12 12h.01"/><path d="M16 12h.01"/><path d="M7 16h10"/>"#
        ),
    ),
    (
        "icons/shield.svg",
        icon_svg!(
            r#"<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>"#
        ),
    ),
    (
        "icons/x.svg",
        icon_svg!(r#"<path d="M18 6 6 18"/><path d="m6 6 12 12"/>"#),
    ),
    (
        "icons/chevron-left.svg",
        icon_svg!(r#"<path d="m15 18-6-6 6-6"/>"#),
    ),
    (
        "icons/chevron-right.svg",
        icon_svg!(r#"<path d="m9 18 6-6-6-6"/>"#),
    ),
    (
        "icons/chevrons-up-down.svg",
        icon_svg!(r#"<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>"#),
    ),
    (
        "icons/globe.svg",
        icon_svg!(
            r#"<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>"#
        ),
    ),
    (
        "icons/log-out.svg",
        icon_svg!(
            r#"<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>"#
        ),
    ),
    (
        "icons/eye.svg",
        icon_svg!(
            r#"<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>"#
        ),
    ),
    (
        "icons/undo.svg",
        icon_svg!(
            r#"<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>"#
        ),
    ),
    (
        "icons/tag.svg",
        icon_svg!(
            r#"<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>"#
        ),
    ),
    (
        "icons/shield-alert.svg",
        icon_svg!(
            r#"<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M12 8v4"/><path d="M12 16h.01"/>"#
        ),
    ),
    (
        "icons/settings.svg",
        icon_svg!(
            r#"<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>"#
        ),
    ),
    (
        "icons/check.svg",
        icon_svg!(r#"<path d="M20 6 9 17l-5-5"/>"#),
    ),
    (
        "icons/ban.svg",
        icon_svg!(r#"<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>"#),
    ),
    (
        "icons/rotate-ccw.svg",
        icon_svg!(r#"<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>"#),
    ),
    (
        "icons/ellipsis.svg",
        icon_svg!(r#"<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>"#),
    ),
    (
        "icons/code.svg",
        icon_svg!(r#"<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>"#),
    ),
    (
        "icons/mail-open.svg",
        icon_svg!(
            r#"<path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z"/><path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10"/>"#
        ),
    ),
    (
        "icons/chevron-down.svg",
        icon_svg!(r#"<path d="m6 9 6 6 6-6"/>"#),
    ),
    (
        "icons/copy.svg",
        icon_svg!(
            r#"<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>"#
        ),
    ),
    (
        "icons/external-link.svg",
        icon_svg!(
            r#"<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>"#
        ),
    ),
    (
        "icons/image.svg",
        icon_svg!(
            r#"<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>"#
        ),
    ),
];

impl AssetSource for PowerboxAssets {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        Ok(ICONS
            .iter()
            .find(|(k, _)| *k == path)
            .map(|(_, data)| Cow::Borrowed(data.as_bytes())))
    }

    fn list(&self, path: &str) -> Result<Vec<SharedString>> {
        Ok(ICONS
            .iter()
            .filter(|(k, _)| k.starts_with(path))
            .map(|(k, _)| SharedString::from(*k))
            .collect())
    }
}

pub fn icon(name: &'static str, size_px: f32, color: Rgba) -> impl IntoElement {
    svg()
        .path(SharedString::from(name))
        .size(px(size_px))
        .text_color(color)
        .flex_shrink_0()
}

/// Renders Powerbox's iconic robot-P logo mark from `apps/web/src/ui/brand.tsx`,
/// dynamically tinted with the active theme's `logo` color.
pub fn logo_mark(height: f32, logo_color: Rgba) -> impl IntoElement {
    let s = height / 370.0;
    let width = 322.0 * s;
    div()
        .relative()
        .w(px(width))
        .h(px(height))
        .flex_shrink_0()
        // Vertical stem: rect(0, 4, 87, 366, rx=43.5)
        .child(
            div()
                .absolute()
                .left(px(0.0))
                .top(px(4.0 * s))
                .w(px(87.0 * s))
                .h(px(366.0 * s))
                .rounded(px(43.5 * s))
                .bg(logo_color),
        )
        // Head circle: circle(cx=175, cy=147, r=147) -> left=28, top=0, size=294
        .child(
            div()
                .absolute()
                .left(px(28.0 * s))
                .top(px(0.0))
                .w(px(294.0 * s))
                .h(px(294.0 * s))
                .rounded_full()
                .bg(logo_color),
        )
        // Dark visor: rect(63, 84, 220, 135, rx=67.5)
        .child(
            div()
                .absolute()
                .left(px(63.0 * s))
                .top(px(84.0 * s))
                .w(px(220.0 * s))
                .h(px(135.0 * s))
                .rounded(px(67.5 * s))
                .bg(rgb(0x0b0b12)),
        )
        // Left eye: circle(cx=130, cy=151, r=18)
        .child(
            div()
                .absolute()
                .left(px(112.0 * s))
                .top(px(133.0 * s))
                .w(px(36.0 * s))
                .h(px(36.0 * s))
                .rounded_full()
                .bg(rgb(0xeeeaf8)),
        )
        // Right eye: circle(cx=218, cy=151, r=18)
        .child(
            div()
                .absolute()
                .left(px(200.0 * s))
                .top(px(133.0 * s))
                .w(px(36.0 * s))
                .h(px(36.0 * s))
                .rounded_full()
                .bg(rgb(0xeeeaf8)),
        )
}
