# RddtWnd

Unofficial Reddit desktop wrapper for Windows. Work in progress.

RddtWnd shows reddit.com in its own window instead of a browser tab. It is
built with Tauri v2 and the WebView2 runtime that ships with Windows 10 and 11.

This project is not affiliated with, endorsed by, or connected to Reddit. The
name RddtWnd is a temporary placeholder.

## Status

Stage one: the wrapper loads reddit.com, keeps a login session across a hide to
the tray and a destroy of the page, and opens every other origin in the default
browser. Settings, downloads, screenshots and the crash log work. Updates are
built but not configured.

Folder bridge, browser tools, skin injection and portrait mode are not part of
this stage.

## Install and build

There is no local toolchain requirement for you. GitHub Actions builds the app
on windows-latest and publishes the NSIS installer as a workflow artifact.
Open a green run on the Actions tab and download the artifact.

`npm install` and `npx tauri build` work on a Windows machine with Rust and
WebView2 installed, but this repository treats Actions as the only build
machine. Do not install a Rust toolchain or download crates locally.

## What it does and does not do

- Starts at https://www.reddit.com.
- Keeps the window on reddit.com and its subdomains, plus redditstatic.com and
  redd.it for media. Every other origin opens in the default browser.
- Denies microphone, camera, notifications, geolocation and clipboard reads.
  Nothing is granted silently.
- No telemetry, no analytics, no crash reporting service. A panic and a crash
  log stay in the local app data folder.
- No Tauri API is exposed to the page. The capabilities file grants nothing.

## Shortcuts

- Ctrl+Alt+R shows or hides the window. Fallbacks: Ctrl+Shift+R, then
  Ctrl+Alt+Space, then the tray icon.
- Ctrl+Alt+S takes a screenshot of the window.
- Closing the window hides it to the tray. Quit from the tray menu.

## Licence

MIT. See LICENSE.
