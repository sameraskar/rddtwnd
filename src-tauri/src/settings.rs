//! The local settings window and its narrow command surface.
//!
//! The settings page is a local Tauri asset, never a remote page. Every
//! command checks that the caller is the settings window before it reads or
//! changes anything, so the Reddit webview gets no path into these commands.
//! Changes go through the same config save and skin push as the tray menu.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::ManagerExt;

use crate::config::{self, Config, SkinSettings};
use crate::state::AppCore;
use crate::{logging, report, tray, windowing, zoom};

/// Window label of the local settings window.
pub const SETTINGS_LABEL: &str = "settings";

/// What the settings page reads back and sends. Every field is typed; an
/// omitted field in a patch means "leave it alone".
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SettingsPatch {
    pub skin: Option<SkinSettings>,
    pub keep_ready: Option<bool>,
    pub start_with_windows: Option<bool>,
    pub download_complete_dialog: Option<bool>,
    pub update_check_enabled: Option<bool>,
    pub zoom_percent: Option<i64>,
    pub hidden_threshold_minutes: Option<u32>,
    pub gpu_acceleration: Option<bool>,
    pub portrait_always_on_top: Option<bool>,
}

/// Everything the settings page shows, including read only diagnostics.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SettingsView {
    pub skin: SkinSettings,
    pub keep_ready: bool,
    pub start_with_windows: bool,
    pub download_complete_dialog: bool,
    pub update_check_enabled: bool,
    pub zoom_percent: i64,
    pub zoom_steps: Vec<i64>,
    pub hidden_threshold_minutes: u32,
    pub gpu_acceleration: bool,
    pub portrait_active: bool,
    pub portrait_always_on_top: bool,
    pub version: String,
    pub config_path: String,
    pub log_path: String,
    pub last_update_check: Option<String>,
    pub last_update_failure: Option<String>,
}

fn is_settings_label(label: &str) -> bool {
    label == SETTINGS_LABEL
}

fn guard(window: &WebviewWindow, command: &str) -> Result<(), String> {
    log::info!(
        "settings command {command} called from window {}",
        window.label()
    );
    if is_settings_label(window.label()) {
        Ok(())
    } else {
        Err("settings commands are only available to the settings window".to_string())
    }
}

/// Logs how a settings command ended, so a banner on the settings page always
/// has a matching line in the log.
fn finish<T>(command: &str, result: Result<T, String>) -> Result<T, String> {
    match &result {
        Ok(_) => log::info!("settings command {command} succeeded"),
        Err(reason) => log::warn!("settings command {command} failed: {reason}"),
    }
    result
}

/// The settings window has its own events. They are logged and nothing else:
/// closing it must not touch the tray, the main window or the phase machine.
pub fn on_window_event(event: &WindowEvent) {
    match event {
        WindowEvent::CloseRequested { .. } => log::info!("settings window close requested"),
        WindowEvent::Destroyed => log::info!("settings window destroyed"),
        _ => {}
    }
}

fn view(app: &AppHandle) -> SettingsView {
    let core = app.state::<AppCore>();
    let config = core.config_snapshot();
    SettingsView {
        skin: config.skin.clone(),
        keep_ready: config.keep_ready,
        start_with_windows: config.start_with_windows,
        download_complete_dialog: config.download_complete_dialog,
        update_check_enabled: config.update_check_enabled,
        zoom_percent: zoom::percent(config.zoom_factor),
        zoom_steps: zoom::STEPS.iter().copied().map(zoom::percent).collect(),
        hidden_threshold_minutes: config.hidden_threshold_minutes,
        gpu_acceleration: config.gpu_acceleration,
        portrait_active: config.portrait.active,
        portrait_always_on_top: config.portrait.always_on_top,
        version: env!("CARGO_PKG_VERSION").to_string(),
        config_path: core.paths.config_file.display().to_string(),
        log_path: logging::log_directory()
            .map(|path| path.display().to_string())
            .unwrap_or_default(),
        last_update_check: config.last_update_check.clone(),
        last_update_failure: config.last_update_failure.clone(),
    }
}

/// Applies a patch to a config in memory. Kept pure so the rules are tested
/// without a window. Returns an error before changing anything when the patch
/// carries an unusable accent colour.
pub fn apply_patch(config: &mut Config, patch: &SettingsPatch) -> Result<(), String> {
    let next_skin = if let Some(skin) = &patch.skin {
        let accent = skin.accent.trim().to_string();
        if !config::is_accent(&accent) {
            return Err("Accent colour must be a hex value such as #ff4500.".to_string());
        }
        let mut next = skin.clone();
        next.accent = accent;
        Some(next)
    } else {
        None
    };
    if let Some(skin) = next_skin {
        config.skin = skin;
    }
    if let Some(value) = patch.keep_ready {
        config.keep_ready = value;
    }
    if let Some(value) = patch.start_with_windows {
        config.start_with_windows = value;
    }
    if let Some(value) = patch.download_complete_dialog {
        config.download_complete_dialog = value;
    }
    if let Some(value) = patch.update_check_enabled {
        config.update_check_enabled = value;
    }
    if let Some(percent) = patch.zoom_percent {
        config.zoom_factor = zoom::from_percent(percent);
    }
    if let Some(minutes) = patch.hidden_threshold_minutes {
        config.hidden_threshold_minutes = minutes;
    }
    if let Some(value) = patch.gpu_acceleration {
        config.gpu_acceleration = value;
    }
    if let Some(value) = patch.portrait_always_on_top {
        config.portrait.always_on_top = value;
    }
    config.sanitize();
    Ok(())
}

fn sync_tray_checks(app: &AppHandle) {
    let current = app.state::<AppCore>().config_snapshot();
    let Some(handles) = app.try_state::<tray::TrayHandles>() else {
        return;
    };
    if let Ok(item) = handles.keep_ready.lock() {
        let _ = item.set_checked(current.keep_ready);
    }
    if let Ok(item) = handles.start_with_windows.lock() {
        let _ = item.set_checked(current.start_with_windows);
    }
    if let Ok(item) = handles.download_dialog.lock() {
        let _ = item.set_checked(current.download_complete_dialog);
    }
    if let Ok(item) = handles.update_checks.lock() {
        let _ = item.set_checked(current.update_check_enabled);
    }
    crate::tray::sync_view_checks(app, current.skin.view);
}

/// Opens the settings window, or brings the existing one to the front.
pub fn open(app: &AppHandle) -> tauri::Result<()> {
    if let Some(existing) = app.get_webview_window(SETTINGS_LABEL) {
        log::info!("settings window already open, bringing it to the front");
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }
    log::info!("settings window opening");
    let url = WebviewUrl::App("settings.html".into());
    let window = WebviewWindowBuilder::new(app, SETTINGS_LABEL, url)
        .title("RddtWnd Settings")
        .inner_size(760.0, 820.0)
        .min_inner_size(480.0, 560.0)
        .resizable(true)
        .center()
        .on_navigation(|url| {
            url.scheme() == "tauri"
                || url.scheme() == "about"
                || url.host_str() == Some("tauri.localhost")
        })
        // The page needs no file drops, so no drop target is registered on its
        // window. Suspected, not proven, to matter for the explorer.exe crash.
        .disable_drag_drop_handler()
        .build()?;
    log::info!("settings window created, label {}", window.label());
    Ok(())
}

#[tauri::command]
pub fn get_settings(window: WebviewWindow, app: AppHandle) -> Result<SettingsView, String> {
    finish(
        "get_settings",
        guard(&window, "get_settings").map(|()| view(&app)),
    )
}

#[tauri::command]
pub fn update_settings(
    window: WebviewWindow,
    app: AppHandle,
    patch: SettingsPatch,
) -> Result<SettingsView, String> {
    finish(
        "update_settings",
        guard(&window, "update_settings").and_then(|()| update(&app, &patch)),
    )
}

fn update(app: &AppHandle, patch: &SettingsPatch) -> Result<SettingsView, String> {
    let mut probe = app.state::<AppCore>().config_snapshot();
    apply_patch(&mut probe, patch)?;
    if let Some(wanted) = patch.start_with_windows {
        let current = app.state::<AppCore>().config_snapshot().start_with_windows;
        if wanted != current {
            let result = if wanted {
                app.autolaunch().enable()
            } else {
                app.autolaunch().disable()
            };
            result.map_err(|error| format!("Windows refused the change: {error}"))?;
        }
    }
    let before_zoom = app.state::<AppCore>().config_snapshot().zoom_factor;
    let mut failure: Option<String> = None;
    windowing::change_config(app, |config| {
        if let Err(reason) = apply_patch(config, patch) {
            failure = Some(reason);
        }
    });
    if let Some(reason) = failure {
        return Err(reason);
    }
    let after = app.state::<AppCore>().config_snapshot();
    if (after.zoom_factor - before_zoom).abs() > f64::EPSILON {
        zoom::apply(app, after.zoom_factor, "settings window");
    }
    sync_tray_checks(app);
    Ok(view(app))
}

#[tauri::command]
pub fn save_support_log(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    finish(
        "save_support_log",
        guard(&window, "save_support_log").map(|()| report::save_support_log(&app)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{CardButton, FeedSort, MediaOpen, Theme, ThumbnailSide, ViewType};
    use crate::config::{MAX_FONT_SCALE, MIN_FONT_SCALE, MIN_THRESHOLD_MINUTES};

    const COMMANDS: [&str; 3] = ["get_settings", "update_settings", "save_support_log"];

    fn json(text: &str) -> serde_json::Value {
        serde_json::from_str(text).expect("valid json")
    }

    #[test]
    fn every_settings_command_is_in_the_build_manifest_and_the_handler() {
        let build = include_str!("../build.rs");
        let main = include_str!("main.rs");
        for command in COMMANDS {
            assert!(
                build.contains(&format!("\"{command}\"")),
                "{command} is missing from the app manifest in build.rs"
            );
            assert!(
                main.contains(&format!("settings::{command},")),
                "{command} is missing from the invoke handler"
            );
        }
        assert!(build.contains("app_manifest(tauri_build::AppManifest::new()"));
    }

    #[test]
    fn only_the_settings_window_is_granted_the_settings_commands() {
        let capability = json(include_str!("../capabilities/settings.json"));
        assert_eq!(capability["identifier"], "settings");
        assert_eq!(capability["windows"], serde_json::json!(["settings"]));
        let granted: Vec<&str> = capability["permissions"]
            .as_array()
            .expect("permissions list")
            .iter()
            .map(|value| value.as_str().expect("permission id"))
            .collect();
        assert_eq!(
            granted,
            [
                "allow-get-settings",
                "allow-update-settings",
                "allow-save-support-log"
            ]
        );
        assert!(
            capability.get("remote").is_none(),
            "the settings capability must not name a remote origin"
        );
    }

    fn squashed(text: &str) -> String {
        text.split_whitespace().collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn the_error_banner_can_be_hidden() {
        // `.banner { display: flex }` beat the browser's [hidden] rule, so the
        // banner showed "Could not reach the app." on every load.
        let css = squashed(include_str!("../../ui/settings.css"));
        assert!(css.contains("[hidden] { display: none !important; }"));
    }

    #[test]
    fn a_failed_command_shows_its_name_and_the_real_error() {
        let js = squashed(include_str!("../../ui/settings.js"));
        assert!(js.contains("function describeError(error)"));
        assert!(js.contains(
            "throw new Error(command + \": \" + describeError(error));"
        ));
    }
    #[test]
    fn the_settings_capability_is_exactly_what_was_reviewed() {
        let capability = json(include_str!("../capabilities/settings.json"));
        let mut keys: Vec<&str> = capability
            .as_object()
            .expect("a capability object")
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            [
                "$schema",
                "description",
                "identifier",
                "permissions",
                "windows"
            ]
        );
    }

    #[test]
    fn no_capability_lets_a_remote_origin_call_the_app() {
        // The reddit.com page is a remote origin. A capability reaches it only
        // through a `remote` entry, so none may exist in any capability file.
        for text in [
            include_str!("../capabilities/settings.json"),
            include_str!("../capabilities/default.json"),
        ] {
            let capability = json(text);
            assert!(capability.get("remote").is_none());
            assert!(!text.contains("\"urls\""));
        }
        let config = json(include_str!("../tauri.conf.json"));
        let security = &config["app"]["security"];
        assert!(security.get("dangerousRemoteDomainIpcAccess").is_none());
        assert_eq!(config["app"]["withGlobalTauri"], false);
    }

    #[test]
    fn the_config_enables_the_settings_capability_and_the_page_gets_none() {
        let config = json(include_str!("../tauri.conf.json"));
        let enabled = config["app"]["security"]["capabilities"]
            .as_array()
            .expect("capabilities list");
        assert!(enabled.iter().any(|id| id == "settings"));
        assert!(enabled.iter().any(|id| id == "default"));
        let default = json(include_str!("../capabilities/default.json"));
        assert_eq!(default["windows"], serde_json::json!(["main"]));
        assert_eq!(default["permissions"], serde_json::json!([]));
        assert!(default.get("remote").is_none());
    }
    #[test]
    fn only_the_settings_window_label_passes_the_guard() {
        assert!(is_settings_label(SETTINGS_LABEL));
        assert!(!is_settings_label("main"));
        assert!(!is_settings_label(""));
    }

    #[test]
    fn patch_without_fields_changes_nothing() {
        let mut config = Config::default();
        let before = config.clone();
        apply_patch(&mut config, &SettingsPatch::default()).unwrap();
        assert_eq!(config, before);
    }

    #[test]
    fn patch_changes_skin_layout_and_persists_fields() {
        let mut config = Config::default();
        let mut skin = config.skin.clone();
        skin.view = ViewType::List;
        skin.theme = Theme::Light;
        skin.accent = " #00aaff ".to_string();
        skin.thumbnail_side = ThumbnailSide::Left;
        skin.feed_sort = FeedSort::Stock;
        skin.recent_first = false;
        skin.autoplay_videos = true;
        skin.autoplay_gifs = true;
        skin.mute_autoplay = false;
        skin.inline_media.youtube = MediaOpen::Browser;
        skin.card_buttons = vec![CardButton::Vote, CardButton::Comments];
        let patch = SettingsPatch {
            skin: Some(skin),
            ..Default::default()
        };
        apply_patch(&mut config, &patch).unwrap();
        assert_eq!(config.skin.view, ViewType::List);
        assert_eq!(config.skin.theme, Theme::Light);
        assert_eq!(config.skin.accent, "#00aaff");
        assert_eq!(config.skin.thumbnail_side, ThumbnailSide::Left);
        assert_eq!(config.skin.feed_sort, FeedSort::Stock);
        assert!(!config.skin.recent_first);
        assert!(config.skin.autoplay_videos && config.skin.autoplay_gifs);
        assert!(!config.skin.mute_autoplay);
        assert_eq!(config.skin.inline_media.youtube, MediaOpen::Browser);
        assert_eq!(
            config.skin.card_buttons,
            vec![CardButton::Vote, CardButton::Comments]
        );
    }

    #[test]
    fn bad_accent_is_rejected_before_any_change() {
        let mut config = Config::default();
        let before = config.clone();
        let mut skin = config.skin.clone();
        skin.accent = "blue".to_string();
        skin.view = ViewType::Gallery;
        let patch = SettingsPatch {
            skin: Some(skin),
            keep_ready: Some(true),
            ..Default::default()
        };
        assert!(apply_patch(&mut config, &patch).is_err());
        assert_eq!(config, before);
    }

    #[test]
    fn numeric_values_are_clamped_by_sanitize() {
        let mut config = Config::default();
        let mut skin = config.skin.clone();
        skin.title_scale = 99.0;
        skin.comment_scale = 0.01;
        let patch = SettingsPatch {
            skin: Some(skin),
            hidden_threshold_minutes: Some(0),
            zoom_percent: Some(9000),
            ..Default::default()
        };
        apply_patch(&mut config, &patch).unwrap();
        assert_eq!(config.skin.title_scale, MAX_FONT_SCALE);
        assert_eq!(config.skin.comment_scale, MIN_FONT_SCALE);
        assert_eq!(config.hidden_threshold_minutes, MIN_THRESHOLD_MINUTES);
        assert_eq!(zoom::percent(config.zoom_factor), 300);
    }

    #[test]
    fn app_flags_are_applied() {
        let mut config = Config::default();
        let patch = SettingsPatch {
            keep_ready: Some(true),
            start_with_windows: Some(true),
            download_complete_dialog: Some(false),
            update_check_enabled: Some(false),
            zoom_percent: Some(125),
            gpu_acceleration: Some(false),
            portrait_always_on_top: Some(true),
            ..Default::default()
        };
        apply_patch(&mut config, &patch).unwrap();
        assert!(config.keep_ready);
        assert!(config.start_with_windows);
        assert!(!config.download_complete_dialog);
        assert!(!config.update_check_enabled);
        assert_eq!(zoom::percent(config.zoom_factor), 125);
        assert!(!config.gpu_acceleration);
        assert!(config.portrait.always_on_top);
    }

    #[test]
    fn filters_and_favourites_are_cleaned() {
        let mut config = Config::default();
        let mut skin = config.skin.clone();
        skin.filters.keywords = vec![
            " spoiler ".to_string(),
            "SPOILER".to_string(),
            "".to_string(),
        ];
        skin.favourite_subreddits = vec!["/r/Rust/".to_string(), "rust".to_string()];
        skin.card_buttons = vec![CardButton::Vote, CardButton::Vote, CardButton::Save];
        let patch = SettingsPatch {
            skin: Some(skin),
            ..Default::default()
        };
        apply_patch(&mut config, &patch).unwrap();
        assert_eq!(config.skin.filters.keywords, vec!["spoiler".to_string()]);
        assert_eq!(config.skin.favourite_subreddits, vec!["rust".to_string()]);
        assert_eq!(
            config.skin.card_buttons,
            vec![CardButton::Vote, CardButton::Save]
        );
    }
}
