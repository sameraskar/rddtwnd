# Testing

## What GitHub Actions checks

Every push to main and every pull request runs `.github/workflows/build.yml` on
windows-latest:

1. `cargo fmt --check`
2. `cargo clippy --all-targets -- -D warnings`
3. `cargo test`
4. `npx tauri build` with updater artifacts off, producing an unsigned NSIS
   installer that is uploaded as the run artifact

Unit tests cover the navigation allowlist (including lookalike hosts and page
action URLs), the permission decisions for every request kind, the hotkey
fallback order, the settings file and skin defaults, the settings patch rules
and window label guard, portrait geometry, recent first URL mapping, the
per-subreddit feed detection and sort override, the drained subreddit pref
parser, the lifecycle state machine, download naming, log redaction and the
click forwarding script.

Toolchain free checks run before a commit:

- `node --check src-tauri/skin/rddtwnd.js`
- `node --check ui/settings.js`
- Node stub smoke of `window.__rddtwnd.pure.recentUrl` and
  `window.__rddtwnd.pure.mediaAllowed`, portrait mode on and off, the portrait
  bar view selector, the floating Portrait button, local and pushed view
  overrides, apply disabled and destroy.

Not verified locally: `cargo fmt --check`, `cargo clippy --all-targets -- -D
warnings`, `cargo test` and `npx tauri build` run in CI only.

## Stage one acceptance, run by the owner on a Windows machine

Install the artifact from a green Actions run, then:

1. Start RddtWnd from the Start menu.
2. Sign in to Reddit with a username and password inside the app.
3. Close the window with the X button. It hides to the tray.
4. Use the tray menu item that destroys the page.
5. Summon the window with Ctrl+Alt+R (or the tray icon).
6. Confirm the account is still signed in.
7. Scroll the feed.
8. Open a post.
9. Click an external link. It opens in the default browser, not in the app.
10. Download one image and confirm the save dialog appears and the file opens.

## What the owner needs to report

For each step: pass or fail, and for a failure the screenshot or the crash log
from `%LOCALAPPDATA%\com.samer.rddtwnd\logs`.

## Not verified without Windows

The Rust build, the WebView2 login flow, the tray behaviour, the global hotkeys
and the installer cannot be checked anywhere except a Windows machine. CI
proves the code compiles, the tests pass and the installer is produced. It does
not prove the manual steps above.
