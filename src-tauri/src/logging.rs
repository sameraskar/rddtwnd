use log::{LevelFilter, Log, Metadata, Record};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

pub const MAX_LOG_BYTES: u64 = 1_000_000;
/// rddtwnd.log plus rddtwnd.1.log through rddtwnd.4.log.
pub const MAX_LOG_FILES: usize = 5;
const LOG_NAME: &str = "rddtwnd.log";

struct Sink {
    file: Option<File>,
    written: u64,
}

struct FileLogger {
    dir: PathBuf,
    sink: Mutex<Sink>,
}

impl FileLogger {
    fn open(&self) -> Sink {
        let path = self.dir.join(LOG_NAME);
        let written = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .ok();
        Sink { file, written }
    }

    fn rotate(&self, sink: &mut Sink) {
        sink.file = None;
        rotate_files(&self.dir);
        *sink = self.open();
    }
}

fn archive_name(index: usize) -> String {
    format!("rddtwnd.{index}.log")
}

/// Rename steps, oldest first. `rddtwnd.log` becomes `rddtwnd.1.log` down to
/// `rddtwnd.{MAX_LOG_FILES - 1}.log`, and the oldest archive is dropped first so
/// exactly `MAX_LOG_FILES` files survive.
pub fn rotation_plan(dir: &Path) -> Vec<(PathBuf, PathBuf)> {
    (1..MAX_LOG_FILES)
        .rev()
        .map(|index| {
            let from = if index == 1 {
                dir.join(LOG_NAME)
            } else {
                dir.join(archive_name(index - 1))
            };
            (from, dir.join(archive_name(index)))
        })
        .collect()
}

fn rotate_files(dir: &Path) {
    let _ = fs::remove_file(dir.join(archive_name(MAX_LOG_FILES - 1)));
    for (from, to) in rotation_plan(dir) {
        let _ = fs::rename(from, to);
    }
    let _ = File::create(dir.join(LOG_NAME));
}

impl Log for FileLogger {
    fn enabled(&self, metadata: &Metadata) -> bool {
        metadata.level() <= log::Level::Info
    }

    fn log(&self, record: &Record) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let line = format!(
            "{} {:<5} {}\n",
            now_utc(),
            record.level().as_str(),
            redact(&record.args().to_string())
        );
        let mut sink = self.sink.lock().expect("log lock");
        if sink.written + line.len() as u64 > MAX_LOG_BYTES {
            self.rotate(&mut sink);
        }
        if let Some(file) = sink.file.as_mut() {
            if file.write_all(line.as_bytes()).is_ok() {
                sink.written += line.len() as u64;
            }
        }
    }

    fn flush(&self) {
        let mut sink = self.sink.lock().expect("log lock");
        if let Some(file) = sink.file.as_mut() {
            let _ = file.flush();
        }
    }
}

/// Installs the one process wide logger. The first call wins; later calls do nothing.
pub fn init(dir: &Path) {
    if LOG_DIR.get().is_some() {
        return;
    }
    let _ = fs::create_dir_all(dir);
    let _ = LOG_DIR.set(dir.to_path_buf());
    let logger = FileLogger {
        dir: dir.to_path_buf(),
        sink: Mutex::new(Sink {
            file: None,
            written: 0,
        }),
    };
    *logger.sink.lock().expect("log lock") = logger.open();
    let logger: &'static FileLogger = Box::leak(Box::new(logger));
    if log::set_logger(logger).is_ok() {
        log::set_max_level(LevelFilter::Info);
    }
}

/// The Tauri identifier. Tauri puts the local data folder at
/// `%LOCALAPPDATA%\<identifier>`, so the log can start before the app exists.
/// A test keeps this equal to `tauri.conf.json`.
pub const IDENTIFIER: &str = "com.samer.rddtwnd";

/// The log folder under a local app data root.
pub fn log_dir_under(local_app_data: &Path) -> PathBuf {
    local_app_data.join(IDENTIFIER).join("logs")
}

/// Starts the log and the panic hook as the first thing `main` does, before
/// the Tauri builder runs. A panic while plugins start or while setup runs
/// then still lands in rddtwnd.log. Falls back to the temp folder when
/// LOCALAPPDATA is missing, so the log never fails to start.
pub fn init_early() {
    let root = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    init(&log_dir_under(&root));
    install_panic_hook();
    log::info!("logging started before the app builder");
}

/// Where the rotating log files live, for the Send log report.
pub fn log_directory() -> Option<PathBuf> {
    LOG_DIR.get().cloned()
}

/// The current UTC time as "YYYY-MM-DD HH:MM:SSZ", same shape as log lines.
pub fn now_iso() -> String {
    now_utc()
}

/// A panic must leave a trace in the same rotating log the user can send in.
/// The hook runs before the default handler prints, so the message and the
/// source location are both captured.
pub fn install_panic_hook() {
    std::panic::set_hook(Box::new(|info| {
        let message = if let Some(text) = info.payload().downcast_ref::<&str>() {
            (*text).to_string()
        } else if let Some(text) = info.payload().downcast_ref::<String>() {
            text.clone()
        } else {
            "non string panic payload".to_string()
        };
        let location = info
            .location()
            .map(|site| format!("{}:{}:{}", site.file(), site.line(), site.column()))
            .unwrap_or_else(|| "unknown location".to_string());
        log::error!("panic at {location}: {message}");
    }));
}

fn now_utc() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    timestamp_utc(seconds)
}

fn timestamp_utc(seconds: u64) -> String {
    let days = (seconds / 86_400) as i64;
    let rest = seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}Z",
        rest / 3600,
        (rest % 3600) / 60,
        rest % 60
    )
}

/// Masks what should never leave the machine in a support log: emails, long
/// tokens, URL query strings and the Windows user name inside a profile path.
/// Skin diagnostics records are rebuilt from an allowlist of counters, flags
/// and tag names, so a record is readable while tokens, cookies and full URLs
/// can never pass through.
pub fn redact(text: &str) -> String {
    if let Some(cleaned) = redact_skin_diagnostics(text) {
        return cleaned;
    }
    let mut out = String::with_capacity(text.len());
    for word in text.split_inclusive(char::is_whitespace) {
        let (body, tail) = match word.char_indices().find(|(_, c)| c.is_whitespace()) {
            Some((index, _)) => (&word[..index], &word[index..]),
            None => (word, ""),
        };
        out.push_str(&redact_word(body));
        out.push_str(tail);
    }
    out
}

const DIAGNOSTIC_COUNTERS: &[&str] = &["posts", "adElementsLeft", "promotedPostsLeft", "declined"];
const DIAGNOSTIC_FLAGS: &[&str] = &["hidePromoted"];
const DIAGNOSTIC_MAPS: &[&str] = &["adTags", "adAttrs", "adSlots", "postTypes", "removed"];
const MEDIA_COUNTERS: &[&str] = &[
    "videos",
    "playing",
    "gifImages",
    "pausedByPolicy",
    "playEvents",
    "blocked",
    "allowed",
    "shadowRoots",
    "gates",
];

fn redact_skin_diagnostics(text: &str) -> Option<String> {
    let rest = text.strip_prefix("skin diagnostics ")?;
    let value: serde_json::Value = serde_json::from_str(rest).ok()?;
    let object = value.as_object()?;
    let mut out = serde_json::Map::new();
    for (key, value) in object {
        let name = key.as_str();
        if DIAGNOSTIC_COUNTERS.contains(&name) {
            if let Some(count) = value.as_u64() {
                out.insert(key.clone(), serde_json::Value::from(count));
            }
            continue;
        }
        if DIAGNOSTIC_FLAGS.contains(&name) {
            if let Some(flag) = value.as_bool() {
                out.insert(key.clone(), serde_json::Value::Bool(flag));
            }
            continue;
        }
        if DIAGNOSTIC_MAPS.contains(&name) {
            if let Some(map) = safe_named_counts(value) {
                out.insert(key.clone(), map);
            }
            continue;
        }
        if name == "path" {
            if let Some(path) = value.as_str().and_then(safe_diagnostic_path) {
                out.insert(key.clone(), serde_json::Value::String(path));
            }
            continue;
        }
        if name == "frame" {
            if let Some(frame) = value
                .as_str()
                .filter(|frame| *frame == "top" || *frame == "sub")
            {
                out.insert(key.clone(), serde_json::Value::String(frame.to_string()));
            }
            continue;
        }
        if name == "media" {
            if let Some(object) = value.as_object() {
                let mut media = serde_json::Map::new();
                for (media_key, media_value) in object {
                    let media_name = media_key.as_str();
                    if MEDIA_COUNTERS.contains(&media_name) {
                        if let Some(count) = media_value.as_u64() {
                            media.insert(media_key.clone(), serde_json::Value::from(count));
                        }
                    } else if media_name == "autoplayVideos" || media_name == "autoplayGifs" {
                        if let Some(flag) = media_value.as_bool() {
                            media.insert(media_key.clone(), serde_json::Value::Bool(flag));
                        }
                    }
                }
                out.insert(key.clone(), serde_json::Value::Object(media));
            }
        }
    }
    Some(format!(
        "skin diagnostics {}",
        serde_json::Value::Object(out)
    ))
}

fn safe_diagnostic_path(value: &str) -> Option<String> {
    if !value.starts_with('/') || value.starts_with("//") {
        return None;
    }
    let path = value.split(['?', '#']).next().unwrap_or("");
    if path.is_empty() || path.len() > 160 {
        return None;
    }
    if !path
        .chars()
        .all(|c| c.is_alphanumeric() || matches!(c, '/' | '_' | '-' | '.' | '~' | '%'))
    {
        return None;
    }
    Some(path.to_string())
}

fn safe_named_counts(value: &serde_json::Value) -> Option<serde_json::Value> {
    let object = value.as_object()?;
    let mut out = serde_json::Map::new();
    for (key, count) in object {
        if !safe_named_count_key(key.as_str()) {
            continue;
        }
        if let Some(count) = count.as_u64() {
            out.insert(key.clone(), serde_json::Value::from(count));
            if out.len() >= 12 {
                break;
            }
        }
    }
    Some(serde_json::Value::Object(out))
}

fn safe_named_count_key(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 48
        && !looks_like_secret(name)
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_'))
}

fn redact_word(word: &str) -> String {
    if word.is_empty() {
        return String::new();
    }
    let mut cleaned = mask_profile(word);
    cleaned = mask_query(&cleaned);
    if looks_like_secret(&cleaned) || looks_like_email(&cleaned) {
        return "[redacted]".to_string();
    }
    cleaned
}

fn mask_profile(word: &str) -> String {
    for marker in ["Users\\", "Users/"] {
        if let Some(index) = word.find(marker) {
            let start = index + marker.len();
            let rest = &word[start..];
            let end = rest
                .find(['\\', '/'])
                .map(|offset| start + offset)
                .unwrap_or(word.len());
            if end > start {
                let mut masked = String::from(&word[..start]);
                masked.push_str("<user>");
                masked.push_str(&word[end..]);
                return masked;
            }
        }
    }
    word.to_string()
}

fn mask_query(word: &str) -> String {
    if let Some(question) = word.find('?') {
        if word[..question].contains("://") {
            let mut masked = String::from(&word[..question]);
            masked.push_str("?[redacted]");
            return masked;
        }
    }
    word.to_string()
}

fn looks_like_email(word: &str) -> bool {
    let trimmed = word.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '@' && c != '.');
    match trimmed.split_once('@') {
        Some((user, host)) => {
            !user.is_empty() && host.contains('.') && !host.starts_with('.') && !host.ends_with('.')
        }
        None => false,
    }
}

fn looks_like_secret(word: &str) -> bool {
    let trimmed = word.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_');
    trimmed.len() >= 24
        && trimmed.chars().any(|c| c.is_ascii_digit())
        && trimmed.chars().any(|c| c.is_ascii_alphabetic())
}

/// Howard Hinnant's days to civil date conversion.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = (z - era * 146_097) as u64;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era as i64 + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let mp = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_early_log_folder_follows_the_tauri_identifier() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        assert_eq!(config["identifier"].as_str(), Some(IDENTIFIER));
        assert_eq!(
            log_dir_under(Path::new("root")),
            Path::new("root").join(IDENTIFIER).join("logs")
        );
    }

    #[test]
    fn timestamps_are_readable_utc() {
        assert_eq!(timestamp_utc(0), "1970-01-01 00:00:00Z");
        assert_eq!(timestamp_utc(1_767_225_600), "2026-01-01 00:00:00Z");
    }

    #[test]
    fn redaction_masks_tokens_emails_and_user_paths() {
        let line = "blocked https://reddit.com/auth?token=abc123def456ghi789 \
                    from C:\\Users\\samer\\AppData\\RddtWnd contact samer@example.com \
                    key ghp_0123456789abcdefghijklmnop";
        let clean = redact(line);
        assert!(!clean.contains("abc123def456ghi789"));
        assert!(!clean.contains("samer@example.com"));
        assert!(!clean.contains("ghp_0123456789abcdefghijklmnop"));
        assert!(clean.contains("C:\\Users\\<user>\\AppData"));
        assert!(clean.contains("https://reddit.com/auth?[redacted]"));
    }

    #[test]
    fn redaction_keeps_ordinary_log_text_readable() {
        let line = "could not close the window: the window is busy";
        assert_eq!(redact(line), line);
        assert_eq!(
            redact("open https://reddit.com/library"),
            "open https://reddit.com/library"
        );
    }

    #[test]
    fn redaction_keeps_skin_diagnostics_counters_and_tag_names() {
        let line = r#"skin diagnostics {"path":"/r/rust/new/","frame":"top","posts":12,"adTags":{"shreddit-ad-post":2,"shreddit-promoted-card":1},"adAttrs":{"data-promoted":1},"removed":{"promoted":2,"promoted-header":1},"declined":1,"hidePromoted":true,"media":{"videos":3,"playing":0,"gifImages":1,"autoplayVideos":false,"pausedByPolicy":2,"playEvents":5}}"#;
        let clean = redact(line);
        assert!(
            clean.starts_with("skin diagnostics {"),
            "diagnostics stay readable: {clean}"
        );
        assert!(!clean.contains("[redacted]"), "{clean}");
        let parsed: serde_json::Value =
            serde_json::from_str(clean.strip_prefix("skin diagnostics ").unwrap())
                .expect("sanitized diagnostics stay JSON");
        assert_eq!(parsed["path"], "/r/rust/new/");
        assert_eq!(parsed["posts"], 12);
        assert_eq!(parsed["adTags"]["shreddit-ad-post"], 2);
        assert_eq!(parsed["adAttrs"]["data-promoted"], 1);
        assert_eq!(parsed["removed"]["promoted-header"], 1);
        assert_eq!(parsed["declined"], 1);
        assert_eq!(parsed["hidePromoted"].as_bool(), Some(true));
        assert_eq!(parsed["media"]["pausedByPolicy"], 2);
        assert_eq!(parsed["media"]["gifImages"], 1);
        assert_eq!(parsed["media"]["autoplayVideos"].as_bool(), Some(false));
    }

    #[test]
    fn redaction_drops_tokens_cookies_and_full_urls_in_skin_diagnostics() {
        let line = r#"skin diagnostics {"path":"/r/rust/?token=abc123def456ghi789","posts":3,"token":"ghp_0123456789abcdefghijklmnop","cookie":"session=abc123def456ghi789","url":"https://www.reddit.com/r/rust/comments/abc123def456/","adTags":{"ghp_0123456789abcdefghijklmnop":1,"shreddit-ad-post":1},"media":{"videos":2,"note":"https://evil.example/x"}}"#;
        let clean = redact(line);
        assert!(!clean.contains("abc123def456ghi789"), "{clean}");
        assert!(!clean.contains("ghp_0123456789abcdefghijklmnop"), "{clean}");
        assert!(!clean.contains("https://"), "{clean}");
        assert!(!clean.contains("session="), "{clean}");
        let parsed: serde_json::Value =
            serde_json::from_str(clean.strip_prefix("skin diagnostics ").unwrap())
                .expect("sanitized diagnostics stay JSON");
        assert_eq!(parsed["path"], "/r/rust/");
        assert!(parsed.get("token").is_none());
        assert!(parsed.get("cookie").is_none());
        assert!(parsed.get("url").is_none());
        assert!(parsed["adTags"]
            .get("ghp_0123456789abcdefghijklmnop")
            .is_none());
        assert_eq!(parsed["adTags"]["shreddit-ad-post"], 1);
        assert!(parsed["media"].get("note").is_none());
        assert_eq!(parsed["media"]["videos"], 2);
    }

    #[test]
    fn malformed_skin_diagnostics_falls_back_to_word_redaction() {
        let line = "skin diagnostics notjson {\"token\":\"ghp_0123456789abcdefghijklmnop\"}";
        let clean = redact(line);
        assert!(!clean.contains("ghp_0123456789abcdefghijklmnop"), "{clean}");
        assert!(clean.contains("[redacted]"), "{clean}");
    }

    #[test]
    fn rotation_plan_fills_every_archive_slot() {
        let dir = std::path::Path::new("C:/logs");
        let plan = rotation_plan(dir);
        assert_eq!(plan.len(), MAX_LOG_FILES - 1);
        assert_eq!(
            plan.first().expect("oldest step").1,
            dir.join("rddtwnd.4.log"),
            "the oldest archive must be filled, not thrown away"
        );
        assert_eq!(
            plan.last().expect("newest step"),
            &(dir.join("rddtwnd.log"), dir.join("rddtwnd.1.log"))
        );
    }

    #[test]
    fn rotation_keeps_exactly_the_documented_file_count() {
        let dir = std::env::temp_dir().join("rddtwnd-log-rotation-test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");

        for index in 1..MAX_LOG_FILES {
            fs::write(dir.join(archive_name(index)), format!("archive {index}"))
                .expect("write archive");
        }
        fs::write(dir.join(LOG_NAME), "current").expect("write current log");

        rotate_files(&dir);

        assert_eq!(
            fs::read_to_string(dir.join("rddtwnd.1.log")).expect("read rddtwnd.1.log"),
            "current"
        );
        assert_eq!(
            fs::read_to_string(dir.join("rddtwnd.4.log")).expect("read rddtwnd.4.log"),
            "archive 3",
            "the previous rddtwnd.3.log must become rddtwnd.4.log"
        );
        assert_eq!(
            fs::read_to_string(dir.join(LOG_NAME)).expect("read the fresh log"),
            "",
            "rotation starts a fresh, empty rddtwnd.log"
        );
        let files = fs::read_dir(&dir)
            .expect("list dir")
            .filter_map(|entry| entry.ok())
            .count();
        assert_eq!(files, MAX_LOG_FILES);
        let _ = fs::remove_dir_all(&dir);
    }
}
