//! The card skin.
//!
//! The skin is one script registered with WebView2 to run on every new
//! document before the page's own scripts, so there is no flash of stock
//! Reddit. The same script carries the current settings as JSON and defines
//! `window.__rddtwnd.apply(state)`. Live changes from the tray or the settings
//! window call that function through ExecuteScript. The page never talks
//! back: the shell reads new read post ids out of the page on its own timer
//! with ExecuteScript, and the page can only edit its own nodes.

use tauri::{AppHandle, Manager};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
use webview2_com::{
    AddScriptToExecuteOnDocumentCreatedCompletedHandler, ExecuteScriptCompletedHandler,
};
use windows::core::PCWSTR;

use crate::config::{Config, FeedSort, SkinSettings, ViewType};
use crate::state::{AppCore, WINDOW_LABEL};

/// The skin script lives in its own file so the settings it draws and the
/// selectors it relies on can be read without wading through Rust.
pub const SKIN_SCRIPT: &str = include_str!("../skin/rddtwnd.js");

/// The placeholder in the script that the JSON state replaces.
const STATE_PLACEHOLDER: &str = "/*__RDDTWND_STATE__*/null";

/// Returns the post ids the user marked read since the last drain. The shell
/// pulls this with ExecuteScript; nothing in the page pushes to the shell.
pub const TAKE_READ_IDS_SCRIPT: &str =
    "window.__rddtwnd && window.__rddtwnd.takeReadIds ? window.__rddtwnd.takeReadIds() : []";

const STARTUP: &str = "startup";
const UPDATE: &str = "update";

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
struct PageState<'a> {
    settings: &'a SkinSettings,
    portrait: bool,
    read_ids: &'a [String],
}

/// The state object the page receives, as JSON. One place builds it, so the
/// startup script and every live update carry the same shape.
pub fn state_json(config: &Config) -> String {
    let state = PageState {
        settings: &config.skin,
        portrait: config.portrait.active,
        read_ids: &config.read_post_ids,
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

/// Reads the JSON array `takeReadIds` returns. Anything that is not an array
/// of strings counts as no ids, so a half loaded page can never corrupt the
/// read list.
pub fn parse_read_ids(text: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(text).unwrap_or_default()
}

/// Returns the per-subreddit view and sort choices the skin made since the
/// last drain. Same pull model as the read ids.
pub const TAKE_SUBREDDIT_PREFS_SCRIPT: &str = "window.__rddtwnd && window.__rddtwnd.takeSubredditPrefs ? window.__rddtwnd.takeSubredditPrefs() : []";

/// Returns the diagnostic records the skin queued since the last drain: counts
/// of ad like elements and video activity per page. Same pull model as the
/// read ids; the page sends nothing.
pub const TAKE_DIAGNOSTICS_SCRIPT: &str = "window.__rddtwnd?.takeDiagnostics?.() ?? []";

const MAX_DIAGNOSTIC_RECORDS: usize = 8;
const MAX_DIAGNOSTIC_CHARS: usize = 1500;

fn clip(text: String) -> String {
    text.chars().take(MAX_DIAGNOSTIC_CHARS).collect()
}

/// Reads the array `takeDiagnostics` returns into one compact JSON line per
/// record. Anything that is not an object is dropped, and a record is cut at a
/// fixed length, so a changed page can never flood the log.
pub fn parse_diagnostics(text: &str) -> Vec<String> {
    let items = match serde_json::from_str::<serde_json::Value>(text) {
        Ok(serde_json::Value::Array(items)) => items,
        _ => return Vec::new(),
    };
    items
        .into_iter()
        .filter(serde_json::Value::is_object)
        .take(MAX_DIAGNOSTIC_RECORDS)
        .map(|item| clip(item.to_string()))
        .collect()
}

/// One drained subreddit memory change. Missing fields leave the stored value
/// alone.
#[derive(Debug, Clone, PartialEq, Eq, Default, serde::Deserialize)]
#[serde(default)]
pub struct SubredditPrefPatch {
    pub subreddit: String,
    pub view: Option<ViewType>,
    pub sort: Option<FeedSort>,
}

/// Reads the per-subreddit changes `takeSubredditPrefs` returns. Each entry is
/// checked on its own: a malformed or unknown entry is dropped and the rest
/// still apply.
pub fn parse_subreddit_prefs(text: &str) -> Vec<SubredditPrefPatch> {
    let items = match serde_json::from_str::<serde_json::Value>(text) {
        Ok(serde_json::Value::Array(items)) => items,
        _ => return Vec::new(),
    };
    items
        .into_iter()
        .filter_map(|item| serde_json::from_value::<SubredditPrefPatch>(item).ok())
        .filter(|patch| {
            !patch.subreddit.trim().is_empty() && (patch.view.is_some() || patch.sort.is_some())
        })
        .take(50)
        .collect()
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

/// Asks a loaded page whether the skin script is present, and logs the answer
/// with the host and path. The answer is read back by the shell; the page is
/// not asked to send anything. `label` carries no query or credentials.
pub fn log_presence(core: &ICoreWebView2, label: String) {
    let probe = wide("!!(window.__rddtwnd && window.__rddtwnd.version)");
    let checked = ExecuteScriptCompletedHandler::create(Box::new(move |error_code, result| {
        if error_code.is_ok() {
            log::info!("skin presence {label}: present={result}");
        } else {
            log::warn!("skin presence {label}: not readable: {error_code:?}");
        }
        Ok(())
    }));
    if let Err(error) = unsafe { core.ExecuteScript(PCWSTR(probe.as_ptr()), &checked) } {
        log::warn!("skin presence check not started: {error}");
    }
}

/// Pushes the current settings into the live page. Called on every skin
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

/// Pulls the post ids marked read since the last call into the config. Runs
/// from the existing shell timer; a closed or suspended webview simply yields
/// nothing.
pub fn drain_read_ids(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    let script = wide(TAKE_READ_IDS_SCRIPT);
    let drain_app = app.clone();
    let result = window.with_webview(move |platform| {
        let controller = platform.controller();
        let core = match unsafe { controller.CoreWebView2() } {
            Ok(core) => core,
            Err(error) => {
                log::warn!("read sync skipped, no core webview: {error}");
                return;
            }
        };
        let executed =
            ExecuteScriptCompletedHandler::create(Box::new(move |error_code, result| {
                if error_code.is_err() {
                    return Ok(());
                }
                if result.is_empty() {
                    return Ok(());
                }
                let ids = parse_read_ids(&result);
                if !ids.is_empty() {
                    crate::windowing::change_config(&drain_app, |config| {
                        config.remember_read(&ids)
                    });
                }
                Ok(())
            }));
        if let Err(error) = unsafe { core.ExecuteScript(PCWSTR(script.as_ptr()), &executed) } {
            log::warn!("read sync script not run: {error}");
        }
    });
    if let Err(error) = result {
        log::warn!("could not reach the webview to sync read posts: {error}");
    }
}

/// Pulls the per-subreddit view and sort choices made since the last call into
/// the config. Runs from the existing shell timer next to the read id drain.
pub fn drain_subreddit_prefs(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    let script = wide(TAKE_SUBREDDIT_PREFS_SCRIPT);
    let drain_app = app.clone();
    let result = window.with_webview(move |platform| {
        let controller = platform.controller();
        let core = match unsafe { controller.CoreWebView2() } {
            Ok(core) => core,
            Err(error) => {
                log::warn!("subreddit memory sync skipped, no core webview: {error}");
                return;
            }
        };
        let executed =
            ExecuteScriptCompletedHandler::create(Box::new(move |error_code, result| {
                if error_code.is_err() {
                    return Ok(());
                }
                if result.is_empty() {
                    return Ok(());
                }
                let patches = parse_subreddit_prefs(&result);
                if !patches.is_empty() {
                    crate::windowing::change_config(&drain_app, |config| {
                        for patch in &patches {
                            if let Some(view) = patch.view {
                                config.skin.remember_view(&patch.subreddit, view);
                            }
                            if let Some(sort) = patch.sort {
                                config.skin.remember_sort(&patch.subreddit, sort);
                            }
                        }
                    });
                }
                Ok(())
            }));
        if let Err(error) = unsafe { core.ExecuteScript(PCWSTR(script.as_ptr()), &executed) } {
            log::warn!("subreddit memory sync script not run: {error}");
        }
    });
    if let Err(error) = result {
        log::warn!("could not reach the webview to sync subreddit memory: {error}");
    }
}

/// Pulls the skin's diagnostic records into the log. Runs from the shell timer
/// next to the other drains.
pub fn drain_diagnostics(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    let script = wide(TAKE_DIAGNOSTICS_SCRIPT);
    let result = window.with_webview(move |platform| {
        let controller = platform.controller();
        let core = match unsafe { controller.CoreWebView2() } {
            Ok(core) => core,
            Err(error) => {
                log::warn!("skin diagnostics skipped, no core webview: {error}");
                return;
            }
        };
        let executed =
            ExecuteScriptCompletedHandler::create(Box::new(move |error_code, result| {
                if error_code.is_err() || result.is_empty() {
                    return Ok(());
                }
                for line in parse_diagnostics(&result) {
                    log::info!("skin diagnostics {line}");
                }
                Ok(())
            }));
        if let Err(error) = unsafe { core.ExecuteScript(PCWSTR(script.as_ptr()), &executed) } {
            log::warn!("skin diagnostics script not run: {error}");
        }
    });
    if let Err(error) = result {
        log::warn!("could not reach the webview for skin diagnostics: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostics_become_one_compact_line_per_object() {
        let text = r#"[{"path":"/new/","posts":12},{"path":"/r/x/"},7,"text",null]"#;
        let lines = parse_diagnostics(text);
        assert_eq!(lines.len(), 2);
        assert!(!lines[0].contains(' ') && !lines[0].contains('\n'));
        let first: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
        assert_eq!(first["path"], "/new/");
        assert_eq!(first["posts"], 12);
    }

    #[test]
    fn diagnostics_that_are_not_an_array_are_ignored() {
        assert!(parse_diagnostics("").is_empty());
        assert!(parse_diagnostics("null").is_empty());
        assert!(parse_diagnostics(r#"{"path":"/"}"#).is_empty());
        assert!(parse_diagnostics("not json").is_empty());
    }

    #[test]
    fn diagnostics_are_capped_in_count_and_length() {
        let many: Vec<String> = (0..20).map(|n| format!(r#"{{"n":{n}}}"#)).collect();
        let text = format!("[{}]", many.join(","));
        assert_eq!(parse_diagnostics(&text).len(), MAX_DIAGNOSTIC_RECORDS);
        let long = format!(r#"[{{"x":"{}"}}]"#, "a".repeat(5000));
        let lines = parse_diagnostics(&long);
        assert_eq!(lines[0].chars().count(), MAX_DIAGNOSTIC_CHARS);
    }

    #[test]
    fn the_skin_reports_ad_and_video_diagnostics_and_hooks_shadow_roots() {
        assert!(SKIN_SCRIPT.contains("takeDiagnostics"));
        assert!(SKIN_SCRIPT.contains("function diagnosticsSnapshot()"));
        assert!(SKIN_SCRIPT.contains("promotedPostsLeft"));
        assert!(SKIN_SCRIPT.contains("proto.attachShadow = function"));
        assert!(SKIN_SCRIPT.contains("addEventListener(\"play\", onPlayCapture, true)"));
        assert!(SKIN_SCRIPT.contains("function isAdTagName("));
        assert!(TAKE_DIAGNOSTICS_SCRIPT.contains("takeDiagnostics"));
    }

    #[test]
    fn the_skin_quick_controls_dock_below_the_reddit_header() {
        assert!(SKIN_SCRIPT.contains(".rddtwnd-dock {"));
        assert!(SKIN_SCRIPT.contains("bottom: 18px;"));
        assert!(SKIN_SCRIPT.contains("function ensureDock()"));
        assert!(SKIN_SCRIPT.contains("removeById(\"rddtwnd-dock\");"));
        assert!(SKIN_SCRIPT.contains("dock.appendChild(button);"));
        assert!(!SKIN_SCRIPT.contains(".rddtwnd-switcher-trigger {"));
        assert!(!SKIN_SCRIPT.contains(".rddtwnd-portrait-button {"));
        assert!(!SKIN_SCRIPT.contains("top: 12px;\n  right: 14px;"));
    }

    #[test]
    fn the_skin_has_a_single_url_rewrite_path_and_no_redirect_hooks() {
        // Recent first is rewritten in the shell only. A second rewrite here
        // fought Reddit's own redirect and ended in HTTP 429.
        assert!(!SKIN_SCRIPT.contains("recentRedirect"));
        assert!(!SKIN_SCRIPT.contains("loc.replace("));
    }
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
    fn read_post_ids_travel_with_the_page_state() {
        let mut config = Config::default();
        config.remember_read(&["t3_abc".to_string(), "t3_def".to_string()]);
        let json = state_json(&config);
        let parsed: serde_json::Value = serde_json::from_str(&json).expect("state is valid JSON");
        assert_eq!(parsed["read_ids"][0], "t3_abc");
        assert_eq!(parsed["read_ids"][1], "t3_def");
        assert_eq!(parsed["portrait"], serde_json::Value::Bool(false));
    }

    #[test]
    fn the_portrait_flag_travels_with_the_page_state() {
        let mut config = Config::default();
        config.portrait.active = true;
        let parsed: serde_json::Value =
            serde_json::from_str(&state_json(&config)).expect("state is valid JSON");
        assert_eq!(parsed["portrait"], serde_json::Value::Bool(true));
        assert!(init_script(&config).contains("\"portrait\":true"));
    }

    #[test]
    fn quotes_and_backslashes_in_settings_are_json_escaped() {
        let mut config = Config::default();
        config
            .skin
            .filters
            .keywords
            .push("say \"hi\" \\</script>".to_string());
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
    fn read_ids_parsing_accepts_only_a_string_array() {
        assert_eq!(
            parse_read_ids("[\"t3_a\",\"t3_b\"]"),
            vec!["t3_a".to_string(), "t3_b".to_string()]
        );
        assert!(parse_read_ids("[]").is_empty());
        assert!(parse_read_ids("").is_empty());
        assert!(parse_read_ids("null").is_empty());
        assert!(parse_read_ids("{\"a\":1}").is_empty());
        assert!(parse_read_ids("[1, 2]").is_empty());
        assert!(parse_read_ids("not json").is_empty());
    }

    #[test]
    fn the_skin_script_keeps_its_selectors_in_one_object() {
        assert!(SKIN_SCRIPT.contains("const SELECTORS = {"));
        assert!(SKIN_SCRIPT.contains("window.__rddtwnd = {"));
        assert!(SKIN_SCRIPT.contains("takeReadIds"));
        assert!(SKIN_SCRIPT.contains("takeSubredditPrefs"));
    }

    #[test]
    fn subreddit_pref_parsing_drops_bad_entries_one_by_one() {
        let text = r#"[
            {"subreddit":"rust","view":"small_card","sort":"new"},
            {"subreddit":"Rust","view":"bogus"},
            {"subreddit":"","view":"list"},
            {"subreddit":"go"},
            {"subreddit":"docs","sort":"stock"},
            {"subreddit":"gallery","view":"gallery"}
        ]"#;
        let patches = parse_subreddit_prefs(text);
        assert_eq!(patches.len(), 3);
        assert_eq!(patches[0].subreddit, "rust");
        assert_eq!(patches[0].view, Some(ViewType::SmallCard));
        assert_eq!(patches[0].sort, Some(FeedSort::New));
        assert_eq!(patches[1].subreddit, "docs");
        assert_eq!(patches[1].view, None);
        assert_eq!(patches[1].sort, Some(FeedSort::Stock));
        assert_eq!(patches[2].view, Some(ViewType::Gallery));
        assert_eq!(patches[2].sort, None);
    }

    #[test]
    fn subreddit_pref_parsing_rejects_non_arrays() {
        assert!(parse_subreddit_prefs("").is_empty());
        assert!(parse_subreddit_prefs("null").is_empty());
        assert!(parse_subreddit_prefs("{\"subreddit\":\"rust\"}").is_empty());
        assert!(parse_subreddit_prefs("not json").is_empty());
        assert!(parse_subreddit_prefs("[1, \"rust\"]").is_empty());
    }
}
