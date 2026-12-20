# Changelog

All notable changes to RddtWnd are listed here.

## Unreleased

- Added the card skin with a settings model, card layouts, themes,
  accent colour, type scales, left handed mode, filters, read post hiding and
  NSFW blur. Spoiler posts always blur their text and media until clicked.
- Every WebView2 permission request is denied, including unknown kinds.
- Added removal rules for promoted posts, recommended blocks, rail clutter,
  award and noise controls and open in app links.
- Added portrait mode with remembered bounds, always on top option, tray item,
  `Ctrl+Alt+P`, the `p` shortcut and a floating Portrait button.
- Added live view type switching from settings, the tray and the portrait
  bottom bar, plus keyboard shortcuts for feed navigation and actions.
- Added Recent first URL mapping for home, subreddit, popular, all, combined,
  search and custom feeds, with a WebView2 navigation hook, tray toggle and
  in-page history hook.
- Added autoplay video and GIF controls, off by default, with live apply,
  deliberate click playback and stock restore.
- Added the local settings window with typed commands checked to the settings
  window label, live apply and persist.
- Added in-page keyboard shortcuts (`j`, `k`, `o`, `Enter`, `u`, `d`, `c`, `s`,
  `p`, `r`) and the tray Settings entry.
- Default card layout is Cards, fixed height; feed sort is New; Recent first is
  on by default.
- Added per-subreddit view and sort memory. The skin applies a subreddit's
  remembered view and sort on load and on SPA navigation, writes changes back
  through a drained pull channel, and `r` toggles the sort of the subreddit
  feed in view. Recent first rewriting respects a remembered Stock or New sort.
- Docked the desktop Subreddits and Portrait buttons in a shared bottom
  container (bottom left in left handed mode) so they never cover Reddit's
  header controls: search, create, chat, inbox and profile. Portrait mode
  keeps both controls in its bottom bar.
- Applied rustfmt output to the Rust sources after the first format check
  failure.
