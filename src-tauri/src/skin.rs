//! The Relay and Boost inspired skin.
//!
//! The skin is one script registered with WebView2 to run on every new
//! document before the page's own scripts, so there is no flash of stock
//! Reddit. The same script carries the current settings as JSON and defines
//! `window.__rddtwnd.apply(state)`. Live changes from the tray or the settings
//! window call that function through ExecuteScript. The page never talks back:
//! the script only reads the page and edits its own nodes.

use tauri::{AppHandle, Manager};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
use webview2_com::{
    AddScriptToExecuteOnDocumentCreatedCompletedHandler, ExecuteScriptCompletedHandler,
};
use windows::core::PCWSTR;

use crate::config::{Config, SkinSettings};
use crate::state::{AppCore, WINDOW_LABEL};

/// The skin script lives in its own file so the settings it draws and the
/// selectors it relies on can be read without wading through Rust.
pub const SKIN_SCRIPT: &str = include_str!("../skin/rddtwnd.js");

/// The placeholder in the script that the JSON state replaces.
const STATE_PLACEHOLDER: &str = "/*__RDDTWND_STATE__*/null";

const STARTUP: &str = "startup";
const UPDATE: &str = "update";

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
struct PageState<'a> {
    settings: &'a SkinSettings,
}

/// The state object the page receives, as JSON. One place builds it, so the
/// startup script and every live update carry the same shape.
pub fn state_json(config: &Config) -> String {
    let state = PageState {
        settings: &config.skin,
    };
    serde_json::to_string(&state).unwrap_or_else(|_| "null".to_string())
}

/// The script injected into every new document, with the current settings
/// already inside it.
pub fn init_script(config: &Config) -> String {
    SKIN_SCRIPT.replace(STATE_PLACEHOLDER, &state_json(config))
}

/// The script that applies changed settings to the live document.
pub fn apply_script(config: &Config) -> String {
    format!(
        "window.__rddtwnd && window.__rddtwnd.apply({});",
        state_json(config)
    )
}

fn wide(script: &str) -> Vec<u16> {
    script.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Registers the skin for every new document and runs it on the current one,
/// the same way the click forwarder is installed. Every step fails soft: a
/// missing callback leaves reddit.com working, just without the skin.
pub fn install(core: &ICoreWebView2, config: &Config) {
    let script = wide(&init_script(config));
    let registered =
        AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(|error_code, _id| {
            if error_code.is_ok() {
                log::info!("skin script registered for every new document");
            } else {
                log::warn!("skin script not registered: {error_code:?}");
            }
            Ok(())
        }));
    if let Err(error) =
        unsafe { core.AddScriptToExecuteOnDocumentCreated(PCWSTR(script.as_ptr()), &registered) }
    {
        log::warn!("skin script not registered: {error}");
    }
    run(core, &script, STARTUP);
}

fn run(core: &ICoreWebView2, script: &[u16], reason: &'static str) {
    let executed = ExecuteScriptCompletedHandler::create(Box::new(move |error_code, _result| {
        if error_code.is_ok() {
            log::info!("skin script applied ({reason})");
        } else {
            log::warn!("skin script not applied ({reason}): {error_code:?}");
        }
        Ok(())
    }));
    if let Err(error) = unsafe { core.ExecuteScript(PCWSTR(script.as_ptr()), &executed) } {
        log::warn!("skin script not applied ({reason}): {error}");
    }
}

/// Pushes the current settings into the live page. Called on every config
/// change, so the tray and the settings window apply without a reload.
pub fn push(app: &AppHandle) {
    let config = app.state::<AppCore>().config_snapshot();
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    let script = wide(&apply_script(&config));
    let result = window.with_webview(move |platform| {
        let controller = platform.controller();
        match unsafe { controller.CoreWebView2() } {
            Ok(core) => run(&core, &script, UPDATE),
            Err(error) => log::warn!("skin update skipped, no core webview: {error}"),
        }
    });
    if let Err(error) = result {
        log::warn!("could not reach the webview to update the skin: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Theme;

    #[test]
    fn the_init_script_carries_the_current_settings_and_no_placeholder() {
        let mut config = Config::default();
        config.skin.theme = Theme::Oled;
        config.skin.accent = "#00aaff".to_string();
        let script = init_script(&config);
        assert!(!script.contains(STATE_PLACEHOLDER));
        assert!(script.contains("\"theme\":\"oled\""));
        assert!(script.contains("\"accent\":\"#00aaff\""));
        assert!(script.contains("window.__rddtwnd"));
    }

    #[test]
    fn the_apply_script_calls_the_live_apply_function_with_the_same_json() {
        let config = Config::default();
        let script = apply_script(&config);
        assert!(script.starts_with("window.__rddtwnd && window.__rddtwnd.apply("));
        assert!(script.contains(&state_json(&config)));
    }

    #[test]
    fn quotes_and_backslashes_in_settings_are_json_escaped() {
        let mut config = Config::default();
        config.skin.filters.keywords.push("say \"hi\" \\</script>".to_string());
        let json = state_json(&config);
        let parsed: serde_json::Value = serde_json::from_str(&json).expect("state is valid JSON");
        assert_eq!(
            parsed["settings"]["filters"]["keywords"][0],
            "say \"hi\" \\</script>"
        );
        let script = init_script(&config);
        assert!(
            !script.contains("\"say \"hi\""),
            "a raw quote never reaches the script"
        );
    }

    #[test]
    fn the_skin_script_keeps_its_selectors_in_one_object() {
        assert!(SKIN_SCRIPT.contains("const SELECTORS = {"));
        assert!(SKIN_SCRIPT.contains("window.__rddtwnd = {"));
    }
}
