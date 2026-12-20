use std::sync::Mutex;

use tauri::AppHandle;
use tauri::Manager;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

use crate::{notify, windowing};

pub const SHOW_HIDE_CANDIDATES: &[&str] = &["Ctrl+Alt+R", "Ctrl+Shift+R", "Ctrl+Alt+Space"];
pub const SCREENSHOT_CANDIDATES: &[&str] = &["Ctrl+Alt+S", "Ctrl+Shift+S"];
pub const PORTRAIT_CANDIDATES: &[&str] = &["Ctrl+Alt+P"];

pub struct RegisteredHotkeys {
    pub show_hide: Mutex<Option<Shortcut>>,
    pub screenshot: Mutex<Option<Shortcut>>,
    pub portrait: Mutex<Option<Shortcut>>,
}

/// First candidate that is not taken, in the documented order.
pub fn pick<'a>(candidates: &[&'a str], mut is_taken: impl FnMut(&str) -> bool) -> Option<&'a str> {
    candidates
        .iter()
        .copied()
        .find(|candidate| !is_taken(candidate))
}

fn register_one(app: &AppHandle, candidates: &[&str]) -> Option<Shortcut> {
    let mut registered = None;
    let chosen = pick(candidates, |candidate| {
        let shortcut: Shortcut = match candidate.parse() {
            Ok(shortcut) => shortcut,
            Err(error) => {
                log::warn!("hotkey {candidate} could not be parsed: {error}");
                return true;
            }
        };
        match app.global_shortcut().register(shortcut) {
            Ok(()) => {
                registered = Some(shortcut);
                false
            }
            Err(error) => {
                log::warn!("hotkey {candidate} is unavailable: {error}");
                true
            }
        }
    });
    if let Some(candidate) = chosen {
        log::info!("hotkey registered: {candidate}");
    }
    registered
}

/// Registers both hotkeys, walking the fallback lists in order, and tells Samer
/// which combination actually took effect. A silent dead hotkey is a failure.
pub fn register(app: &AppHandle) -> RegisteredHotkeys {
    let show_hide = register_one(app, SHOW_HIDE_CANDIDATES);
    let screenshot = register_one(app, SCREENSHOT_CANDIDATES);
    let portrait = register_one(app, PORTRAIT_CANDIDATES);

    let show_hide_text = describe(show_hide.as_ref());
    let screenshot_text = describe(screenshot.as_ref());
    let portrait_text = describe(portrait.as_ref());
    if portrait.is_none() {
        log::warn!("the portrait hotkey Ctrl+Alt+P is unavailable");
    }

    match (&show_hide, &screenshot) {
        (Some(_), Some(_)) => {
            log::info!(
                "hotkeys active: show/hide {show_hide_text}, screenshot {screenshot_text}, portrait {portrait_text}"
            );
            notify::toast(
                app,
                "RddtWnd hotkeys",
                &format!(
                    "Show/hide: {show_hide_text}. Screenshot: {screenshot_text}. Portrait: {portrait_text}."
                ),
            );
        }
        (None, _) => {
            log::warn!("no show/hide hotkey could be registered");
            notify::toast(
                app,
                "RddtWnd hotkeys unavailable",
                "Ctrl+Alt+R, Ctrl+Shift+R and Ctrl+Alt+Space are all taken. Use the tray icon to show RddtWnd.",
            );
        }
        (_, None) => {
            log::warn!("no screenshot hotkey could be registered");
            notify::toast(
                app,
                "RddtWnd screenshot hotkey unavailable",
                "Ctrl+Alt+S and Ctrl+Shift+S are both taken. Use the tray menu to take a screenshot.",
            );
        }
    }

    RegisteredHotkeys {
        show_hide: Mutex::new(show_hide),
        screenshot: Mutex::new(screenshot),
        portrait: Mutex::new(portrait),
    }
}

fn describe(shortcut: Option<&Shortcut>) -> String {
    match shortcut {
        Some(shortcut) => shortcut.to_string(),
        None => "unavailable".to_string(),
    }
}

pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state != ShortcutState::Pressed {
        return;
    }
    let Some(registered) = app.try_state::<RegisteredHotkeys>() else {
        return;
    };
    let is_show_hide = registered
        .show_hide
        .lock()
        .map(|stored| stored.as_ref() == Some(shortcut))
        .unwrap_or(false);
    if is_show_hide {
        windowing::toggle(app);
        return;
    }
    let is_screenshot = registered
        .screenshot
        .lock()
        .map(|stored| stored.as_ref() == Some(shortcut))
        .unwrap_or(false);
    if is_screenshot {
        windowing::screenshot_to_clipboard(app);
        return;
    }
    let is_portrait = registered
        .portrait
        .lock()
        .map(|stored| stored.as_ref() == Some(shortcut))
        .unwrap_or(false);
    if is_portrait {
        windowing::toggle_portrait(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_candidate_wins_when_free() {
        assert_eq!(pick(SHOW_HIDE_CANDIDATES, |_| false), Some("Ctrl+Alt+R"));
        assert_eq!(pick(SCREENSHOT_CANDIDATES, |_| false), Some("Ctrl+Alt+S"));
        assert_eq!(pick(PORTRAIT_CANDIDATES, |_| false), Some("Ctrl+Alt+P"));
    }

    #[test]
    fn fallbacks_are_tried_in_documented_order() {
        assert_eq!(
            pick(SHOW_HIDE_CANDIDATES, |candidate| candidate == "Ctrl+Alt+R"),
            Some("Ctrl+Shift+R")
        );
        assert_eq!(
            pick(SHOW_HIDE_CANDIDATES, |candidate| candidate == "Ctrl+Alt+R"
                || candidate == "Ctrl+Shift+R"),
            Some("Ctrl+Alt+Space")
        );
        assert_eq!(
            pick(SCREENSHOT_CANDIDATES, |candidate| candidate == "Ctrl+Alt+S"),
            Some("Ctrl+Shift+S")
        );
    }

    #[test]
    fn no_candidate_leaves_the_hotkey_unregistered() {
        assert_eq!(pick(SHOW_HIDE_CANDIDATES, |_| true), None);
        assert_eq!(pick(&[], |_| false), None);
    }
}
