# Powerbox Product Demo — Production Script & Direction

- **Target runtime:** ~90 seconds (`1:30`)
- **Spoken word count:** 226 words (~150 words/minute with breathing room for UI beats)
- **Audience:** Both developers and non-developers (plain English first, real technical proof visible on screen)
- **Platform shown:** Web app in the browser (no desktop/mobile native app claims)
- **Core message:** Open-source email inbox on your own domain — self-host privately on your own Cloudflare account or use Powerbox Cloud, with hands-on setup and migration help available for either.

---

## 1. Visual & Motion System

Grounded directly in Powerbox's real brand tokens (`apps/marketing/src/waitlist.css`) so the film looks unmistakably like Powerbox rather than a generic dark-mode SaaS reel.

### Palette & Typography

| Role | Value | Usage |
| :--- | :--- | :--- |
| **Canvas** | `#fbfcff` | Paper-white backdrop behind the browser window and transition cards |
| **Primary ink** | `#101d3a` | Headlines, captions, terminal/card text |
| **Muted ink** | `#455874` | Sub-labels, secondary metadata |
| **Accent (Cobalt)** | `#3a2df0` | Click ripples, permission highlights, active indicators |
| **Soft border** | `#dce3ec` | Window chrome hairline, card edges |
| **Sky accent** | `#b9dfff` | Subtle background wash on transition/title beats |
| **UI / Body font** | `Inter Variable` | Tracking `-0.03em` on headings; clean, legible lower-third captions |
| **Editorial accent** | `Instrument Serif` (Italic) | Single emphasized word on title/section beats (e.g., *Powerbox Cloud*) |

### Camera, Framing & Motion Grammar

- **Capture:** `2880 × 1800` (1440×900 @ 2× Retina), **60 fps**, clean browser profile (no bookmarks bar, no extensions, no OS menu clutter).
- **Window presentation:** Frameless or minimal macOS browser frame floating on `#fbfcff` with a wide, soft shadow (`0 32px 80px rgba(16, 29, 58, 0.10)`).
- **Easing curve:** Snappy exponential settle — `cubic-bezier(0.16, 1, 0.3, 1)` (fast start, long calm settle; zero cartoon bounce).
- **One focal point per shot:** Zoom into active controls (`125%–165%`) and subtly dim non-focal areas (`6–8%` vignette or gentle contrast drop) so the eye locks on immediately without red arrows or loud callout boxes.
- **Cursor choreography:** Smooth Bézier travel, subtle `#3a2df0` click ripple, cursor exits frame cleanly during static reads.

---

## 2. Sonic Identity & Audio Mix

Built around Powerbox's actual synthesized new-mail chime (`apps/web/src/ui/chime.ts`): three rising fifths — **D5 (587.33 Hz) → A5 (880 Hz) → E6 (1318.51 Hz)** — over a soft lid-close thump (`190 Hz → 82 Hz`).

- **Music bed:** Warm, minimal modern electronic/acoustic groove in **D major / A mixolydian** (~108 BPM) — felt piano or muted marimba pulse + clean soft sub. Key-matching to `D–A–E` makes the real Powerbox chime resolve naturally into the track.
- **Voiceover delivery:** Calm, unhurried, conversational (thoughtful founder tone, never hype/infomercial). Leave **0.4–0.6s** of air between beats so transitions and micro-SFX land cleanly.
- **Mix targets:**
  - Master loudness: **-14 LUFS** integrated, `-1.0 dBTP` true peak.
  - Music bed ducked **-14 to -18 dB** under speech, gently blooming during beat transitions.
- **SFX palette:** Dry, physical, matte micro-sounds (soft toggle clicks, crisp short keycaps, light paper slide, low-pass air sweeps). Avoid loud sci-fi zaps, risers, or cliché bass drops.

---

## 3. Scene-by-Scene Breakdown (`0:00–1:30`)

### Beat 1 · `0:00–0:13` — The Hook & Reveal (32 words)

**Voiceover:**
> Most email providers charge every month for every mailbox on your domain. Powerbox is an open-source inbox you can run privately on your own Cloudflare account, or use hosted on Powerbox Cloud.

- **Focal hook:** Clean monthly per-mailbox invoice lines stacking up (`$7/mo × 6 mailboxes`), wiped cleanly off screen in one swipe by the Powerbox browser inbox landing on two domains in a single view.
- **Visual & motion:**
  - `0:00–0:04`: Minimal `#fbfcff` canvas. Subtle invoice rows tick upward (`hello@`, `support@`, `billing@`, `founder@`).
  - `0:04.5`: Clean left-to-right wipe; Powerbox browser window glides in from a subtle `6°` perspective tilt and settles flat at `100%`.
  - `0:08–0:13`: Slow `108%` drift across the unified inbox. Two quiet bottom pills fade in briefly (`Self-hosted on Cloudflare` · `Powerbox Cloud`) and dissolve.
- **Sound design:**
  - `0:00–0:03.5`: **No music yet** — only 3 dry, quiet register ticks as the monthly charges appear (pattern interrupt).
  - `0:04.5`: Soft low-pass air sweep + **real Powerbox chime (`D5–A5–E6`)** as the inbox lands, launching the D-major music bed right on the downbeat.

---

### Beat 2 · `0:13–0:24` — Multi-Domain & Per-Address Identity (29 words)

**Voiceover:**
> Connect one domain or ten, and read it all in one place. Create addresses like support@ or billing@ without paying per mailbox, each with its own name and signature.

- **Focal hook:** Domain checkboxes lighting up in the sidebar, followed by the Compose **From** dropdown swapping sender name and signature in a single click.
- **Visual & motion:**
  - `0:13`: Smooth `145%` camera push onto the left sidebar; toggle two domains (`acme.dev`, `studio.co`) — unified message list updates cleanly.
  - `0:18`: Diagonal glide to bottom-right Compose window (`155%` zoom). Cursor clicks `From:` and switches `founder@acme.dev` → `support@acme.dev`. Sender display name and bottom signature swap cleanly in `180ms`.
- **Sound design:**
  - Two soft toggle ticks on the domain checkboxes.
  - Matte click on the `From:` selector + light paper-slide micro-SFX when the signature swaps.

---

### Beat 3 · `0:24–0:37` — Fast Browser Workflow (33 words)

**Voiceover:**
> Everything runs right in your browser. Schedule an email for tomorrow morning, or snooze a conversation until next week. Search across every domain as you type, with labels and keyboard shortcuts built in.

- **Focal hook:** Rhythmic beat-synced match-cuts centered in the middle third of the frame so the viewer never has to chase the cursor.
- **Visual & motion:**
  - `0:24`: Brief pull-back showing clean browser chrome (confirming pure web app).
  - `0:26` *(cut on beat)*: `165%` focus on **Send ▾ → Tomorrow morning, 8:00 AM** popover → click → `"Scheduled"` toast confirms.
  - `0:29` *(cut on beat)*: Hover thread → subtle keycap overlay `B` appears → **Snooze → Next week** → thread glides out of the list.
  - `0:32.5` *(cut on beat)*: Subtle keycap `/` → live typing `from:stripe invoice` with matching text highlighting on each keystroke → `Finance` label chip snaps onto the thread.
- **Sound design:**
  - Light percussive pulse enters the music bed to lift energy.
  - Soft, dry keycap clicks for `B`, `/`, and typing `from:stripe`.
  - Subtle upward confirm tick on `"Scheduled"`; gentle filtered whoosh-out on Snooze.

---

### Beat 4 · `0:37–0:49` — Teams on Powerbox Cloud (26 words)

**Voiceover:**
> For teams, Powerbox Cloud adds shared inboxes. Assign conversations to teammates and see when someone is already replying, so two people never answer the same customer.

- **Focal hook:** The live **"Maya is replying…"** presence pill gently pulsing above the reply box — instantly clear to both devs and non-devs.
- **Visual & motion:**
  - `0:37`: Clean `0.6s` light transition card: `Shared inboxes ·` *`Powerbox Cloud`* (Instrument Serif Italic).
  - `0:38.5`: Open customer conversation in `support@acme.dev`. Zoom `145%` to Assignee picker → assign to **Maya**.
  - `0:43`: Smooth pan down to inline reply composer; live presence badge (`Maya is replying…` with soft Cobalt breathing dot) glides in. Cursor pauses above Reply and backs off slightly.
- **Sound design:**
  - Warm harmonic swell over the short transition card.
  - Soft pop when assigning to Maya.
  - Quiet muted double-pulse tone as the live presence indicator appears.

---

### Beat 5 · `0:49–1:03` — Built-in MCP Server, Guardrails & Audit Log (39 words)

**Voiceover:**
> Powerbox also includes a built-in MCP server to connect an AI assistant like Claude. Let it search threads or draft replies, while you choose which addresses it can see and whether it can send. Every action is logged.

- **Focal hook:** Clean 50/50 split screen — Claude on the left calling `create_draft`, the finished draft appearing live in Powerbox on the right under a **`Draft-only`** guardrail, then zooming into the Audit Log entry.
- **Visual & motion:**
  - `0:49`: Zoom `150%` into **Settings → API & MCP**. Cursor scopes key to `support@acme.dev` and locks **`Draft-only`** mode (Cobalt pill highlight).
  - `0:54`: 50/50 split composition slides in: Claude prompt (`"Draft a reply to Alex's refund question"`) on left → tool call completes → draft row slides smoothly into Powerbox Drafts on the right with a subtle Cobalt accent bar.
  - `1:00`: Crisp pan to **Settings → Audit log** — row `mcp:create_draft · support@acme.dev · allowed` highlights cleanly.
- **Sound design:**
  - Music tightens into a clean, focused groove (precision without sci-fi clichés).
  - Crisp lock-in click when toggling **`Draft-only`**.
  - Soft crystalline ping as the draft lands in Powerbox, followed by a subtle stamped click on the Audit log row.

---

### Beat 6 · `1:03–1:16` — Privacy, Open Source & Zero Lock-In (32 words)

**Voiceover:**
> Tracking pixels are stripped automatically, and emails open in a sandbox so hidden scripts can't run. It's open source under Apache 2.0, with full import and export so your mail stays yours.

- **Focal hook:** Real message notice bar showing **`2 tracking pixels blocked`**, transitioning cleanly into **`.mbox` / `.eml` Import & Export** and the **Apache 2.0** GitHub badge.
- **Visual & motion:**
  - `1:03`: Zoom `160%` onto an open newsletter's privacy header (`2 tracking pixels blocked` + remote images held); a single subtle light sheen sweeps across the bar.
  - `1:09`: Smooth horizontal slide to **Settings → Import / Export** (`.mbox` and `.eml` clearly legible on screen) paired with a minimal badge: `github.com/powerboxemail/powerbox · Apache 2.0`.
- **Sound design:**
  - Percussion drops out; warm felt piano / clean harmonic pad sustains for calm authority.
  - Soft damped "seal" sound on the tracker-blocked banner; clean single click on `.mbox` export.

---

### Beat 7 · `1:16–1:30` — Setup, Migration Help & Close (35 words)

**Voiceover:**
> Starting fresh or migrating from another inbox? Self-host Powerbox with one command, or try Powerbox Cloud. If you want help with a private setup or moving your email over, reach out and we'll help.

- **Focal hook:** Two clean side-by-side cards (mirroring the site's pricing layout) — `npm run init` completing on the left, `powerbox.email` on the right — resolving into a calm brand lockup with your setup/migration contact line.
- **Visual & motion:**
  - `1:16`: Split canvas opens cleanly:
    - Left card: light minimal terminal runs `npm run init` → `✓ D1 · ✓ R2 · ✓ Deployed`.
    - Right card: Powerbox Cloud card showing `powerbox.email`.
  - `1:23`: Both cards ease gently upward, revealing a clean single line beneath: *"Need a private setup or email migration? Reach out and we'll help."* + contact email / link.
  - `1:27–1:30`: Clean final lockup — Powerbox mark + wordmark + `powerbox.email` + `github.com/powerboxemail/powerbox`. Hold steady for 3 full seconds.
- **Sound design:**
  - Music resolves cleanly onto a warm D-major chord.
  - Subtle typing ticks on `npm run init` + three tiny rising check tones.
  - `1:27.5`: **Real Powerbox chime (`D5–A5–E6`)** rings once on the logo lockup; let the final `E6` bell tail decay naturally into silence at `1:30`.

---

## 4. Teleprompter / Voiceover-Only Copy

Read at a relaxed, steady pace (~150 wpm). `[beat]` = natural 0.4–0.6s pause.

> Most email providers charge every month for every mailbox on your domain. Powerbox is an open-source inbox you can run privately on your own Cloudflare account, or use hosted on Powerbox Cloud. `[beat]`
>
> Connect one domain or ten, and read it all in one place. Create addresses like support@ or billing@ without paying per mailbox, each with its own name and signature. `[beat]`
>
> Everything runs right in your browser. Schedule an email for tomorrow morning, or snooze a conversation until next week. Search across every domain as you type, with labels and keyboard shortcuts built in. `[beat]`
>
> For teams, Powerbox Cloud adds shared inboxes. Assign conversations to teammates and see when someone is already replying, so two people never answer the same customer. `[beat]`
>
> Powerbox also includes a built-in MCP server to connect an AI assistant like Claude. Let it search threads or draft replies, while you choose which addresses it can see and whether it can send. Every action is logged. `[beat]`
>
> Tracking pixels are stripped automatically, and emails open in a sandbox so hidden scripts can't run. It's open source under Apache 2.0, with full import and export so your mail stays yours. `[beat]`
>
> Starting fresh or migrating from another inbox? Self-host Powerbox with one command, or try Powerbox Cloud. If you want help with a private setup or moving your email over, reach out and we'll help.

---

## 5. Pre-Shoot Preparation Checklist

- **Demo workspace data:** Seed realistic, clean domains (`acme.dev`, `studio.co`) and believable messages (`Stripe — Invoice #4821`, `Alex Rivera — Question about annual billing`, `Weekly Product Digest` with tracking pixels, `Launch checklist for Tuesday`). Avoid "Test 123" or Lorem Ipsum.
- **Browser setup:** `1440 × 900` viewport at `2×` DPR (`2880 × 1800` capture), Cobalt theme in Light mode, clean profile with zero extensions, notifications silenced.
- **Real chime asset:** Render `strike()` from `apps/web/src/ui/chime.ts` via `OfflineAudioContext` at `48 kHz / 24-bit WAV` for Beats 1 and 7 so the sonic motif matches the live product identically.
- **Captions (for social feeds):** Minimal lower-third captions in `Inter Medium`, `#101d3a` text on a soft translucent white pill (`rgba(251, 252, 255, 0.88)` with subtle blur). Keep to 1–2 short lines max.
- **Exports:**
  - `16:9` master (`3840 × 2160` or `1920 × 1080`, 60 fps, H.264 high bitrate) for the landing page (`apps/marketing/public/powerbox-demo.mp4`), YouTube, and X/LinkedIn.
  - Optional `1:1` or `4:5` re-framed cut for social feeds with tighter crops on each focal hook.
