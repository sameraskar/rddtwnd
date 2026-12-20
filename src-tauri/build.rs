/// The app commands that get an `allow-<name>` permission. Every command the
/// app registers with `generate_handler!` must be listed here, so that the
/// capability files decide who may call it.
const APP_COMMANDS: &[&str] = &["get_settings", "update_settings", "save_support_log"];

fn main() {
    let attributes = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS));
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
