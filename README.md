# RddtWnd

Unofficial Reddit desktop app for Windows. RddtWnd is not made by, endorsed
by or connected to Reddit. It does not use Reddit artwork, logos or brand
assets. The name RddtWnd is a placeholder.

RddtWnd shows reddit.com in its own window using Tauri 2 and the WebView2
runtime that ships with Windows 10 and 11. It adds a fast card skin, portrait
mode, recent first sorting, media autoplay controls and a local settings
window.

## What it does

- Starts at https://www.reddit.com with your Reddit login. Sign in with your
  username and password inside the app; the WebView2 profile keeps the session
  across hiding to the tray and destroying the page. RddtWnd never sees or
  stores your password.
- Keeps the window on reddit.com and its subdomains, plus redditstatic.com and
  redd.it for media. Every other origin opens in the default browser.
- Denies every WebView2 permission request, microphone, camera, notifications,
  geolocation and clipboard reads included. Nothing is granted silently.
- Applies the card skin: card layouts (List, Small card, Large card fixed
  height, Large card full height, Gallery, Two columns), compact thread view with depth bars
  and next/previous root comment navigation, a quick subreddit switcher,
  theme choices (Follow Reddit, Light, Night, OLED), one accent colour, title
  and comment size scales and a left handed layout.
- Hides promoted posts, recommended blocks, rail clutter, award and noise
  controls and open in app links, with optional keyword, subreddit, domain,
  author and flair filters.
- Sorts feeds recent first by rewriting home, subreddit, popular, all, combined
  and custom feed URLs to Reddit's own New sort. It never rewrites post or
  comment pages, settings, messages, profiles, submit, wiki or URLs that
  already carry a sort.
- Keeps autoplay videos and GIFs off by default. A deliberate click always
  plays with stock controls and sound. Loop and muted preview videos follow
  both toggles. True GIF images swap to a static preview only when Reddit
  exposes a static preview attribute on the element.
- Portrait mode resizes the window to a narrow 460 x 920 pane, remembers the
  previous bounds and can stay on top.
- Tray menu: Open RddtWnd, Portrait mode, Recent first, View type, Settings,
  Screenshot, Keep ready, Start with Windows, downloads folder, zoom levels,
  automatic update checks, download complete dialog, Save log for support,
  Destroy now and Quit.
- View types switch live from settings, the tray menu and the portrait bottom
  bar. Tray and settings changes persist; a choice made in the portrait bar
  lasts for the current page session and a tray or settings change overrides it.
- Per-subreddit memory: a view or sort chosen on a subreddit feed is stored
  for that subreddit and applied on the next visit. The skin writes the choice
  through a pull channel the shell drains on its timer; the Rust navigation
  hook and the in-page history hook both respect a remembered Stock or New
  sort. Pressing `r` on a subreddit feed toggles that subreddit's sort; on
  home, search and other routes it keeps toggling global Recent first.
- Settings window: a local page opened from the tray. Changes apply live to the
  Reddit window and save immediately to the config file. Every setting can also
  be edited by hand in `%LOCALAPPDATA%\com.samer.rddtwnd\config.json`.
- Downloads use the native save dialog. Screenshots go to the clipboard. A
  crash log and rotating logs stay in the local app data folder.

## No API exposed to Reddit

No Tauri API is exposed to the remote Reddit page. The Tauri capability file
grants nothing. The settings window is a local asset and its three named
commands (`get_settings`, `update_settings`, `save_support_log`) are typed and
refuse any caller whose window label is not `settings`. The in-page shortcuts
that need native work send a named action through a cancelled navigation to
`action.rddtwnd.invalid`; Rust accepts only `portrait`, `recent-first` and
`settings` and decides what each does.

## Build and install

There is no local toolchain requirement. GitHub Actions is the only build
machine. Every push runs `.github/workflows/build.yml` on windows-latest:

1. `cargo fmt --check`
2. `cargo clippy --all-targets -- -D warnings`
3. `cargo test`
4. `npx tauri build` with updater artifacts off

Open a green run on the Actions tab, download the NSIS installer artifact and
run it. The installer is unsigned: Windows SmartScreen may warn on first run.
The updater stays unconfigured until the owner generates a keypair for this
app. Never reuse keys from another project.

Do not install a Rust toolchain, cargo, the MSVC linker, the Tauri CLI or crate
sources on a development machine.

## Settings and shortcuts

Open Settings from the tray menu. Sections cover general window and update
behaviour, appearance, feed and cards, media and autoplay, filters, card and
media actions, keyboard shortcuts and diagnostics (including Save support log).

In-page shortcuts work in the Reddit window and pause while you type in a
field, dialog or media viewer:

- `j` / `k`: move to the next or previous post
- `o` or `Enter`: open the focused post
- `u` / `d`: upvote or downvote the focused post
- `c`: open the focused post's comments
- `s`: share the focused post or copy its link
- `p`: toggle portrait mode
- `r`: toggle Recent first

Global hotkeys work anywhere in Windows:

- `Ctrl+Alt+R` (fallbacks `Ctrl+Shift+R`, `Ctrl+Alt+Space`, tray icon): show
  or hide the window
- `Ctrl+Alt+S`: screenshot the window to the clipboard
- `Ctrl+Alt+P`: toggle portrait mode

Closing the window hides it to the tray. Quit from the tray menu.

## Ad removal, stated plainly

Ad removal is visual only. RddtWnd hides promoted posts, recommended blocks and
promotional rail clutter by matching Reddit page elements in the injected
script. It does not block network requests, does not change Reddit's account
data and cannot promise every ad surface is covered.

## Known limitations

- The skin depends on Reddit's current page markup and CSS custom properties.
  When Reddit changes its markup, selectors must be updated in
  `src-tauri/skin/rddtwnd.js` (the `SELECTORS` tables and removal rules) and
  `src-tauri/src/navigation.rs` (the single host allowlist).
- Animated GIF images that Reddit renders without a static preview attribute
  stay animated; no canvas frame extraction is used.
- Portrait toggles from the tray, `Ctrl+Alt+P`, the `p` shortcut and the
  floating Portrait button on the page. A settings entry inside the page is not
  included; the settings window opens from the tray.
- The NSIS installer is unsigned and the updater is not configured.
- Windows only for now. Linux is deferred by the owner.
- The skin is unofficial and must not ship Reddit artwork, logos or brand
  assets.

## Licence

MIT. See LICENSE.
