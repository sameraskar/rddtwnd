//! Recent first URL mapping.
//!
//! Recent first uses Reddit's own New sorting by rewriting the URL, never by
//! reordering posts in the page. The mapping is a pure function so every rule
//! is unit tested. The same rules run in the injected skin (`recentUrl`) for
//! in-app History API navigation; this copy drives the WebView2 navigation
//! hook, which catches full page navigations before the page loads.

use tauri::Url;

/// Hosts that serve the Reddit web app. Login and account subdomains are left
/// alone.
pub const FEED_HOSTS: &[&str] = &[
    "reddit.com",
    "www.reddit.com",
    "old.reddit.com",
    "new.reddit.com",
    "m.reddit.com",
    "np.reddit.com",
];

/// First path segments that are never feeds.
const SKIP_FIRST: &[&str] = &[
    "user", "u", "profile", "settings", "prefs", "message", "messages", "submit", "account",
    "login", "register", "chat", "mod",
];

fn feed_host(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    FEED_HOSTS.contains(&host.as_str())
}

/// Returns the New sorted URL when `input` is a feed or search page that
/// should be redirected, and `None` for everything else. `None` is also the
/// answer for an already mapped URL, which keeps the mapping loop free.
pub fn recent_url(input: &str, enabled: bool) -> Option<String> {
    if !enabled {
        return None;
    }
    let mut url = Url::parse(input).ok()?;
    if !matches!(url.scheme(), "https" | "http") {
        return None;
    }
    if !url.host_str().map(feed_host).unwrap_or(false) {
        return None;
    }
    if url
        .query_pairs()
        .any(|(key, _)| key.eq_ignore_ascii_case("sort"))
    {
        return None;
    }
    let segments: Vec<String> = url
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .map(str::to_string)
        .collect();
    let lower: Vec<String> = segments
        .iter()
        .map(|segment| segment.to_ascii_lowercase())
        .collect();
    if lower
        .iter()
        .any(|segment| segment == "comments" || segment == "wiki")
    {
        return None;
    }

    // Custom feeds: /user/<name>/m/<feed>, /r/<name>/m/<feed> and /m/<feed>.
    let custom_feed =
        (lower.len() == 4 && matches!(lower[0].as_str(), "r" | "user" | "u") && lower[2] == "m")
            || (lower.len() == 2 && lower[0] == "m");
    if custom_feed {
        let path = format!("{}/new/", url.path().trim_end_matches('/'));
        url.set_path(&path);
        let mapped = url.to_string();
        return if mapped == input { None } else { Some(mapped) };
    }

    if let Some(first) = lower.first() {
        if SKIP_FIRST.contains(&first.as_str()) {
            return None;
        }
    }

    if lower.is_empty() {
        url.set_path("/new/");
        return Some(url.to_string());
    }

    if lower.last().map(String::as_str) == Some("search") {
        let pairs: Vec<(String, String)> = url
            .query_pairs()
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect();
        url.set_query(None);
        {
            let mut query = url.query_pairs_mut();
            for (key, value) in pairs {
                query.append_pair(&key, &value);
            }
            query.append_pair("sort", "new");
        }
        return Some(url.to_string());
    }

    if lower.len() == 2 && lower[0] == "r" {
        let name = &segments[1];
        url.set_path(&format!("/r/{name}/new/"));
        return Some(url.to_string());
    }

    None
}

/// The plain subreddit feed a URL points at, as a normalised key, or `None`
/// for home, search, posts and every other route. Used to look up the
/// per-subreddit sort memory before recent first rewrites a navigation.
pub fn subreddit_feed(input: &str) -> Option<String> {
    let url = Url::parse(input).ok()?;
    if !matches!(url.scheme(), "https" | "http") {
        return None;
    }
    if !url.host_str().map(feed_host).unwrap_or(false) {
        return None;
    }
    if url
        .query_pairs()
        .any(|(key, _)| key.eq_ignore_ascii_case("sort"))
    {
        return None;
    }
    let path = url.path_segments()?;
    let segments: Vec<&str> = path.filter(|segment| !segment.is_empty()).collect();
    if segments.len() != 2 || !segments[0].eq_ignore_ascii_case("r") {
        return None;
    }
    crate::config::subreddit_key(segments[1])
}

/// Recent first after applying a remembered per-subreddit sort. `Stock` never
/// rewrites, `New` rewrites even when the global toggle is off, and `None`
/// keeps the global toggle.
pub fn recent_url_with_sort(
    input: &str,
    recent_first: bool,
    subreddit_sort: Option<crate::config::FeedSort>,
) -> Option<String> {
    match subreddit_sort {
        Some(crate::config::FeedSort::Stock) => None,
        Some(crate::config::FeedSort::New) => recent_url(input, true),
        None => recent_url(input, recent_first),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(input: &str) -> Option<String> {
        recent_url(input, true)
    }

    #[test]
    fn home_goes_to_new() {
        assert_eq!(
            map("https://www.reddit.com/").as_deref(),
            Some("https://www.reddit.com/new/")
        );
        assert_eq!(
            map("https://www.reddit.com").as_deref(),
            Some("https://www.reddit.com/new/")
        );
        assert_eq!(
            map("https://reddit.com/").as_deref(),
            Some("https://reddit.com/new/")
        );
    }

    #[test]
    fn a_subreddit_goes_to_its_new_feed() {
        assert_eq!(
            map("https://www.reddit.com/r/rust/").as_deref(),
            Some("https://www.reddit.com/r/rust/new/")
        );
        assert_eq!(
            map("https://www.reddit.com/r/rust").as_deref(),
            Some("https://www.reddit.com/r/rust/new/")
        );
        assert_eq!(
            map("https://old.reddit.com/r/AskReddit").as_deref(),
            Some("https://old.reddit.com/r/AskReddit/new/")
        );
    }

    #[test]
    fn popular_all_and_combined_feeds_go_to_new() {
        assert_eq!(
            map("https://www.reddit.com/r/popular/").as_deref(),
            Some("https://www.reddit.com/r/popular/new/")
        );
        assert_eq!(
            map("https://www.reddit.com/r/all/").as_deref(),
            Some("https://www.reddit.com/r/all/new/")
        );
        assert_eq!(
            map("https://www.reddit.com/r/rust+python+go/").as_deref(),
            Some("https://www.reddit.com/r/rust+python+go/new/")
        );
    }

    #[test]
    fn search_gets_sort_new_and_keeps_other_parameters() {
        assert_eq!(
            map("https://www.reddit.com/search/?q=rust&type=link").as_deref(),
            Some("https://www.reddit.com/search/?q=rust&type=link&sort=new")
        );
        assert_eq!(
            map("https://www.reddit.com/r/rust/search/?q=async&restrict_sr=1&t=week").as_deref(),
            Some("https://www.reddit.com/r/rust/search/?q=async&restrict_sr=1&t=week&sort=new")
        );
        assert_eq!(
            map("https://www.reddit.com/search/").as_deref(),
            Some("https://www.reddit.com/search/?sort=new")
        );
    }

    #[test]
    fn custom_feeds_get_new_appended() {
        assert_eq!(
            map("https://www.reddit.com/user/samer/m/tech/").as_deref(),
            Some("https://www.reddit.com/user/samer/m/tech/new/")
        );
        assert_eq!(
            map("https://www.reddit.com/r/rust/m/reading").as_deref(),
            Some("https://www.reddit.com/r/rust/m/reading/new/")
        );
        assert_eq!(
            map("https://www.reddit.com/m/tech/").as_deref(),
            Some("https://www.reddit.com/m/tech/new/")
        );
    }

    #[test]
    fn post_and_comment_pages_are_never_redirected() {
        assert_eq!(
            map("https://www.reddit.com/r/rust/comments/abc123/title/"),
            None
        );
        assert_eq!(
            map("https://www.reddit.com/r/rust/comments/abc123/new/"),
            None
        );
        assert_eq!(map("https://www.reddit.com/comments/abc123/"), None);
    }

    #[test]
    fn settings_messages_profiles_submit_and_wiki_are_never_redirected() {
        assert_eq!(map("https://www.reddit.com/settings/"), None);
        assert_eq!(map("https://www.reddit.com/settings/profile"), None);
        assert_eq!(map("https://www.reddit.com/message/messages/"), None);
        assert_eq!(map("https://www.reddit.com/message/inbox/"), None);
        assert_eq!(map("https://www.reddit.com/user/samer/"), None);
        assert_eq!(map("https://www.reddit.com/u/samer"), None);
        assert_eq!(map("https://www.reddit.com/submit/"), None);
        assert_eq!(map("https://www.reddit.com/r/rust/wiki/index/"), None);
        assert_eq!(map("https://www.reddit.com/wiki/"), None);
    }

    #[test]
    fn a_url_already_carrying_a_sort_is_left_alone() {
        assert_eq!(map("https://www.reddit.com/r/rust/?sort=hot"), None);
        assert_eq!(map("https://www.reddit.com/r/rust/top/?t=day"), None);
        assert_eq!(
            map("https://www.reddit.com/search/?q=rust&sort=comment"),
            None
        );
        assert_eq!(map("https://www.reddit.com/r/rust/new/"), None);
        assert_eq!(map("https://www.reddit.com/new/"), None);
        assert_eq!(map("https://www.reddit.com/r/rust/hot/"), None);
    }

    #[test]
    fn mapped_urls_do_not_map_again() {
        let inputs = [
            "https://www.reddit.com/",
            "https://www.reddit.com/r/rust/",
            "https://www.reddit.com/search/?q=rust",
            "https://www.reddit.com/user/samer/m/tech/",
            "https://www.reddit.com/r/popular/",
        ];
        for input in inputs {
            let once = map(input).expect("first mapping exists");
            assert_eq!(map(&once), None, "{once} mapped a second time");
        }
    }

    #[test]
    fn the_toggle_off_disables_every_rule() {
        assert_eq!(recent_url("https://www.reddit.com/", false), None);
        assert_eq!(recent_url("https://www.reddit.com/r/rust/", false), None);
        assert_eq!(
            recent_url("https://www.reddit.com/search/?q=rust", false),
            None
        );
    }

    #[test]
    fn only_reddit_feed_hosts_are_mapped() {
        assert_eq!(map("https://example.com/"), None);
        assert_eq!(map("https://example.com/r/rust/"), None);
        assert_eq!(map("https://reddit.com.example.com/r/rust/"), None);
        assert_eq!(map("https://accounts.reddit.com/login"), None);
        assert_eq!(map("https://i.redd.it/abc.png"), None);
        assert_eq!(map("file:///C:/Windows/System32/cmd.exe"), None);
    }

    #[test]
    fn other_subdomains_and_schemes_are_mapped_when_they_are_feeds() {
        assert_eq!(
            map("https://old.reddit.com/").as_deref(),
            Some("https://old.reddit.com/new/")
        );
        assert_eq!(
            map("http://www.reddit.com/r/rust/").as_deref(),
            Some("http://www.reddit.com/r/rust/new/")
        );
    }

    #[test]
    fn query_parameters_on_regular_feeds_are_preserved() {
        assert_eq!(
            map("https://www.reddit.com/r/rust/?rdt=1234").as_deref(),
            Some("https://www.reddit.com/r/rust/new/?rdt=1234")
        );
    }

    #[test]
    fn case_insensitive_paths_are_recognized() {
        assert_eq!(
            map("https://www.reddit.com/R/Rust/").as_deref(),
            Some("https://www.reddit.com/r/Rust/new/")
        );
        assert_eq!(
            map("https://www.reddit.com/r/rust/Search/?q=x").as_deref(),
            Some("https://www.reddit.com/r/rust/Search/?q=x&sort=new")
        );
        assert_eq!(map("https://www.reddit.com/r/rust/comments/1/Title/"), None);
    }

    #[test]
    fn subreddit_feed_names_only_plain_subreddit_feeds() {
        assert_eq!(
            subreddit_feed("https://www.reddit.com/r/Rust/").as_deref(),
            Some("rust")
        );
        assert_eq!(
            subreddit_feed("https://www.reddit.com/r/rust").as_deref(),
            Some("rust")
        );
        assert_eq!(subreddit_feed("https://www.reddit.com/"), None);
        assert_eq!(subreddit_feed("https://www.reddit.com/new/"), None);
        assert_eq!(subreddit_feed("https://www.reddit.com/r/rust/new/"), None);
        assert_eq!(
            subreddit_feed("https://www.reddit.com/r/rust/comments/1/t/"),
            None
        );
        assert_eq!(
            subreddit_feed("https://www.reddit.com/r/rust/search/?q=a"),
            None
        );
        assert_eq!(subreddit_feed("https://example.com/r/rust/"), None);
        assert_eq!(
            subreddit_feed("https://www.reddit.com/r/rust/?sort=hot"),
            None
        );
    }

    #[test]
    fn remembered_sort_overrides_the_global_recent_first_toggle() {
        use crate::config::FeedSort;
        let bare = "https://www.reddit.com/r/rust/";
        let new = Some("https://www.reddit.com/r/rust/new/".to_string());
        assert_eq!(
            recent_url_with_sort(bare, true, Some(FeedSort::Stock)),
            None
        );
        assert_eq!(recent_url_with_sort(bare, false, None), None);
        assert_eq!(recent_url_with_sort(bare, false, Some(FeedSort::New)), new);
        assert_eq!(recent_url_with_sort(bare, true, None), new);
    }
}
