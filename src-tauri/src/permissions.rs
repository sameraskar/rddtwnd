use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
    COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ, COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
    COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
    COREWEBVIEW2_PERMISSION_STATE, COREWEBVIEW2_PERMISSION_STATE_DENY,
};
use webview2_com::PermissionRequestedEventHandler;

use crate::navigation::origin_label;
use crate::webview_hooks::read_wide;

/// Windows reports every WebView2 permission request here, and the decision is
/// made in Rust. The page never gets a native API to ask through.
pub fn install(window: &WebviewWindow) {
    let result = window.with_webview(|platform| {
        let controller = platform.controller();
        let core = match unsafe { controller.CoreWebView2() } {
            Ok(core) => core,
            Err(error) => {
                log::warn!("permission handler not installed, no core webview: {error}");
                return;
            }
        };

        let handler = PermissionRequestedEventHandler::create(Box::new(|_sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND(0);
            let kind_ok = unsafe { args.PermissionKind(&mut kind) }.is_ok();
            let text = read_wide(|uri| unsafe { args.Uri(uri) }).unwrap_or_default();
            if !kind_ok {
                return Ok(());
            }
            let url: tauri::Url = match text.parse() {
                Ok(url) => url,
                Err(_) => return Ok(()),
            };
            if let Some(state) = decide(kind, &url) {
                if let Err(error) = unsafe { args.SetState(state) } {
                    log::warn!("could not answer the permission request: {error}");
                }
            }
            Ok(())
        }));

        let mut token = 0i64;
        match unsafe { core.add_PermissionRequested(&handler, &mut token) } {
            Ok(()) => log::info!("permission handler installed"),
            Err(error) => log::warn!("could not install the permission handler: {error}"),
        }
    });

    if let Err(error) = result {
        log::warn!("could not reach the webview for permissions: {error}");
    }
}

/// Nothing is granted silently. Microphone, camera, notifications, geolocation
/// and clipboard reads are denied for every origin, reddit.com included.
/// Anything else is left at the WebView2 default, which asks the user.
fn decide(
    kind: COREWEBVIEW2_PERMISSION_KIND,
    url: &tauri::Url,
) -> Option<COREWEBVIEW2_PERMISSION_STATE> {
    let kind_value = kind.0;
    let denied = kind_value == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE.0
        || kind_value == COREWEBVIEW2_PERMISSION_KIND_CAMERA.0
        || kind_value == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS.0
        || kind_value == COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION.0
        || kind_value == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ.0;

    if !denied {
        log::info!(
            "permission request kind={} origin={} left at default",
            kind.0,
            origin_label(url)
        );
        return None;
    }

    log::info!(
        "permission request kind={} origin={} answered with state={}",
        kind.0,
        origin_label(url),
        COREWEBVIEW2_PERMISSION_STATE_DENY.0
    );
    Some(COREWEBVIEW2_PERMISSION_STATE_DENY)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(kind: COREWEBVIEW2_PERMISSION_KIND, url: &tauri::Url) -> Option<i32> {
        decide(kind, url).map(|state| state.0)
    }

    fn denied_kinds() -> [COREWEBVIEW2_PERMISSION_KIND; 5] {
        [
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
            COREWEBVIEW2_PERMISSION_KIND_CAMERA,
            COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
            COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
            COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ,
        ]
    }

    #[test]
    fn microphone_and_camera_are_denied_even_on_reddit() {
        let reddit: tauri::Url = "https://www.reddit.com/r/rust".parse().expect("reddit url");
        for kind in [
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
            COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        ] {
            assert_eq!(
                state(kind, &reddit),
                Some(COREWEBVIEW2_PERMISSION_STATE_DENY.0)
            );
        }
    }

    #[test]
    fn nothing_is_granted_silently_on_any_host() {
        let hosts = [
            "https://www.reddit.com/",
            "https://i.redd.it/abc.png",
            "https://www.redditstatic.com/",
            "https://accounts.example.com/",
        ];
        for host in hosts {
            let url: tauri::Url = host.parse().expect("url");
            for kind in denied_kinds() {
                assert_eq!(
                    state(kind, &url),
                    Some(COREWEBVIEW2_PERMISSION_STATE_DENY.0),
                    "{host} kind {}",
                    kind.0
                );
            }
        }
    }

    #[test]
    fn unknown_kinds_are_left_to_the_webview_default() {
        let reddit: tauri::Url = "https://www.reddit.com/".parse().expect("reddit url");
        // 0 is COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION in the Windows SDK.
        assert_eq!(state(COREWEBVIEW2_PERMISSION_KIND(0), &reddit), None);
    }
}
