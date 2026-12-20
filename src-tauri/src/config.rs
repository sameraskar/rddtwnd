use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

pub const MIN_THRESHOLD_MINUTES: u32 = 1;
pub const MAX_THRESHOLD_MINUTES: u32 = 1440;
pub const DEFAULT_THRESHOLD_MINUTES: u32 = 30;

/// Page zoom. The tray menu and the in-window Ctrl keys move through
/// `crate::zoom::STEPS`, which this range has to keep inside.
pub const MIN_ZOOM_FACTOR: f64 = 0.5;
pub const MAX_ZOOM_FACTOR: f64 = 3.0;
pub const DEFAULT_ZOOM_FACTOR: f64 = 1.0;

pub const MIN_WINDOW_WIDTH: u32 = 900;
pub const MIN_WINDOW_HEIGHT: u32 = 600;
pub const DEFAULT_WINDOW_WIDTH: u32 = 1400;
pub const DEFAULT_WINDOW_HEIGHT: u32 = 900;

/// Portrait mode: a narrow phone shaped window docked to the right edge of
/// the work area. These are logical pixels, the same units as `WindowState`.
pub const PORTRAIT_WIDTH: u32 = 460;
pub const PORTRAIT_HEIGHT: u32 = 920;
pub const MIN_PORTRAIT_WIDTH: u32 = 360;
pub const MIN_PORTRAIT_HEIGHT: u32 = 480;

/// Skin font scales. One value multiplies the title size, the other the
/// comment size. The range keeps both readable without breaking the layout.
pub const MIN_FONT_SCALE: f64 = 0.8;
pub const MAX_FONT_SCALE: f64 = 1.6;
pub const DEFAULT_FONT_SCALE: f64 = 1.0;

/// Accent colour used until the user picks another.
pub const DEFAULT_ACCENT: &str = "#ff4500";

/// Read post ids kept in the config. The oldest are dropped first.
pub const MAX_READ_POSTS: usize = 500;

/// Longest filter list kept per kind (keywords, subreddits, domains, authors,
/// flairs).
pub const MAX_FILTER_ENTRIES: usize = 200;

/// Longest single filter entry or favourite subreddit kept.
pub const MAX_ENTRY_CHARS: usize = 80;

/// Longest single read post id kept.
pub const MAX_POST_ID_CHARS: usize = 64;

/// Subreddit memory entries kept before the map stops growing.
pub const MAX_SUBREDDIT_PREFS: usize = 200;

/// Everything RddtWnd remembers between runs. Written as one hand editable JSON file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub window: WindowState,
    pub hidden_threshold_minutes: u32,
    pub gpu_acceleration: bool,
    pub keep_ready: bool,
    pub start_with_windows: bool,
    pub first_hide_notice_shown: bool,
    /// Show the small completion dialog when a download finishes. On by
    /// default: Windows can refuse a toast, and this dialog cannot be refused.
    pub download_complete_dialog: bool,
    /// Page zoom as a factor, not a percentage. 1.0 is the page as reddit.com
    /// draws it. Kept across destroy and recreate, and across restarts.
    pub zoom_factor: f64,
    /// Automatic update checks. On by default; the tray can turn them off.
    pub update_check_enabled: bool,
    /// UTC timestamp of the last successful check, set by the shell.
    pub last_update_check: Option<String>,
    /// UTC timestamp of the last failed automatic check. It holds the next
    /// automatic try back for six hours and clears on the next success.
    pub last_update_failure: Option<String>,
    /// Version the user answered Later on. Manual checks still show it.
    pub dismissed_version: Option<String>,
    /// UTC timestamp of that Later answer.
    pub dismissed_at: Option<String>,
    /// The card skin and everything it draws.
    pub skin: SkinSettings,
    /// Post ids already read, newest last. Capped at `MAX_READ_POSTS`.
    pub read_post_ids: Vec<String>,
    /// Portrait mode state. The desktop geometry stays in `window` while
    /// portrait is active, so leaving portrait restores it exactly.
    pub portrait: PortraitSettings,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PortraitSettings {
    pub active: bool,
    pub always_on_top: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WindowState {
    pub width: u32,
    pub height: u32,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub maximized: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: DEFAULT_WINDOW_WIDTH,
            height: DEFAULT_WINDOW_HEIGHT,
            x: None,
            y: None,
            maximized: false,
        }
    }
}

impl Default for Config {
    fn default() -> Self {
        Self {
            window: WindowState::default(),
            hidden_threshold_minutes: DEFAULT_THRESHOLD_MINUTES,
            gpu_acceleration: true,
            keep_ready: false,
            start_with_windows: false,
            first_hide_notice_shown: false,
            download_complete_dialog: true,
            zoom_factor: DEFAULT_ZOOM_FACTOR,
            update_check_enabled: true,
            last_update_check: None,
            last_update_failure: None,
            dismissed_version: None,
            dismissed_at: None,
            skin: SkinSettings::default(),
            read_post_ids: Vec::new(),
            portrait: PortraitSettings::default(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    /// Follow Reddit's own light or dark appearance.
    Follow,
    Light,
    #[default]
    Night,
    Oled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ViewType {
    List,
    SmallCard,
    #[default]
    LargeCardFixed,
    LargeCardFull,
    Gallery,
    Cards2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThumbnailSide {
    Left,
    #[default]
    Right,
}

/// Feed order. `New` is recent first and the default the owner asked for.
/// `Stock` leaves Reddit's own sort alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeedSort {
    #[default]
    New,
    Stock,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaOpen {
    #[default]
    InApp,
    Browser,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardButton {
    Vote,
    Comments,
    Share,
    Save,
    MarkRead,
    Overflow,
}

/// The buttons a card shows, in the order the action row draws them.
pub const ALL_CARD_BUTTONS: [CardButton; 6] = [
    CardButton::Vote,
    CardButton::Comments,
    CardButton::Share,
    CardButton::Save,
    CardButton::MarkRead,
    CardButton::Overflow,
];

/// Per subreddit memory: the view and sort the user last chose there. A missing
/// value falls back to the global setting.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SubredditMemory {
    pub view: Option<ViewType>,
    pub sort: Option<FeedSort>,
}

/// Posts hidden from the feed when a field matches. Matching is done by the
/// skin: subreddit and author names match whole (case-insensitive, an optional
/// `r/` or `u/` prefix is ignored), domains match the host or its subdomains,
/// keywords and flairs match a case-insensitive substring of the title or the
/// flair text.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Filters {
    pub keywords: Vec<String>,
    pub subreddits: Vec<String>,
    pub domains: Vec<String>,
    pub authors: Vec<String>,
    pub flairs: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct InlineMedia {
    pub images: MediaOpen,
    pub gifs: MediaOpen,
    pub videos: MediaOpen,
    pub youtube: MediaOpen,
}

impl Default for InlineMedia {
    fn default() -> Self {
        Self {
            images: MediaOpen::InApp,
            gifs: MediaOpen::InApp,
            videos: MediaOpen::InApp,
            youtube: MediaOpen::InApp,
        }
    }
}

/// Everything the skin draws. One JSON object is pushed to the page at start
/// and on every change, so the page and the config never drift apart.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SkinSettings {
    /// Off returns reddit.com to its stock appearance.
    pub enabled: bool,
    pub theme: Theme,
    /// Hex colour `#rrggbb`. Anything else falls back to `DEFAULT_ACCENT`.
    pub accent: String,
    pub title_scale: f64,
    pub comment_scale: f64,
    pub view: ViewType,
    pub thumbnail_side: ThumbnailSide,
    pub left_handed: bool,
    pub feed_sort: FeedSort,
    /// Rewrite feeds and searches to Reddit's own New sorting by URL.
    pub recent_first: bool,
    /// Keyed by lower-case subreddit name without the `r/` prefix.
    pub subreddit_prefs: BTreeMap<String, SubredditMemory>,
    pub autoplay_videos: bool,
    pub autoplay_gifs: bool,
    pub mute_autoplay: bool,
    pub hide_read_posts: bool,
    pub nsfw_blur: bool,
    pub hide_promoted: bool,
    pub hide_rail_clutter: bool,
    pub hide_recommended: bool,
    pub filters: Filters,
    pub card_buttons: Vec<CardButton>,
    pub inline_media: InlineMedia,
    /// Subreddits pinned at the top of the quick switcher.
    pub favourite_subreddits: Vec<String>,
}

impl<'de> Deserialize<'de> for SkinSettings {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = serde_json::Value::deserialize(deserializer)?;
        Ok(Self::from_value(value))
    }
}

fn take_field<T: DeserializeOwned>(
    object: &serde_json::Map<String, serde_json::Value>,
    name: &str,
    target: &mut T,
) {
    let Some(raw) = object.get(name) else {
        return;
    };
    if let Ok(parsed) = serde_json::from_value(raw.clone()) {
        *target = parsed;
    }
}

impl SkinSettings {
    fn from_value(value: serde_json::Value) -> Self {
        let mut skin = SkinSettings::default();
        let Some(object) = value.as_object() else {
            return skin;
        };
        take_field(object, "enabled", &mut skin.enabled);
        take_field(object, "theme", &mut skin.theme);
        take_field(object, "accent", &mut skin.accent);
        take_field(object, "title_scale", &mut skin.title_scale);
        take_field(object, "comment_scale", &mut skin.comment_scale);
        take_field(object, "view", &mut skin.view);
        take_field(object, "thumbnail_side", &mut skin.thumbnail_side);
        take_field(object, "left_handed", &mut skin.left_handed);
        take_field(object, "feed_sort", &mut skin.feed_sort);
        take_field(object, "recent_first", &mut skin.recent_first);
        take_field(object, "subreddit_prefs", &mut skin.subreddit_prefs);
        take_field(object, "autoplay_videos", &mut skin.autoplay_videos);
        take_field(object, "autoplay_gifs", &mut skin.autoplay_gifs);
        take_field(object, "mute_autoplay", &mut skin.mute_autoplay);
        take_field(object, "hide_read_posts", &mut skin.hide_read_posts);
        take_field(object, "nsfw_blur", &mut skin.nsfw_blur);
        take_field(object, "hide_promoted", &mut skin.hide_promoted);
        take_field(object, "hide_rail_clutter", &mut skin.hide_rail_clutter);
        take_field(object, "hide_recommended", &mut skin.hide_recommended);
        take_field(object, "filters", &mut skin.filters);
        take_field(object, "card_buttons", &mut skin.card_buttons);
        take_field(object, "inline_media", &mut skin.inline_media);
        take_field(
            object,
            "favourite_subreddits",
            &mut skin.favourite_subreddits,
        );
        skin
    }
}

impl Default for SkinSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            theme: Theme::Night,
            accent: DEFAULT_ACCENT.to_string(),
            title_scale: DEFAULT_FONT_SCALE,
            comment_scale: DEFAULT_FONT_SCALE,
            view: ViewType::LargeCardFixed,
            thumbnail_side: ThumbnailSide::Right,
            left_handed: false,
            feed_sort: FeedSort::New,
            recent_first: true,
            subreddit_prefs: BTreeMap::new(),
            autoplay_videos: false,
            autoplay_gifs: false,
            mute_autoplay: true,
            hide_read_posts: false,
            nsfw_blur: true,
            hide_promoted: true,
            hide_rail_clutter: true,
            hide_recommended: true,
            filters: Filters::default(),
            card_buttons: ALL_CARD_BUTTONS.to_vec(),
            inline_media: InlineMedia::default(),
            favourite_subreddits: Vec::new(),
        }
    }
}

/// A usable scale or the default. Clamping alone would keep a NaN a NaN.
fn clean_scale(value: f64) -> f64 {
    if value.is_finite() && value > 0.0 {
        value.clamp(MIN_FONT_SCALE, MAX_FONT_SCALE)
    } else {
        DEFAULT_FONT_SCALE
    }
}

/// Trims, drops empties, truncates long entries and removes case-insensitive
/// duplicates while keeping the first spelling.
pub fn clean_entries(entries: &[String], limit: usize) -> Vec<String> {
    let mut cleaned: Vec<String> = Vec::new();
    for entry in entries {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let truncated: String = trimmed.chars().take(MAX_ENTRY_CHARS).collect();
        let key = truncated.to_lowercase();
        if cleaned.iter().any(|seen| seen.to_lowercase() == key) {
            continue;
        }
        cleaned.push(truncated);
        if cleaned.len() >= limit {
            break;
        }
    }
    cleaned
}

/// Normalises a subreddit key: lower case, no `r/` prefix, no slashes or
/// spaces. Returns `None` for an empty result.
pub fn subreddit_key(name: &str) -> Option<String> {
    let lower = name.trim().to_lowercase();
    let trimmed = lower.trim().trim_start_matches('/');
    let bare = trimmed
        .strip_prefix("r/")
        .unwrap_or(trimmed)
        .trim_matches('/');
    if bare.is_empty() {
        return None;
    }
    let cleaned: String = bare
        .chars()
        .filter(|character| !character.is_whitespace() && *character != '/')
        .take(MAX_ENTRY_CHARS)
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// True for `#` plus six hex digits.
pub fn is_accent(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|byte| byte.is_ascii_hexdigit())
}

impl Filters {
    pub fn sanitize(&mut self) {
        self.keywords = clean_entries(&self.keywords, MAX_FILTER_ENTRIES);
        self.subreddits = clean_subreddits(&self.subreddits);
        let domains: Vec<String> = self
            .domains
            .iter()
            .map(|domain| clean_domain(domain.trim()))
            .collect();
        self.domains = clean_entries(&domains, MAX_FILTER_ENTRIES);
        self.authors = clean_authors(&self.authors);
        self.flairs = clean_entries(&self.flairs, MAX_FILTER_ENTRIES);
    }
}

/// A filter domain in the one spelling the skin compares against: lower case,
/// no leading wildcard or dot.
fn clean_domain(entry: &str) -> String {
    entry
        .trim_start_matches('*')
        .trim_start_matches('.')
        .to_lowercase()
}

fn clean_subreddits(entries: &[String]) -> Vec<String> {
    let mut cleaned: Vec<String> = Vec::new();
    for entry in entries {
        if let Some(key) = subreddit_key(entry) {
            if !cleaned.contains(&key) {
                cleaned.push(key);
                if cleaned.len() >= MAX_FILTER_ENTRIES {
                    break;
                }
            }
        }
    }
    cleaned
}

fn clean_authors(entries: &[String]) -> Vec<String> {
    let mut cleaned: Vec<String> = Vec::new();
    for entry in entries {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_lowercase();
        let bare = lower.strip_prefix("u/").unwrap_or(&lower).trim();
        let truncated: String = bare.chars().take(MAX_ENTRY_CHARS).collect();
        if truncated.is_empty() || cleaned.contains(&truncated) {
            continue;
        }
        cleaned.push(truncated);
        if cleaned.len() >= MAX_FILTER_ENTRIES {
            break;
        }
    }
    cleaned
}

impl SkinSettings {
    pub fn sanitize(&mut self) {
        if !is_accent(&self.accent) {
            self.accent = DEFAULT_ACCENT.to_string();
        }
        self.title_scale = clean_scale(self.title_scale);
        self.comment_scale = clean_scale(self.comment_scale);
        self.filters.sanitize();
        let mut buttons: Vec<CardButton> = Vec::new();
        for button in &self.card_buttons {
            if !buttons.contains(button) {
                buttons.push(*button);
            }
        }
        self.card_buttons = buttons;
        self.favourite_subreddits = clean_subreddits(&self.favourite_subreddits);
        let mut prefs: BTreeMap<String, SubredditMemory> = BTreeMap::new();
        for (name, memory) in &self.subreddit_prefs {
            if let Some(key) = subreddit_key(name) {
                if prefs.len() < MAX_SUBREDDIT_PREFS {
                    prefs.insert(key, memory.clone());
                }
            }
        }
        self.subreddit_prefs = prefs;
    }

    /// Makes room for one more subreddit key when the map is full. The
    /// alphabetically last entry is dropped.
    fn reserve_subreddit_key(&mut self, key: &str) {
        let full = self.subreddit_prefs.len() >= MAX_SUBREDDIT_PREFS;
        if full && !self.subreddit_prefs.contains_key(key) {
            if let Some(last) = self.subreddit_prefs.keys().next_back().cloned() {
                self.subreddit_prefs.remove(&last);
            }
        }
    }

    /// Remembers a view for a subreddit. The map never grows past
    /// `MAX_SUBREDDIT_PREFS`.
    pub fn remember_view(&mut self, subreddit: &str, view: ViewType) {
        let Some(key) = subreddit_key(subreddit) else {
            return;
        };
        self.reserve_subreddit_key(&key);
        self.subreddit_prefs.entry(key).or_default().view = Some(view);
    }

    pub fn remember_sort(&mut self, subreddit: &str, sort: FeedSort) {
        let Some(key) = subreddit_key(subreddit) else {
            return;
        };
        self.reserve_subreddit_key(&key);
        self.subreddit_prefs.entry(key).or_default().sort = Some(sort);
    }
}

impl Config {
    /// Keeps hand edited values inside ranges the app can survive.
    pub fn sanitize(&mut self) {
        self.hidden_threshold_minutes = self
            .hidden_threshold_minutes
            .clamp(MIN_THRESHOLD_MINUTES, MAX_THRESHOLD_MINUTES);
        self.window.width = self.window.width.clamp(MIN_WINDOW_WIDTH, 10_000);
        self.window.height = self.window.height.clamp(MIN_WINDOW_HEIGHT, 10_000);
        // A hand edited file can hold `null`, a string of digits or a division
        // by zero result. Clamping alone would keep a NaN a NaN, so a value
        // that is not a usable number goes back to the default.
        self.zoom_factor = if self.zoom_factor.is_finite() && self.zoom_factor > 0.0 {
            self.zoom_factor.clamp(MIN_ZOOM_FACTOR, MAX_ZOOM_FACTOR)
        } else {
            DEFAULT_ZOOM_FACTOR
        };
        self.skin.sanitize();
        self.read_post_ids = clean_post_ids(&self.read_post_ids);
    }

    /// Adds read post ids, newest at the end, and drops the oldest when the
    /// list is over `MAX_READ_POSTS`.
    pub fn remember_read(&mut self, ids: &[String]) {
        for id in ids {
            let trimmed = id.trim();
            if trimmed.is_empty() {
                continue;
            }
            let key: String = trimmed.chars().take(MAX_POST_ID_CHARS).collect();
            self.read_post_ids.retain(|seen| seen != &key);
            self.read_post_ids.push(key);
        }
        let overflow = self.read_post_ids.len().saturating_sub(MAX_READ_POSTS);
        if overflow > 0 {
            self.read_post_ids.drain(0..overflow);
        }
    }
}

fn clean_post_ids(ids: &[String]) -> Vec<String> {
    let mut cleaned: Vec<String> = Vec::new();
    for id in ids {
        let trimmed = id.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key: String = trimmed.chars().take(MAX_POST_ID_CHARS).collect();
        cleaned.retain(|seen| seen != &key);
        cleaned.push(key);
    }
    let overflow = cleaned.len().saturating_sub(MAX_READ_POSTS);
    if overflow > 0 {
        cleaned.drain(0..overflow);
    }
    cleaned
}

/// Reads the config file. Missing or unreadable file, and any parse error, both
/// fall back to safe defaults so the app always starts.
pub fn load(path: &Path) -> Config {
    let mut config = match fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str::<Config>(&text) {
            Ok(config) => config,
            Err(error) => {
                log::warn!(
                    "config file {} is not valid JSON ({}), using defaults",
                    path.display(),
                    error
                );
                Config::default()
            }
        },
        Err(_) => Config::default(),
    };
    config.sanitize();
    config
}

pub fn save(path: &Path, config: &Config) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let text = serde_json::to_string_pretty(config).map_err(std::io::Error::other)?;
    write_atomically(path, &format!("{text}\n"))
}

/// Writes to a sibling `.tmp` file, flushes it to disk, then renames it over the
/// target. A crash halfway through leaves the previous file intact instead of a
/// truncated one, and a reader never sees half a document.
pub fn write_atomically(path: &Path, contents: &str) -> std::io::Result<()> {
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "config.json".to_string());
    let mut temp = path.to_path_buf();
    temp.set_file_name(format!("{file_name}.tmp"));
    {
        use std::io::Write;
        let mut file = fs::File::create(&temp)?;
        file.write_all(contents.as_bytes())?;
        file.sync_all()?;
    }
    fs::rename(&temp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_config_path(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("rddtwnd-config-test-{name}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir.join("config.json")
    }

    #[test]
    fn an_atomic_write_replaces_the_file_and_leaves_no_temp_file() {
        let path = temp_config_path("atomic");
        write_atomically(&path, "{\"first\":true}").expect("first write");
        write_atomically(&path, "{\"second\":true}").expect("second write");
        assert_eq!(
            fs::read_to_string(&path).expect("read back"),
            "{\"second\":true}"
        );
        let dir = path.parent().expect("parent");
        let leftovers: Vec<String> = fs::read_dir(dir)
            .expect("list the folder")
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "a temp file was left behind: {leftovers:?}"
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn defaults_match_the_documented_values() {
        let config = Config::default();
        assert_eq!(config.hidden_threshold_minutes, 30);
        assert!(config.gpu_acceleration);
        assert!(!config.keep_ready);
        assert!(!config.start_with_windows);
        assert!(!config.first_hide_notice_shown);
        assert!(config.download_complete_dialog);
        assert_eq!(config.zoom_factor, 1.0);
        assert_eq!(config.window.width, 1400);
        assert_eq!(config.window.height, 900);
        assert_eq!(config.window.x, None);
        assert!(!config.window.maximized);
    }

    #[test]
    fn skin_defaults_match_the_owner_setup() {
        let skin = Config::default().skin;
        assert!(skin.enabled);
        assert_eq!(skin.theme, Theme::Night);
        assert_eq!(skin.accent, DEFAULT_ACCENT);
        assert_eq!(skin.title_scale, 1.0);
        assert_eq!(skin.comment_scale, 1.0);
        assert_eq!(skin.view, ViewType::LargeCardFixed);
        assert_eq!(skin.thumbnail_side, ThumbnailSide::Right);
        assert!(!skin.left_handed);
        assert_eq!(skin.feed_sort, FeedSort::New);
        assert!(skin.recent_first);
        assert!(!skin.autoplay_videos);
        assert!(!skin.autoplay_gifs);
        assert!(skin.mute_autoplay);
        assert!(!skin.hide_read_posts);
        assert!(skin.nsfw_blur);
        assert!(skin.hide_promoted);
        assert!(skin.hide_rail_clutter);
        assert!(skin.hide_recommended);
        assert_eq!(skin.card_buttons, ALL_CARD_BUTTONS.to_vec());
        assert_eq!(skin.inline_media.images, MediaOpen::InApp);
        assert_eq!(skin.inline_media.youtube, MediaOpen::InApp);
        assert!(skin.favourite_subreddits.is_empty());
        assert!(skin.subreddit_prefs.is_empty());
        assert!(skin.filters.keywords.is_empty());
        assert!(skin.filters.subreddits.is_empty());
        assert!(skin.filters.domains.is_empty());
        assert!(skin.filters.authors.is_empty());
        assert!(skin.filters.flairs.is_empty());
        assert!(Config::default().read_post_ids.is_empty());
    }

    #[test]
    fn missing_file_gives_defaults() {
        let path = temp_config_path("missing");
        assert_eq!(load(&path), Config::default());
    }

    #[test]
    fn corrupt_file_gives_defaults() {
        let path = temp_config_path("corrupt");
        fs::write(&path, "{ this is not json").expect("write corrupt file");
        assert_eq!(load(&path), Config::default());
    }

    #[test]
    fn partial_file_keeps_written_values_and_defaults_the_rest() {
        let path = temp_config_path("partial");
        fs::write(
            &path,
            r#"{"hidden_threshold_minutes": 5, "keep_ready": true}"#,
        )
        .expect("write partial file");
        let config = load(&path);
        assert_eq!(config.hidden_threshold_minutes, 5);
        assert!(config.keep_ready);
        assert!(config.gpu_acceleration);
        assert!(
            config.download_complete_dialog,
            "a config file written before the option existed must keep the dialog on"
        );
        assert_eq!(config.window.width, 1400);
        assert_eq!(config.skin, SkinSettings::default());
    }

    #[test]
    fn a_config_file_written_before_zoom_existed_stays_at_hundred_percent() {
        let path = temp_config_path("before-zoom");
        fs::write(&path, r#"{"hidden_threshold_minutes": 5}"#).expect("write old file");
        assert_eq!(load(&path).zoom_factor, DEFAULT_ZOOM_FACTOR);
    }

    #[test]
    fn zoom_is_clamped_to_the_supported_range() {
        let path = temp_config_path("zoom-clamp");
        for (written, expected) in [
            ("0.1", MIN_ZOOM_FACTOR),
            ("0.5", MIN_ZOOM_FACTOR),
            ("1.5", 1.5),
            ("2.0", 2.0),
            ("3.0", MAX_ZOOM_FACTOR),
            ("7", MAX_ZOOM_FACTOR),
        ] {
            fs::write(&path, format!(r#"{{"zoom_factor": {written}}}"#)).expect("write zoom file");
            assert_eq!(load(&path).zoom_factor, expected, "written {written}");
        }
        let _ = fs::remove_dir_all(path.parent().expect("parent"));
    }

    #[test]
    fn an_unusable_zoom_value_falls_back_to_the_default() {
        let path = temp_config_path("zoom-nan");
        fs::write(&path, r#"{"zoom_factor": -3}"#).expect("write unusable zoom");
        assert_eq!(load(&path).zoom_factor, DEFAULT_ZOOM_FACTOR);

        let mut config = Config {
            zoom_factor: f64::NAN,
            ..Config::default()
        };
        config.sanitize();
        assert_eq!(config.zoom_factor, DEFAULT_ZOOM_FACTOR);

        let mut config = Config {
            zoom_factor: f64::INFINITY,
            ..Config::default()
        };
        config.sanitize();
        assert_eq!(config.zoom_factor, DEFAULT_ZOOM_FACTOR);
        let _ = fs::remove_dir_all(path.parent().expect("parent"));
    }

    #[test]
    fn zoom_survives_a_save_and_load() {
        let path = temp_config_path("zoom-round-trip");
        save(
            &path,
            &Config {
                zoom_factor: 1.5,
                ..Config::default()
            },
        )
        .expect("save config");
        assert_eq!(load(&path).zoom_factor, 1.5);
        let _ = fs::remove_dir_all(path.parent().expect("parent"));
    }

    #[test]
    fn out_of_range_values_are_clamped() {
        let path = temp_config_path("clamp");
        fs::write(
            &path,
            r#"{"hidden_threshold_minutes": 0, "window": {"width": 10, "height": 99999}}"#,
        )
        .expect("write clamp file");
        let config = load(&path);
        assert_eq!(config.hidden_threshold_minutes, MIN_THRESHOLD_MINUTES);
        assert_eq!(config.window.width, MIN_WINDOW_WIDTH);
        assert_eq!(config.window.height, 10_000);
    }

    #[test]
    fn round_trip_save_and_load() {
        let path = temp_config_path("round-trip");
        let config = Config {
            keep_ready: true,
            download_complete_dialog: false,
            window: WindowState {
                x: Some(-1200),
                y: Some(40),
                maximized: true,
                ..WindowState::default()
            },
            ..Config::default()
        };
        save(&path, &config).expect("save config");
        assert_eq!(load(&path), config);
    }

    #[test]
    fn skin_survives_a_save_and_load() {
        let path = temp_config_path("skin-round-trip");
        let mut config = Config::default();
        config.skin.theme = Theme::Oled;
        config.skin.view = ViewType::Gallery;
        config.skin.accent = "#1abc9c".to_string();
        config.skin.title_scale = 1.2;
        config.skin.thumbnail_side = ThumbnailSide::Left;
        config.skin.left_handed = true;
        config.skin.autoplay_videos = true;
        config.skin.filters.keywords.push("megathread".to_string());
        config.skin.favourite_subreddits.push("rust".to_string());
        config.skin.remember_view("Rust", ViewType::SmallCard);
        config.skin.remember_sort("rust", FeedSort::Stock);
        config.remember_read(&["t3_abc".to_string()]);
        save(&path, &config).expect("save skin config");
        let loaded = load(&path);
        assert_eq!(loaded, config);
        assert_eq!(
            loaded.skin.subreddit_prefs.get("rust"),
            Some(&SubredditMemory {
                view: Some(ViewType::SmallCard),
                sort: Some(FeedSort::Stock),
            })
        );
        let _ = fs::remove_dir_all(path.parent().expect("parent"));
    }

    #[test]
    fn a_skin_block_written_by_hand_is_sanitized_not_reset() {
        let path = temp_config_path("skin-sanitize");
        fs::write(
            &path,
            r##"{
              "skin": {
                "enabled": true,
                "theme": "light",
                "accent": "orange",
                "title_scale": 9,
                "comment_scale": 0,
                "view": "list",
                "thumbnail_side": "left",
                "card_buttons": ["vote", "vote", "mark_read"],
                "filters": {
                  "keywords": ["  spoiler ", "", "SPOILER"],
                  "subreddits": ["r/Rust", "rust", "  ", "r/"],
                  "domains": ["*.Example.COM", "example.com"],
                  "authors": ["u/Alice", "alice"],
                  "flairs": ["News", "news"]
                },
                "favourite_subreddits": ["r/rust", "RUST", "r/"]
              }
            }"##,
        )
        .expect("write skin file");
        let skin = load(&path).skin;
        assert!(skin.enabled);
        assert_eq!(skin.theme, Theme::Light);
        assert_eq!(skin.accent, DEFAULT_ACCENT);
        assert_eq!(skin.title_scale, MAX_FONT_SCALE);
        assert_eq!(skin.comment_scale, DEFAULT_FONT_SCALE);
        assert_eq!(skin.view, ViewType::List);
        assert_eq!(skin.thumbnail_side, ThumbnailSide::Left);
        assert_eq!(
            skin.card_buttons,
            vec![CardButton::Vote, CardButton::MarkRead]
        );
        assert_eq!(skin.filters.keywords, vec!["spoiler"]);
        assert_eq!(skin.filters.subreddits, vec!["rust"]);
        assert_eq!(skin.filters.domains, vec!["example.com"]);
        assert_eq!(skin.filters.authors, vec!["alice"]);
        assert_eq!(skin.filters.flairs, vec!["News"]);
        assert_eq!(skin.favourite_subreddits, vec!["rust"]);
        let _ = fs::remove_dir_all(path.parent().expect("parent"));
    }

    #[test]
    fn a_corrupt_skin_value_falls_back_to_the_default_for_that_field() {
        let path = temp_config_path("skin-fallback");
        fs::write(
            &path,
            r#"{"skin": {"enabled": false, "view": "bird", "theme": "light"}}"#,
        )
        .expect("write bad skin value");
        let config = load(&path);
        assert!(
            !config.skin.enabled,
            "a valid field next to a bad one survives"
        );
        assert_eq!(config.skin.view, ViewType::LargeCardFixed);
        assert_eq!(config.skin.theme, Theme::Light);
    }

    #[test]
    fn font_scales_are_clamped_and_survive_nan() {
        assert_eq!(clean_scale(0.1), MIN_FONT_SCALE);
        assert_eq!(clean_scale(5.0), MAX_FONT_SCALE);
        assert_eq!(clean_scale(1.25), 1.25);
        assert_eq!(clean_scale(f64::NAN), DEFAULT_FONT_SCALE);
        assert_eq!(clean_scale(-1.0), DEFAULT_FONT_SCALE);
    }

    #[test]
    fn accent_accepts_only_six_hex_digits() {
        assert!(is_accent("#ff4500"));
        assert!(is_accent("#AABBCC"));
        assert!(!is_accent("ff4500"));
        assert!(!is_accent("#ff450"));
        assert!(!is_accent("#ff4500ff"));
        assert!(!is_accent("#gggggg"));
        assert!(!is_accent(""));
    }

    #[test]
    fn read_state_is_capped_newest_last_and_oldest_dropped() {
        let mut config = Config::default();
        let ids: Vec<String> = (0..MAX_READ_POSTS + 5)
            .map(|index| format!("t3_{index}"))
            .collect();
        config.remember_read(&ids);
        assert_eq!(config.read_post_ids.len(), MAX_READ_POSTS);
        assert_eq!(config.read_post_ids[0], "t3_5");
        assert_eq!(
            config.read_post_ids[MAX_READ_POSTS - 1],
            format!("t3_{}", MAX_READ_POSTS + 4)
        );
        assert!(config.read_post_ids.contains(&"t3_5".to_string()));
        assert!(!config.read_post_ids.contains(&"t3_0".to_string()));
        config.remember_read(&["t3_5".to_string(), "  ".to_string()]);
        assert_eq!(config.read_post_ids.len(), MAX_READ_POSTS);
        assert_eq!(
            config.read_post_ids[MAX_READ_POSTS - 1],
            "t3_5",
            "re-reading an old id moves it to the newest position without duplicating it"
        );
        assert_eq!(
            config
                .read_post_ids
                .iter()
                .filter(|seen| *seen == "t3_5")
                .count(),
            1
        );
    }

    #[test]
    fn read_ids_loaded_from_file_are_cleaned_and_capped() {
        let path = temp_config_path("read-clean");
        let ids: Vec<String> = (0..MAX_READ_POSTS + 3)
            .map(|index| format!("\"t3_{index}\""))
            .collect();
        fs::write(
            &path,
            format!(r#"{{"read_post_ids": [{}]}}"#, ids.join(", ")),
        )
        .expect("write read ids");
        let config = load(&path);
        assert_eq!(config.read_post_ids.len(), MAX_READ_POSTS);
        assert_eq!(config.read_post_ids[0], "t3_3");
        let _ = fs::remove_dir_all(path.parent().expect("parent"));
    }

    #[test]
    fn subreddit_memory_is_keyed_by_normalised_subreddit() {
        let mut skin = SkinSettings {
            view: ViewType::Gallery,
            ..SkinSettings::default()
        };
        assert!(!skin.subreddit_prefs.contains_key("rust"));
        skin.remember_view("r/Rust", ViewType::List);
        skin.remember_sort("Rust", FeedSort::Stock);
        assert_eq!(
            skin.subreddit_prefs.get("rust"),
            Some(&SubredditMemory {
                view: Some(ViewType::List),
                sort: Some(FeedSort::Stock),
            })
        );
        assert!(!skin.subreddit_prefs.contains_key("golang"));
        assert_eq!(skin.view, ViewType::Gallery);
        assert!(subreddit_key("r/").is_none());
        assert_eq!(subreddit_key(" R/Rust "), Some("rust".to_string()));
    }

    #[test]
    fn subreddit_memory_map_is_capped() {
        let mut skin = SkinSettings::default();
        for index in 0..MAX_SUBREDDIT_PREFS + 20 {
            skin.remember_view(&format!("sub{index:03}"), ViewType::SmallCard);
        }
        assert_eq!(skin.subreddit_prefs.len(), MAX_SUBREDDIT_PREFS);
    }

    #[test]
    fn filter_lists_are_capped() {
        let keywords: Vec<String> = (0..MAX_FILTER_ENTRIES + 10)
            .map(|index| format!("word{index}"))
            .collect();
        let cleaned = clean_entries(&keywords, MAX_FILTER_ENTRIES);
        assert_eq!(cleaned.len(), MAX_FILTER_ENTRIES);
        assert_eq!(cleaned[0], "word0");
        let long = "x".repeat(MAX_ENTRY_CHARS + 30);
        assert_eq!(
            clean_entries(&[long], MAX_FILTER_ENTRIES)[0]
                .chars()
                .count(),
            MAX_ENTRY_CHARS
        );
    }

    #[test]
    fn portrait_defaults_off_and_survives_a_save_and_load() {
        let config = Config::default();
        assert!(!config.portrait.active);
        assert!(!config.portrait.always_on_top);
        let path = temp_config_path("portrait");
        let mut window = Config::default().window;
        window.width = 1500;
        window.height = 950;
        window.x = Some(120);
        window.y = Some(80);
        let portrait = PortraitSettings {
            active: true,
            always_on_top: true,
        };
        let saved = Config {
            window,
            portrait,
            ..Config::default()
        };
        save(&path, &saved).expect("save portrait config");
        let loaded = load(&path);
        assert!(loaded.portrait.active);
        assert!(loaded.portrait.always_on_top);
        assert_eq!(loaded.window.width, 1500);
        assert_eq!(loaded.window.x, Some(120));
        let _ = fs::remove_dir_all(path.parent().expect("parent"));
    }

    #[test]
    fn an_older_config_without_a_portrait_block_still_loads() {
        let path = temp_config_path("portrait-missing");
        fs::write(&path, r#"{"hidden_threshold_minutes": 12}"#).expect("write old config");
        let loaded = load(&path);
        assert_eq!(loaded.hidden_threshold_minutes, 12);
        assert!(!loaded.portrait.active);
        assert!(!loaded.portrait.always_on_top);
        let _ = fs::remove_dir_all(path.parent().expect("parent"));
    }
}
