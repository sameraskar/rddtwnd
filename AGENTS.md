# Working rules for this repository

These apply to anyone sending a change, human or automated. They are
requirements, not advice.

RddtWnd is an unofficial project. It is not made by, endorsed by or connected
to Reddit. Do not use Reddit artwork, logos or brand assets.

## Build machine

GitHub Actions is the only build machine. Rust, the MSVC linker, WebView2
tooling and crate sources are never downloaded or installed on a development
machine. Do not run `cargo build`, `cargo test`, `cargo clippy` or
`npx tauri build` locally, and do not vendor or unpack crate sources into the
repository. Write the code, push it, and read the Actions result.

## A change is done when CI is green

- A change is done when the Actions run for its commit is green. Read the
  failing step and fix the cause; never add `continue-on-error` or skip a step
  to get a pass.
- Tests must fail on a real regression. A test that would pass with the feature
  removed is worse than no test.
- Report a test, build or fix as passing only after the run shows it. Otherwise
  write "Not verified:" and say what would verify it.

## Text

- No em dashes anywhere in the repository: not in code, comments, docs, commit
  messages or UI copy. Use a comma, a colon or two sentences.
- Copy names the thing plainly. No filler and no marketing voice.

## Security

- No secrets, tokens, signing keys or certificates in the repository. The
  updater stays unconfigured until the owner generates a new keypair for this
  app. Never reuse keys from another project.
- The window allowlist lives in `src-tauri/src/navigation.rs` and is the single
  source of truth. The injected click script is generated from it; do not add a
  second host list.
- Nothing is granted to the page silently. Every native decision stays in Rust,
  behind the narrow surface in `src-tauri/src/permissions.rs` and
  `src-tauri/src/webview_hooks.rs`.
- The Tauri capability file grants nothing. Keep it that way unless a change
  adds a named command with a typed signature and a test.

## Scope

- Stage one is the wrapper and login persistence. Folder bridge, browser tools,
  skin injection and portrait mode are out of scope until they are asked for.
- Do not rename the product, the identifier `com.samer.rddtwnd` or the binary
  `rddtwnd` without the owner asking.
