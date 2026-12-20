# Working rules for this repository

These apply to anyone sending a change, human or automated. They are
requirements, not advice.

RddtWnd is an unofficial project. It is not made by, endorsed by or connected
to Reddit. Do not use Reddit artwork, logos or brand assets.

## Build machine (standing rule, no exceptions)

GitHub Actions is the only build machine. This holds for every task in this
repository, now and in future ones, and it is settled: do not ask the owner
again, and do not offer to install a toolchain.

Rust, cargo, the MSVC linker, WebView2 tooling, the Tauri CLI and crate sources
are never downloaded, installed, vendored or unpacked on a development machine.
Do not run `cargo build`, `cargo test`, `cargo clippy`, `cargo fmt`,
`cargo metadata` or `npx tauri build` locally, and do not add a local setup step
that would need them.

The loop is: write the code, run only checks that need no toolchain (reading,
YAML and JSON parsing, plain text search), commit, push, then read the Actions
run and fix the cause of a failure there. If a check cannot run without Rust on
this machine, say "Not verified: <command> runs in CI" instead of running it.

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

## Standing rules (owner, all groups)

- GitHub Actions is the only build machine. Never download a toolchain, Rust,
  cargo, the MSVC linker, the Tauri CLI or crate sources on a development
  machine.
- The loop is: edit, run only toolchain free checks, commit, push, read the
  Actions run and fix the cause of any failure there. Do not hand work back
  without a push handoff when a push is possible.
- No token routes: never add a second path for secrets or API tokens, never
  put tokens in the repository, and use Vault variables only by reference.
- No em dashes anywhere: code, comments, docs, commit messages or UI copy.
- No `package-lock.json` in this repository. Do not generate one.
- Windows only for now. Linux is deferred by the owner; do not reopen it or
  fork from another project.
- The updater stays unconfigured until the owner generates a fresh keypair for
  this app. Never reuse keys from another project.
- No version bump, no tag, no release and no store submission without the
  owner asking.

## Scope

- Stage one is the wrapper and login persistence, plus the skin, portrait mode,
  recent first, media autoplay controls and the local settings window.
- The settings window sends typed commands through `src-tauri/src/settings.rs`
  and every command checks for the `settings` window label.
- In-page native shortcuts use the cancelled navigation actions in
  `src-tauri/src/navigation.rs` (`action_from_url`); only `portrait`,
  `recent-first` and `settings` are accepted.
- Do not rename the product, the identifier `com.samer.rddtwnd` or the binary
  `rddtwnd` without the owner asking.
