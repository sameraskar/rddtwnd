use tauri::Url;

/// The hosts that are reddit.com itself. Kept separate from the media hosts so
/// the offline page only replaces a failed reddit.com load, never a failed image.
pub const REDDIT_HOSTS: &[&str] = &["reddit.com"];

/// Hosts allowed inside the window. Media hosts carry images and video; every
/// other origin opens in the default browser instead.
pub const ALLOWED_HOSTS: &[&str] = &["reddit.com", "redditstatic.com", "redd.it"];

pub fn is_allowed_host(host: &str) -> bool {
    host_is_in(host, ALLOWED_HOSTS)
}

/// True only for reddit.com itself, however it is prefixed or cased.
pub fn is_reddit_host(host: &str) -> bool {
    host_is_in(host, REDDIT_HOSTS)
}

fn host_is_in(host: &str, hosts: &[&str]) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    hosts
        .iter()
        .any(|allowed| host == *allowed || host.ends_with(&format!(".{allowed}")))
}

pub fn is_allowed(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http")
        && url.host_str().map(is_allowed_host).unwrap_or_default()
}

/// The local page shown when reddit.com cannot load at all. Served by Tauri's
/// asset protocol on Windows, which is http rather than https by default.
pub const OFFLINE_PAGE: &str = "http://tauri.localhost/offline.html";

/// True for our own offline page and nothing else on `tauri.localhost`. The
/// window may load it even though the host is not on the reddit allowlist, so
/// the offline swap is not blocked by our own navigation handler. It is not
/// part of `ALLOWED_HOSTS`, so links on a reddit page to that host still go to
/// the browser.
pub fn is_offline_page(url: &Url) -> bool {
    let Ok(page) = OFFLINE_PAGE.parse::<Url>() else {
        return false;
    };
    let same_scheme = url.scheme() == page.scheme();
    let same_host = url.host_str() == page.host_str();
    same_scheme && same_host && url.path() == page.path()
}

/// What the window may navigate to: reddit and its media hosts, or our own
/// offline page.
pub fn is_permitted(url: &Url) -> bool {
    is_allowed(url) || is_offline_page(url)
}

/// Internal action requests sent by the injected skin through a hidden frame.
/// The navigation is always cancelled in Rust; the page only names the action
/// and Rust decides what it does. Only these three benign UI actions exist.
pub const ACTION_HOST: &str = "action.rddtwnd.invalid";

pub fn action_from_url(url: &Url) -> Option<&'static str> {
    if url.scheme() != "https" || url.host_str() != Some(ACTION_HOST) {
        return None;
    }
    match url.path() {
        "/portrait" => Some("portrait"),
        "/recent-first" => Some("recent-first"),
        "/settings" => Some("settings"),
        _ => None,
    }
}

/// Scheme, host and path for the navigation log. The query, the fragment and
/// any user info are never included, so nothing typed or signed ends up in the
/// log file.
pub fn log_label(url: &Url) -> String {
    match url.host_str() {
        Some(host) => format!("{}://{}{}", url.scheme(), host, url.path()),
        None => url.scheme().to_string(),
    }
}

/// Scheme and host only. Never the path, never the query, never anything typed.
pub fn origin_label(url: &Url) -> String {
    match (url.scheme(), url.host_str()) {
        (scheme, Some(host)) => format!("{scheme}://{host}"),
        (scheme, None) => scheme.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(value: &str) -> Url {
        value.parse().expect("valid url")
    }

    #[test]
    fn reddit_hosts_are_allowed() {
        assert!(is_allowed(&parse("https://www.reddit.com")));
        assert!(is_allowed(&parse("https://www.reddit.com/r/rust/")));
        assert!(is_allowed(&parse("https://old.reddit.com/r/rust")));
        assert!(is_allowed(&parse("https://accounts.reddit.com/login")));
        assert!(is_allowed(&parse("http://reddit.com")));
        assert!(is_allowed(&parse("https://www.reddit.com.")));
        assert!(is_allowed(&parse("https://WWW.REDDIT.COM/")));
    }

    #[test]
    fn media_hosts_are_allowed() {
        assert!(is_allowed(&parse(
            "https://preview.redd.it/abc123.jpg?width=640"
        )));
        assert!(is_allowed(&parse("https://i.redd.it/abc123.png")));
        assert!(is_allowed(&parse(
            "https://www.redditstatic.com/desktop/logo.svg"
        )));
    }

    #[test]
    fn lookalike_hosts_are_blocked() {
        assert!(!is_allowed(&parse("https://reddit.com.example.com")));
        assert!(!is_allowed(&parse("https://notreddit.com")));
        assert!(!is_allowed(&parse("https://reddit.co")));
        assert!(!is_allowed(&parse("https://example.com/reddit.com")));
        assert!(!is_allowed(&parse(
            "https://www.reddit.com.attacker.net/login"
        )));
        assert!(!is_allowed(&parse("https://redd.it.example.com")));
        assert!(!is_allowed(&parse("https://notredditstatic.com")));
        assert!(!is_allowed(&parse("https://reddit-static.com")));
        assert!(!is_allowed(&parse("https://evilredd.it")));
        assert!(!is_allowed(&parse("https://reddit.com@evil.example")));
    }

    #[test]
    fn sign_in_partners_stay_outside_the_window() {
        assert!(!is_allowed(&parse("https://www.facebook.com")));
        assert!(!is_allowed(&parse("https://accounts.google.com")));
        assert!(!is_allowed(&parse("https://appleid.apple.com")));
    }

    #[test]
    fn non_web_schemes_are_blocked() {
        assert!(!is_allowed(&parse("file:///C:/Windows/System32/cmd.exe")));
        assert!(!is_allowed(&parse("ms-settings:privacy")));
    }

    #[test]
    fn logged_origin_never_contains_a_path_or_query() {
        let url = parse("https://accounts.example.com/signin?email=samer%40example.com");
        assert_eq!(origin_label(&url), "https://accounts.example.com");
        let url = parse("https://www.reddit.com/r/rust?draft=secret");
        assert_eq!(origin_label(&url), "https://www.reddit.com");
    }

    #[test]
    fn the_navigation_log_keeps_host_and_path_and_drops_everything_else() {
        let url = parse("https://user:secret@www.reddit.com/login/?dest=%2F&token=abc#frag");
        assert_eq!(log_label(&url), "https://www.reddit.com/login/");
        let url = parse("https://www.reddit.com/r/rust/new/?sort=new");
        assert_eq!(log_label(&url), "https://www.reddit.com/r/rust/new/");
        let url = parse("about:blank");
        assert_eq!(log_label(&url), "about");
        let label = log_label(&parse("https://accounts.reddit.com/login?password=hunter2"));
        assert!(!label.contains("hunter2") && !label.contains('?'));
    }

    #[test]
    fn the_login_and_media_hosts_stay_inside_the_window() {
        assert!(is_allowed(&parse("https://www.reddit.com/login/")));
        assert!(is_allowed(&parse("https://accounts.reddit.com/login")));
        assert!(is_allowed(&parse("https://www.reddit.com/account/login")));
        assert!(is_allowed(&parse("https://old.reddit.com/login")));
        assert!(is_allowed(&parse(
            "https://www.redditstatic.com/shreddit/app.js"
        )));
    }

    #[test]
    fn the_offline_page_is_permitted_but_not_allowlisted() {
        let offline = parse(OFFLINE_PAGE);
        assert!(is_offline_page(&offline));
        assert!(is_permitted(&offline));
        assert!(!is_allowed(&offline));
        let retry = parse("http://tauri.localhost/offline.html?retry=1");
        assert!(is_permitted(&retry));
    }

    #[test]
    fn only_the_offline_page_is_permitted_on_the_local_host() {
        let settings = parse("http://tauri.localhost/settings.html");
        let secure = parse("https://tauri.localhost/offline.html");
        let lookalike = parse("http://tauri.localhost.example.com/offline.html");
        let elsewhere = parse("http://example.com/offline.html");
        assert!(!is_permitted(&settings));
        assert!(!is_permitted(&parse("http://tauri.localhost/")));
        assert!(!is_permitted(&secure));
        assert!(!is_permitted(&lookalike));
        assert!(!is_permitted(&elsewhere));
        assert!(is_permitted(&parse("https://www.reddit.com/login/")));
    }

    #[test]
    fn only_reddit_itself_gets_the_offline_page() {
        assert!(is_reddit_host("www.reddit.com"));
        assert!(is_reddit_host("reddit.com"));
        assert!(is_reddit_host("WWW.REDDIT.COM."));
        assert!(!is_reddit_host("redditstatic.com"));
        assert!(!is_reddit_host("i.redd.it"));
        assert!(!is_reddit_host("reddit.com.example.com"));
    }

    #[test]
    fn page_actions_are_named_and_never_allowlisted() {
        let portrait = parse("https://action.rddtwnd.invalid/portrait");
        let recent = parse("https://action.rddtwnd.invalid/recent-first");
        let settings = parse("https://action.rddtwnd.invalid/settings");
        assert_eq!(action_from_url(&portrait), Some("portrait"));
        assert_eq!(action_from_url(&recent), Some("recent-first"));
        assert_eq!(action_from_url(&settings), Some("settings"));
        assert!(!is_allowed(&portrait));
        assert!(!is_allowed(&recent));
    }

    #[test]
    fn unknown_or_spoofed_actions_are_ignored() {
        assert_eq!(
            action_from_url(&parse("https://action.rddtwnd.invalid/quit")),
            None
        );
        assert_eq!(
            action_from_url(&parse("http://action.rddtwnd.invalid/portrait")),
            None
        );
        assert_eq!(
            action_from_url(&parse(
                "https://action.rddtwnd.invalid.example.com/portrait"
            )),
            None
        );
        assert_eq!(
            action_from_url(&parse("https://www.reddit.com/portrait")),
            None
        );
        assert_eq!(
            action_from_url(&parse("https://action.rddtwnd.invalid/portrait?x=1")),
            Some("portrait")
        );
    }
}
