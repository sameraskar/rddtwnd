(() => {
  "use strict";

  // A second injection (recreate, reload) tears the old instance down first so
  // no observer, node or listener survives twice.
  if (window.__rddtwnd && window.__rddtwnd.destroy) {
    try {
      window.__rddtwnd.destroy();
    } catch (_) {}
  }

  // Every Reddit selector and attribute name lives here. Reddit changes its
  // markup without notice, so a missing one degrades to no styling at all
  // instead of a broken page.
  const SELECTORS = {
    post: [
      "shreddit-post",
      "article[data-testid='post-container']",
      "div[data-testid='post-container']",
      "div.Post",
      "[data-fullname^='t3_']",
    ],
    comment: ["shreddit-comment", "div.comment"],
  };

  // Palettes. The accent comes from settings; everything else is fixed and
  // checked for 4.5:1 text contrast (muted text included).
  const THEMES = {
    light: {
      bg: "#f7f8fa",
      surface: "#ffffff",
      text: "#181c1f",
      muted: "#52636c",
      border: "#d3d9dd",
      hover: "#eef1f3",
    },
    night: {
      bg: "#0b1416",
      surface: "#15242a",
      text: "#d7e0e3",
      muted: "#8ea4ac",
      border: "#263c44",
      hover: "#1c323a",
    },
    oled: {
      bg: "#000000",
      surface: "#0d0d0d",
      text: "#d7e0e3",
      muted: "#8a979c",
      border: "#242424",
      hover: "#181818",
    },
  };

  // Comment depth colours: six muted steps, then the cycle repeats.
  const DEPTH_COLORS = ["#5a7d8c", "#6d5a8c", "#8c5a6d", "#5a8c6d", "#8c7d5a", "#4f6d8c"];

  const DEFAULTS = {
    enabled: true,
    theme: "night",
    accent: "#ff4500",
    title_scale: 1,
    comment_scale: 1,
    view: "cards2",
    thumbnail_side: "right",
    left_handed: false,
    feed_sort: "new",
    autoplay_videos: false,
    autoplay_gifs: false,
    mute_autoplay: true,
    hide_read_posts: false,
    nsfw_blur: true,
    hide_recommended: true,
    subreddit_prefs: {},
    filters: {},
    card_buttons: ["vote", "comments", "share", "save", "mark_read", "overflow"],
    inline_media: {},
    favourite_subreddits: [],
  };

  const state = {
    settings: null,
    portrait: false,
    readSet: new Set(),
    readNew: [],
    observers: [],
    scanScheduled: false,
    pendingPosts: [],
    pendingComments: [],
    processed: new WeakSet(),
    chrome: new WeakMap(),
    chromeNodes: [],
    style: null,
    switcher: null,
    listenersAttached: false,
    activePlayer: null,
  };

  function tryFirst(root, selectorList) {
    for (const selector of selectorList) {
      try {
        const node = root.querySelector(selector);
        if (node) return node;
      } catch (_) {}
    }
    return null;
  }

  function allPosts() {
    for (const selector of SELECTORS.post) {
      try {
        const nodes = Array.from(document.querySelectorAll(selector));
        if (nodes.length) return nodes;
      } catch (_) {}
    }
    return [];
  }

  function allComments() {
    for (const selector of SELECTORS.comment) {
      try {
        const nodes = Array.from(document.querySelectorAll(selector));
        if (nodes.length) return nodes;
      } catch (_) {}
    }
    return [];
  }

  function stopObservers() {
    for (const observer of state.observers) {
      try {
        observer.disconnect();
      } catch (_) {}
    }
    state.observers = [];
  }

  function removeById(id) {
    const node = document.getElementById(id);
    if (node) node.remove();
  }

  function clearChrome() {
    for (const node of state.chromeNodes) {
      try {
        node.remove();
      } catch (_) {}
    }
    state.chromeNodes = [];
    state.chrome = new WeakMap();
  }

  // A click on the coloured depth bar at the left edge of a comment (or on
  // the bar's own box) collapses or expands its replies. Links and buttons
  // keep their own behaviour.
  function collapseFromBar(event, path) {
    if (typeof event.clientX !== "number") return false;
    let comment = null;
    let onBar = false;
    for (const node of path) {
      if (!node || node.nodeType !== 1) continue;
      if (node.tagName === "A" || node.tagName === "BUTTON" || node.tagName === "INPUT" || node.tagName === "TEXTAREA") {
        return false;
      }
      if (node.hasAttribute && node.hasAttribute("data-rddtwnd-bar")) onBar = true;
      if (node.tagName === "SHREDDIT-COMMENT" || (node.classList && node.classList.contains("comment"))) {
        comment = node;
        break;
      }
    }
    if (!comment) return false;
    const rect = comment.getBoundingClientRect();
    const hitBar = onBar || (event.clientX >= rect.left - 2 && event.clientX <= rect.left + 14);
    if (!hitBar) return false;
    const collapsed = comment.getAttribute("data-rddtwnd-collapsed") === "on";
    if (collapsed) {
      comment.removeAttribute("data-rddtwnd-collapsed");
    } else {
      comment.setAttribute("data-rddtwnd-collapsed", "on");
    }
    comment.setAttribute("aria-expanded", collapsed ? "true" : "false");
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  // Capture phase click handling: reveal a blurred card on the first click,
  // open inline media in the app or the browser per type. Everything else
  // falls through untouched.
  function onCaptureClick(event) {
    const settings = state.settings;
    if (!settings || !settings.enabled) return;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (collapseFromBar(event, path)) return;
    for (const node of path) {
      if (!node || node.nodeType !== 1 || !node.hasAttribute || !node.hasAttribute("data-rddtwnd-blurred")) {
        continue;
      }
      if (!node.classList.contains("rddtwnd-revealed")) {
        event.preventDefault();
        event.stopPropagation();
        node.classList.add("rddtwnd-revealed");
      }
      return;
    }
    for (const node of path) {
      if (!node || node.nodeType !== 1 || node.tagName !== "A" || !node.href) continue;
      const target = mediaTarget(node.href);
      if (!target) return;
      const choice = (settings.inline_media && settings.inline_media[target.type]) || "in_app";
      event.preventDefault();
      event.stopPropagation();
      if (choice === "browser") {
        window.open(target.url, "_blank");
      } else {
        openMedia(target.url, target.type === "videos" || target.type === "gifs");
      }
      return;
    }
  }

  function destroy() {
    stopObservers();
    clearChrome();
    removeById("rddtwnd-style");
    removeById("rddtwnd-switcher-trigger");
    removeById("rddtwnd-thread-nav");
    removeById("rddtwnd-portrait-bar");
    closeSwitcher();
    closeMedia();
    pauseActivePlayer();
    if (state.listenersAttached) {
      document.removeEventListener("click", onCaptureClick, true);
      state.listenersAttached = false;
    }
    const html = document.documentElement;
    if (html) {
      for (const name of Array.from(html.dataset)) {
        if (name.startsWith("rddtwnd")) delete html.dataset[name];
      }
      html.style.removeProperty("--rddtwnd-row-direction");
    }
    for (const post of allPosts()) {
      post.classList.remove("rddtwnd-marked-read", "rddtwnd-reveal", "rddtwnd-revealed");
      post.hidden = false;
      for (const name of [
        "data-rddtwnd-card",
        "data-rddtwnd-blurred",
        "data-rddtwnd-label",
        "data-rddtwnd-read",
        "data-rddtwnd-filtered",
      ]) {
        post.removeAttribute(name);
      }
    }
    for (const comment of allComments()) {
      comment.classList.remove("rddtwnd-current");
      comment.removeAttribute("data-rddtwnd-depth");
      comment.removeAttribute("data-rddtwnd-op");
      comment.removeAttribute("data-rddtwnd-collapsed");
      comment.removeAttribute("aria-expanded");
      comment.style.removeProperty("--rddtwnd-depth-cycle");
      const bar = comment.querySelector("shreddit-depth-bar");
      if (bar) bar.removeAttribute("data-rddtwnd-bar");
    }
    for (const node of document.querySelectorAll(".rddtwnd-focused")) {
      node.classList.remove("rddtwnd-focused");
    }
    state.processed = new WeakSet();
    state.settings = null;
    state.readSet.clear();
    state.readNew = [];
  }

  // The one place that fills in defaults for a partial settings object.
  function setup(settings) {
    const merged = Object.assign({}, DEFAULTS, settings || {});
    merged.filters = Object.assign(
      { keywords: [], subreddits: [], domains: [], authors: [], flairs: [] },
      settings && settings.filters ? settings.filters : {}
    );
    merged.inline_media = Object.assign(
      { images: "in_app", gifs: "in_app", videos: "in_app", youtube: "in_app" },
      settings && settings.inline_media ? settings.inline_media : {}
    );
    merged.subreddit_prefs =
      settings && settings.subreddit_prefs && typeof settings.subreddit_prefs === "object"
        ? settings.subreddit_prefs
        : {};
    merged.card_buttons =
      Array.isArray(merged.card_buttons) && merged.card_buttons.length
        ? merged.card_buttons
        : DEFAULTS.card_buttons;
    merged.favourite_subreddits = Array.isArray(merged.favourite_subreddits)
      ? merged.favourite_subreddits
      : [];
    return merged;
  }

  function luminance(hex) {
    const match = /^#([0-9a-f]{6})$/i.exec(hex || "");
    if (!match) return 1;
    const channels = [0, 2, 4].map((offset) => {
      const value = parseInt(match[1].slice(offset, offset + 2), 16) / 255;
      return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }

  function contrastRatio(a, b) {
    const first = luminance(a);
    const second = luminance(b);
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
  }

  // The accent is picked by the user, so text drawn on top of it is either
  // near black or white, whichever reads better.
  function onAccent(accent) {
    return contrastRatio(accent, "#111111") >= contrastRatio(accent, "#ffffff") ? "#111111" : "#ffffff";
  }

  // "follow" takes Reddit's own appearance where the page exposes it, then
  // the system preference, then night.
  function resolveTheme(theme) {
    if (theme !== "follow") return THEMES[theme] ? theme : "night";
    const html = document.documentElement;
    const hint = ((html.getAttribute("theme") || "") + " " + (html.className || "")).toLowerCase();
    if (hint.includes("light")) return "light";
    if (hint.includes("dark")) return "night";
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches) return "light";
    return "night";
  }

  function cssCustomProperties(settings) {
    const palette = THEMES[resolveTheme(settings.theme)] || THEMES.night;
    return {
      "--rddtwnd-bg": palette.bg,
      "--rddtwnd-surface": palette.surface,
      "--rddtwnd-text": palette.text,
      "--rddtwnd-muted": palette.muted,
      "--rddtwnd-border": palette.border,
      "--rddtwnd-hover": palette.hover,
      "--rddtwnd-accent": settings.accent,
      "--rddtwnd-on-accent": onAccent(settings.accent),
      "--rddtwnd-title-scale": String(settings.title_scale),
      "--rddtwnd-comment-scale": String(settings.comment_scale),
      "--rddtwnd-column": "780px",
      "--rddtwnd-gap": "14px",
      "--rddtwnd-radius": "12px",
      "--rddtwnd-depth-0": DEPTH_COLORS[0],
      "--rddtwnd-depth-1": DEPTH_COLORS[1],
      "--rddtwnd-depth-2": DEPTH_COLORS[2],
      "--rddtwnd-depth-3": DEPTH_COLORS[3],
      "--rddtwnd-depth-4": DEPTH_COLORS[4],
      "--rddtwnd-depth-5": DEPTH_COLORS[5],
    };
  }

  function baseCss(settings) {
    const properties = cssCustomProperties(settings);
    const variables = Object.keys(properties)
      .map((name) => `  ${name}: ${properties[name]};`)
      .join("\n");
    const thumbSide = settings.thumbnail_side === "left" ? "left" : "right";
    return `
:root {
${variables}
}
:root[data-rddtwnd="on"] {
  --color-bg-rest: var(--rddtwnd-bg);
  --color-surface-rest: var(--rddtwnd-surface);
  --color-neutral-content-strong: var(--rddtwnd-text);
  --color-neutral-content: var(--rddtwnd-text);
  --color-secondary-background: var(--rddtwnd-hover);
  --color-line: var(--rddtwnd-border);
  --color-action-primary: var(--rddtwnd-accent);
  --color-action-secondary: var(--rddtwnd-accent);
  --color-button-primary-bg-rest: var(--rddtwnd-accent);
  --shreddit-content-width: var(--rddtwnd-column) !important;
  --rddtwnd-row-direction: ${settings.left_handed ? "row-reverse" : "row"};
  --shreddit-post-thumbnail-side: ${thumbSide};
}
:root[data-rddtwnd="on"] body {
  background: var(--rddtwnd-bg) !important;
  color: var(--rddtwnd-text);
}
/* Centred feed column, never a full width feed on a wide window. */
:root[data-rddtwnd="on"] main {
  max-width: var(--rddtwnd-column) !important;
  margin-left: auto !important;
  margin-right: auto !important;
  padding-left: 20px !important;
  padding-right: 20px !important;
  box-sizing: border-box;
}
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] main {
  max-width: 100% !important;
  padding-left: 10px !important;
  padding-right: 10px !important;
}
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] {
  --rddtwnd-gap: 10px;
  --rddtwnd-radius: 10px;
  --rddtwnd-column: 100%;
}
/* Card chrome, both families: header, Reddit's post host, action row. The
   header and the action row are the skin's own sibling nodes, so they render
   no matter what Reddit's shadow DOM does with the post host itself. */
:root[data-rddtwnd="on"] shreddit-post,
:root[data-rddtwnd="on"] [data-rddtwnd-card] {
  background: var(--rddtwnd-surface);
  border: 1px solid var(--rddtwnd-border);
  border-radius: var(--rddtwnd-radius);
  margin-bottom: var(--rddtwnd-gap) !important;
  max-width: var(--rddtwnd-column) !important;
  margin-left: auto !important;
  margin-right: auto !important;
  overflow: hidden;
}
:root[data-rddtwnd="on"] shreddit-post:hover,
:root[data-rddtwnd="on"] [data-rddtwnd-card]:hover {
  border-color: color-mix(in srgb, var(--rddtwnd-accent) 35%, var(--rddtwnd-border));
}
.rddtwnd-card-header {
  box-sizing: border-box;
  max-width: var(--rddtwnd-column);
  margin: 0 auto;
  padding: 10px 12px 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  background: var(--rddtwnd-surface);
  border: 1px solid var(--rddtwnd-border);
  border-bottom: none;
  border-radius: var(--rddtwnd-radius) var(--rddtwnd-radius) 0 0;
  color: var(--rddtwnd-muted);
  font: 500 12px/1.4 "Segoe UI", system-ui, sans-serif;
}
.rddtwnd-card-header a {
  color: inherit;
  text-decoration: none;
  border-radius: 6px;
  min-height: 24px;
  display: inline-flex;
  align-items: center;
}
.rddtwnd-card-header a:hover {
  color: var(--rddtwnd-text);
  text-decoration: underline;
}
.rddtwnd-card-header a:focus-visible {
  outline: 2px solid var(--rddtwnd-accent);
  outline-offset: 2px;
}
.rddtwnd-card-header + shreddit-post,
.rddtwnd-card-header + [data-rddtwnd-card] {
  border-top-left-radius: 0 !important;
  border-top-right-radius: 0 !important;
  border-top: none !important;
  margin-top: 0 !important;
  margin-bottom: 0 !important;
}
shreddit-post:has(+ .rddtwnd-actions),
[data-rddtwnd-card]:has(+ .rddtwnd-actions) {
  border-bottom-left-radius: 0 !important;
  border-bottom-right-radius: 0 !important;
  border-bottom: none !important;
  margin-bottom: 0 !important;
}
.rddtwnd-actions {
  box-sizing: border-box;
  max-width: var(--rddtwnd-column);
  margin: 0 auto var(--rddtwnd-gap);
  padding: 4px 8px 8px;
  display: flex;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
  background: var(--rddtwnd-surface);
  border: 1px solid var(--rddtwnd-border);
  border-top: none;
  border-radius: 0 0 var(--rddtwnd-radius) var(--rddtwnd-radius);
  color: var(--rddtwnd-muted);
  font: 500 12px/1.4 "Segoe UI", system-ui, sans-serif;
}
.rddtwnd-actions button {
  appearance: none;
  background: none;
  border: none;
  color: inherit;
  font: inherit;
  padding: 6px 10px;
  border-radius: 999px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 40px;
}
.rddtwnd-actions button:hover {
  background: var(--rddtwnd-hover);
  color: var(--rddtwnd-text);
}
.rddtwnd-actions button:focus-visible {
  outline: 2px solid var(--rddtwnd-accent);
  outline-offset: 1px;
}
.rddtwnd-actions .rddtwnd-voted {
  color: var(--rddtwnd-accent);
  font-weight: 600;
}
.rddtwnd-badge {
  border: 1px solid var(--rddtwnd-border);
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 11px;
}
.rddtwnd-badge-nsfw {
  color: #d29d22;
  border-color: #d29d22;
}
/* Views: Relay family (list, small card) and the Boost Cards 2.0 large media
   card as the default desktop card. */
:root[data-rddtwnd="on"][data-rddtwnd-view="list"] shreddit-post,
:root[data-rddtwnd="on"][data-rddtwnd-view="list"] [data-rddtwnd-card] {
  padding: 6px 10px;
}
:root[data-rddtwnd="on"] shreddit-post [slot="thumbnail"] {
  width: 84px !important;
  height: 84px !important;
  overflow: hidden;
  border-radius: 8px;
  order: ${thumbSide === "left" ? "-1" : "1"};
}
:root[data-rddtwnd="on"][data-rddtwnd-view="list"] shreddit-post [slot="thumbnail"],
:root[data-rddtwnd="on"][data-rddtwnd-view="small_card"] shreddit-post [slot="thumbnail"] {
  width: 64px !important;
  height: 64px !important;
}
:root[data-rddtwnd="on"][data-rddtwnd-view="cards2"] shreddit-post [slot="post-media-container"],
:root[data-rddtwnd="on"][data-rddtwnd-view="large_card_fixed"] shreddit-post [slot="post-media-container"] {
  max-height: 460px;
  overflow: hidden;
  border-radius: 8px;
  margin: 8px 0;
}
:root[data-rddtwnd="on"][data-rddtwnd-view="large_card_fixed"] shreddit-post [slot="post-media-container"] {
  max-height: 320px;
}
:root[data-rddtwnd="on"][data-rddtwnd-view="large_card_full"] shreddit-post [slot="post-media-container"] {
  max-height: none;
  overflow: visible;
}
:root[data-rddtwnd="on"][data-rddtwnd-view="gallery"] main {
  max-width: 1120px !important;
}
:root[data-rddtwnd="on"][data-rddtwnd-view="gallery"] shreddit-post [slot="post-media-container"] {
  height: 220px;
  max-height: 220px;
  overflow: hidden;
  border-radius: 8px;
}
:root[data-rddtwnd="on"][data-rddtwnd-view="list"] shreddit-post [slot="post-media-container"],
:root[data-rddtwnd="on"][data-rddtwnd-view="small_card"] shreddit-post [slot="post-media-container"] {
  max-height: 84px;
  overflow: hidden;
  border-radius: 8px;
}
/* Typography: scales come from the settings, numerals stay tabular. */
:root[data-rddtwnd="on"] shreddit-title {
  font-size: calc(17px * var(--rddtwnd-title-scale)) !important;
  line-height: 1.3 !important;
  letter-spacing: -0.01em;
  font-weight: 600;
}
:root[data-rddtwnd="on"] shreddit-comment {
  font-size: calc(14px * var(--rddtwnd-comment-scale)) !important;
  line-height: 1.5 !important;
}
:root[data-rddtwnd="on"] a {
  color: var(--rddtwnd-accent);
}
:root[data-rddtwnd="on"] faceplate-number,
:root[data-rddtwnd="on"] .rddtwnd-actions {
  font-variant-numeric: tabular-nums;
}
/* Hidden and read states. */
:root[data-rddtwnd="on"] shreddit-post[hidden],
:root[data-rddtwnd="on"] [data-rddtwnd-hidden] {
  display: none !important;
}
:root[data-rddtwnd="on"] .rddtwnd-marked-read {
  opacity: 0.5;
}
:root[data-rddtwnd="on"][data-rddtwnd-hide-read="on"] .rddtwnd-marked-read {
  display: none !important;
}
/* Comment depth colours: six muted steps, cycling, on the depth bar. */
:root[data-rddtwnd="on"] shreddit-comment[data-rddtwnd-depth] {
  border-left: 3px solid var(--rddtwnd-depth-cycle, transparent);
  padding-left: 10px;
  border-radius: 4px;
}
:root[data-rddtwnd="on"] shreddit-comment[data-rddtwnd-depth="0"] { --rddtwnd-depth-cycle: var(--rddtwnd-depth-0); }
:root[data-rddtwnd="on"] shreddit-comment[data-rddtwnd-depth="1"] { --rddtwnd-depth-cycle: var(--rddtwnd-depth-1); }
:root[data-rddtwnd="on"] shreddit-comment[data-rddtwnd-depth="2"] { --rddtwnd-depth-cycle: var(--rddtwnd-depth-2); }
:root[data-rddtwnd="on"] shreddit-comment[data-rddtwnd-depth="3"] { --rddtwnd-depth-cycle: var(--rddtwnd-depth-3); }
:root[data-rddtwnd="on"] shreddit-comment[data-rddtwnd-depth="4"] { --rddtwnd-depth-cycle: var(--rddtwnd-depth-4); }
:root[data-rddtwnd="on"] shreddit-comment[data-rddtwnd-depth="5"] { --rddtwnd-depth-cycle: var(--rddtwnd-depth-5); }
:root[data-rddtwnd="on"] shreddit-depth-bar[data-rddtwnd-depth="0"] { background: var(--rddtwnd-depth-0) !important; }
:root[data-rddtwnd="on"] shreddit-depth-bar[data-rddtwnd-depth="1"] { background: var(--rddtwnd-depth-1) !important; }
:root[data-rddtwnd="on"] shreddit-depth-bar[data-rddtwnd-depth="2"] { background: var(--rddtwnd-depth-2) !important; }
:root[data-rddtwnd="on"] shreddit-depth-bar[data-rddtwnd-depth="3"] { background: var(--rddtwnd-depth-3) !important; }
:root[data-rddtwnd="on"] shreddit-depth-bar[data-rddtwnd-depth="4"] { background: var(--rddtwnd-depth-4) !important; }
:root[data-rddtwnd="on"] shreddit-depth-bar[data-rddtwnd-depth="5"] { background: var(--rddtwnd-depth-5) !important; }
/* Original poster highlight, tinted with the accent. */
:root[data-rddtwnd="on"] shreddit-comment[data-rddtwnd-op="on"] {
  background: color-mix(in srgb, var(--rddtwnd-accent) 12%, transparent);
}
/* Blur until click: NSFW and spoiler. */
:root[data-rddtwnd="on"] [data-rddtwnd-blurred] img,
:root[data-rddtwnd="on"] [data-rddtwnd-blurred] video,
:root[data-rddtwnd="on"] [data-rddtwnd-blurred] shreddit-media-poster {
  filter: blur(24px);
  transition: filter 160ms ease-out;
}
:root[data-rddtwnd="on"] [data-rddtwnd-blurred].rddtwnd-revealed img,
:root[data-rddtwnd="on"] [data-rddtwnd-blurred].rddtwnd-revealed video,
:root[data-rddtwnd="on"] [data-rddtwnd-blurred].rddtwnd-revealed shreddit-media-poster {
  filter: none;
}
:root[data-rddtwnd="on"] shreddit-post.rddtwnd-reveal {
  position: relative;
}
:root[data-rddtwnd="on"] shreddit-post.rddtwnd-reveal::after {
  content: attr(data-rddtwnd-label);
  position: absolute;
  left: 12px;
  top: 12px;
  z-index: 2;
  padding: 4px 10px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--rddtwnd-bg) 82%, transparent);
  color: var(--rddtwnd-text);
  font: 600 12px/1.4 "Segoe UI", system-ui, sans-serif;
  border: 1px solid var(--rddtwnd-border);
}
:root[data-rddtwnd="on"] shreddit-post.rddtwnd-reveal.rddtwnd-revealed::after {
  content: none;
}
/* Quick switcher dialog. */
#rddtwnd-switcher {
  position: fixed;
  inset: 0;
  z-index: 2147483646;
  background: color-mix(in srgb, #000 55%, transparent);
  display: grid;
  place-items: start center;
  padding-top: 12vh;
  font-family: "Segoe UI", system-ui, sans-serif;
}
.rddtwnd-switcher-panel {
  width: min(520px, 92vw);
  background: var(--rddtwnd-surface);
  border: 1px solid var(--rddtwnd-border);
  border-radius: 14px;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.45);
  overflow: hidden;
}
.rddtwnd-switcher-panel input {
  width: 100%;
  box-sizing: border-box;
  border: none;
  outline: none;
  background: transparent;
  color: var(--rddtwnd-text);
  font-size: 16px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--rddtwnd-border);
}
.rddtwnd-switcher-panel input:focus-visible {
  outline: 2px solid var(--rddtwnd-accent);
  outline-offset: -2px;
}
.rddtwnd-switcher-list {
  max-height: 46vh;
  overflow-y: auto;
  margin: 0;
  padding: 6px;
  list-style: none;
}
.rddtwnd-switcher-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  cursor: pointer;
  color: var(--rddtwnd-text);
  font-size: 14px;
  min-height: 44px;
  box-sizing: border-box;
}
.rddtwnd-switcher-list li small {
  color: var(--rddtwnd-muted);
  font-size: 11px;
}
.rddtwnd-switcher-list li:hover,
.rddtwnd-switcher-list li.rddtwnd-selected {
  background: var(--rddtwnd-hover);
}
/* In app media viewer. */
#rddtwnd-media {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  background: color-mix(in srgb, #000 80%, transparent);
  display: grid;
  place-items: center;
}
#rddtwnd-media img,
#rddtwnd-media video {
  max-width: 92vw;
  max-height: 88vh;
  border-radius: 8px;
}
.rddtwnd-media-close {
  position: fixed;
  top: 14px;
  right: 14px;
  background: var(--rddtwnd-surface);
  color: var(--rddtwnd-text);
  border: 1px solid var(--rddtwnd-border);
  border-radius: 999px;
  min-width: 44px;
  min-height: 44px;
  font-size: 14px;
  cursor: pointer;
}
/* Desktop quick switcher trigger, top area. */
.rddtwnd-switcher-trigger {
  position: fixed;
  top: 12px;
  right: 14px;
  z-index: 2147483644;
  min-height: 40px;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid var(--rddtwnd-border);
  background: var(--rddtwnd-surface);
  color: var(--rddtwnd-text);
  font: 600 13px/1.2 "Segoe UI", system-ui, sans-serif;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
}
.rddtwnd-switcher-trigger:hover {
  border-color: var(--rddtwnd-accent);
}
.rddtwnd-switcher-trigger:focus-visible {
  outline: 2px solid var(--rddtwnd-accent);
  outline-offset: 2px;
}
:root[data-rddtwnd-left-handed="on"] .rddtwnd-switcher-trigger {
  right: auto;
  left: 14px;
}
:root[data-rddtwnd-portrait="on"] .rddtwnd-switcher-trigger {
  display: none;
}
/* Collapsed threads and the next and previous thread controls. */
:root[data-rddtwnd="on"] shreddit-comment[data-rddtwnd-collapsed="on"] > shreddit-comment,
:root[data-rddtwnd="on"] shreddit-comment[data-rddtwnd-collapsed="on"] [slot="children"] {
  display: none !important;
}
:root[data-rddtwnd="on"] shreddit-comment.rddtwnd-current {
  outline: 2px solid var(--rddtwnd-accent);
  outline-offset: 2px;
  border-radius: 6px;
}
.rddtwnd-thread-nav {
  position: fixed;
  right: 14px;
  bottom: 18px;
  z-index: 2147483644;
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: stretch;
  font-family: "Segoe UI", system-ui, sans-serif;
}
.rddtwnd-thread-nav button {
  min-height: 44px;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid var(--rddtwnd-border);
  background: var(--rddtwnd-surface);
  color: var(--rddtwnd-text);
  font: 500 12px/1.2 "Segoe UI", system-ui, sans-serif;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
}
.rddtwnd-thread-count {
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--rddtwnd-surface);
  border: 1px solid var(--rddtwnd-border);
  color: var(--rddtwnd-muted);
  font: 500 11px/1.2 "Segoe UI", system-ui, sans-serif;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.rddtwnd-thread-nav button:hover {
  border-color: var(--rddtwnd-accent);
}
.rddtwnd-thread-nav button:focus-visible {
  outline: 2px solid var(--rddtwnd-accent);
  outline-offset: 2px;
}
:root[data-rddtwnd-portrait="on"] .rddtwnd-thread-nav {
  bottom: 72px;
}
/* Keyboard focus ring for j and k navigation. */
:root[data-rddtwnd="on"] shreddit-post.rddtwnd-focused,
:root[data-rddtwnd="on"] [data-rddtwnd-card].rddtwnd-focused {
  outline: 2px solid var(--rddtwnd-accent);
  outline-offset: 2px;
}
/* Portrait bottom bar. */
.rddtwnd-portrait-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 2147483645;
  display: flex;
  justify-content: space-around;
  background: var(--rddtwnd-surface);
  border-top: 1px solid var(--rddtwnd-border);
  padding: 4px 0 max(4px, env(safe-area-inset-bottom));
  font-family: "Segoe UI", system-ui, sans-serif;
}
.rddtwnd-portrait-bar button {
  appearance: none;
  background: none;
  border: none;
  color: var(--rddtwnd-muted);
  font: 500 11px/1.2 "Segoe UI", system-ui, sans-serif;
  min-width: 56px;
  min-height: 44px;
  cursor: pointer;
  border-radius: 10px;
}
.rddtwnd-portrait-bar button:hover {
  background: var(--rddtwnd-hover);
  color: var(--rddtwnd-text);
}
.rddtwnd-portrait-bar button:focus-visible {
  outline: 2px solid var(--rddtwnd-accent);
}
@media (prefers-reduced-motion: reduce) {
  :root[data-rddtwnd="on"] * {
    transition-duration: 0ms !important;
    animation-duration: 0ms !important;
  }
}
`;
  }

  // Skin styling must win over Reddit's stylesheet order, so the skin style
  // tag is appended last and rewritten on every apply.
  function writeStyle(settings) {
    let style = document.getElementById("rddtwnd-style");
    if (!style) {
      style = document.createElement("style");
      style.id = "rddtwnd-style";
      (document.head || document.documentElement).appendChild(style);
    }
    style.textContent = baseCss(settings);
    state.style = style;
  }

  function writeFlags(settings) {
    const html = document.documentElement;
    html.dataset.rddtwnd = "on";
    html.dataset.rddtwndTheme = resolveTheme(settings.theme);
    html.dataset.rddtwndView = settings.view;
    html.dataset.rddtwndThumbnails = settings.thumbnail_side;
    html.dataset.rddtwndLeftHanded = settings.left_handed ? "on" : "off";
    html.dataset.rddtwndPortrait = settings.portrait ? "on" : "off";
    html.dataset.rddtwndHideRead = settings.hide_read_posts ? "on" : "off";
  }

  function postFields(post) {
    return {
      subreddit: post.getAttribute("subreddit-prefixed-name") || post.getAttribute("subreddit-name") || "",
      author: post.getAttribute("author") || "",
      title: post.getAttribute("post-title") || post.getAttribute("title") || "",
      flair: post.getAttribute("flair") || post.getAttribute("flair-text") || post.getAttribute("post-flair") || "",
      domain: post.getAttribute("domain") || "",
    };
  }

  // Matches one filter entry. Subreddit and author names match whole (a
  // leading r/ or u/ is ignored), domains match the host or a subdomain,
  // keywords and flairs match a case-insensitive substring.
  function entryMatches(entry, value, kind) {
    if (!value) return false;
    const entryLower = String(entry || "").toLowerCase().trim();
    const valueLower = String(value).toLowerCase().trim();
    if (!entryLower || !valueLower) return false;
    if (kind === "subreddits" || kind === "authors") {
      const bareEntry = entryLower.replace(/^[ru]\//, "");
      const bareValue = valueLower.replace(/^[ru]\//, "");
      return bareValue === bareEntry;
    }
    if (kind === "domains") {
      const domain = valueLower.replace(/^www\./, "");
      const wanted = entryLower.replace(/^www\./, "");
      return domain === wanted || domain.endsWith("." + wanted);
    }
    return valueLower.includes(entryLower);
  }

  function postMatchesFilters(fields, filters) {
    for (const kind of ["keywords", "subreddits", "domains", "authors", "flairs"]) {
      for (const entry of filters[kind] || []) {
        if (entryMatches(entry, fields[kind] || "", kind)) {
          return kind;
        }
      }
    }
    return "";
  }

  function postId(post) {
    const name = post.getAttribute("full-name") || post.getAttribute("data-fullname") || post.id || "";
    return name.replace(/^t3_/, "");
  }

  function isRead(post) {
    return state.readSet.has(postId(post));
  }

  function applyReadState(post, read) {
    post.classList.toggle("rddtwnd-marked-read", read);
    post.setAttribute("data-rddtwnd-read", read ? "on" : "off");
    const chrome = state.chrome.get(post);
    if (chrome) {
      for (const node of [chrome.header, chrome.actions]) {
        if (node) node.classList.toggle("rddtwnd-marked-read", read);
      }
    }
  }

  function markRead(post, read) {
    const id = postId(post);
    if (!id) return;
    if (read) {
      if (state.readSet.has(id)) return;
      state.readSet.add(id);
      state.readNew.push(id);
    } else {
      state.readSet.delete(id);
      const index = state.readNew.indexOf(id);
      if (index >= 0) state.readNew.splice(index, 1);
    }
    applyReadState(post, read);
    for (const button of actionButtons(post, "mark_read")) {
      button.textContent = read ? "Read" : "Mark read";
    }
  }

  function actionButtons(post, type) {
    const chrome = state.chrome.get(post);
    if (!chrome || !chrome.actions) return [];
    return Array.from(chrome.actions.querySelectorAll("button")).filter(
      (button) => button.getAttribute("data-rddtwnd-action") === type
    );
  }

  // The shell drains this through ExecuteScript: the ids marked read since the
  // last drain, then the queue is empty again.
  function takeReadIds() {
    const ids = state.readNew.slice();
    state.readNew = [];
    return ids;
  }

  function applyPostStates(post) {
    const settings = state.settings;
    const fields = postFields(post);
    const matched = postMatchesFilters(fields, settings.filters);
    post.hidden = Boolean(matched);
    post.setAttribute("data-rddtwnd-filtered", matched);
    applyReadState(post, isRead(post));
    const chrome = state.chrome.get(post);
    if (chrome) {
      for (const node of [chrome.header, chrome.actions]) {
        if (node) node.hidden = Boolean(matched);
      }
    }
  }

  function buildHeader(post) {
    const header = document.createElement("div");
    header.className = "rddtwnd-card-header";
    header.setAttribute("data-rddtwnd", "chrome");
    const fields = postFields(post);
    const subreddit = (fields.subreddit || "").replace(/^r\//i, "");
    if (subreddit) {
      const link = document.createElement("a");
      link.href = "/r/" + subreddit + "/";
      link.textContent = "r/" + subreddit;
      link.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        window.location.href = link.href;
      });
      header.appendChild(link);
    }
    if (fields.author) {
      const author = document.createElement("span");
      author.textContent = "u/" + fields.author;
      header.appendChild(author);
    }
    if (fields.domain && !/^self\./i.test(fields.domain) && fields.domain !== "reddit.com") {
      const domain = document.createElement("span");
      domain.textContent = fields.domain;
      header.appendChild(domain);
    }
    if (fields.flair) {
      const badge = document.createElement("span");
      badge.className = "rddtwnd-badge";
      badge.textContent = fields.flair;
      header.appendChild(badge);
    }
    const nsfw = (post.getAttribute("nsfw") || post.getAttribute("is-nsfw") || "").toLowerCase() === "true";
    const spoiler = (post.getAttribute("spoiler") || post.getAttribute("is-spoiler") || "").toLowerCase() === "true";
    if (nsfw) {
      const badge = document.createElement("span");
      badge.className = "rddtwnd-badge rddtwnd-badge-nsfw";
      badge.textContent = "NSFW";
      header.appendChild(badge);
    }
    if (spoiler) {
      const badge = document.createElement("span");
      badge.className = "rddtwnd-badge";
      badge.textContent = "Spoiler";
      header.appendChild(badge);
    }
    return header;
  }

  function buildActions(post, settings) {
    const row = document.createElement("div");
    row.className = "rddtwnd-actions";
    row.setAttribute("data-rddtwnd", "chrome");
    const permalink = post.getAttribute("permalink") || "";
    const score = post.getAttribute("score") || "";
    const commentCount = post.getAttribute("comment-count") || "";
    for (const type of settings.card_buttons) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("data-rddtwnd-action", type);
      if (type === "vote") {
        button.textContent = "Upvote" + (score ? " " + score : "");
        button.setAttribute("aria-label", "Upvote");
        button.addEventListener("click", () => {
          button.classList.toggle("rddtwnd-voted");
          const vote = tryFirst(post, ["faceplate-upvote-button button", "shreddit-post-vote button", "button[aria-label*='upvote' i]"]);
          if (vote) vote.click();
        });
      } else if (type === "comments") {
        button.textContent = "Comments" + (commentCount ? " " + commentCount : "");
        button.setAttribute("aria-label", "Open comments");
        button.addEventListener("click", () => {
          window.location.href = permalink || "/";
        });
      } else if (type === "share") {
        button.textContent = "Share";
        button.setAttribute("aria-label", "Copy link");
        button.addEventListener("click", () => {
          const url = permalink ? new URL(permalink, "https://www.reddit.com").href : window.location.href;
          if (navigator.clipboard) navigator.clipboard.writeText(url).catch(() => {});
          button.textContent = "Copied";
          window.setTimeout(() => {
            button.textContent = "Share";
          }, 1200);
        });
      } else if (type === "save") {
        button.textContent = "Save";
        button.setAttribute("aria-label", "Save post");
        button.addEventListener("click", () => {
          const save = tryFirst(post, ["shreddit-save-button button", "button[aria-label*='save' i]"]);
          if (save) save.click();
          button.textContent = button.textContent === "Saved" ? "Save" : "Saved";
        });
      } else if (type === "mark_read") {
        button.textContent = isRead(post) ? "Read" : "Mark read";
        button.setAttribute("aria-label", "Mark read");
        button.addEventListener("click", () => {
          markRead(post, !isRead(post));
        });
      } else if (type === "overflow") {
        button.textContent = "More";
        button.setAttribute("aria-label", "More actions");
        button.addEventListener("click", () => {
          const menu = tryFirst(post, ["shreddit-overflow-menu", "button[aria-label*='overflow' i]"]);
          if (menu) menu.click();
        });
      }
      row.appendChild(button);
    }
    return row;
  }

  function decoratePost(post, settings) {
    if (state.processed.has(post)) return;
    state.processed.add(post);
    post.setAttribute("data-rddtwnd-card", settings.view);
    const header = buildHeader(post);
    const actions = buildActions(post, settings);
    const parent = post.parentNode;
    if (parent) {
      parent.insertBefore(header, post);
      parent.insertBefore(actions, post.nextSibling);
      state.chromeNodes.push(header, actions);
      state.chrome.set(post, { header, actions });
    }
    const nsfw = (post.getAttribute("nsfw") || post.getAttribute("is-nsfw") || "").toLowerCase() === "true";
    const spoiler = (post.getAttribute("spoiler") || post.getAttribute("is-spoiler") || "").toLowerCase() === "true";
    if (settings.nsfw_blur && (nsfw || spoiler)) {
      post.classList.add("rddtwnd-reveal");
      post.setAttribute("data-rddtwnd-blurred", nsfw ? "nsfw" : "spoiler");
      post.setAttribute("data-rddtwnd-label", (nsfw ? "NSFW" : "Spoiler") + ", click to show");
    }
    applyPostStates(post);
  }

  function decorateComment(comment) {
    if (state.processed.has(comment)) return;
    state.processed.add(comment);
    let depth = Number(comment.getAttribute("depth"));
    if (!Number.isFinite(depth) || depth < 0) depth = 0;
    const cycle = depth % DEPTH_COLORS.length;
    comment.setAttribute("data-rddtwnd-depth", String(cycle));
    comment.style.setProperty("--rddtwnd-depth-cycle", DEPTH_COLORS[cycle]);
    const op = (comment.getAttribute("author") || "").toLowerCase();
    const post = comment.closest("shreddit-post");
    const postAuthor = post ? (post.getAttribute("author") || "").toLowerCase() : "";
    if (op && postAuthor && op === postAuthor) {
      comment.setAttribute("data-rddtwnd-op", "on");
    }
    const depthBar = comment.querySelector("shreddit-depth-bar");
    if (depthBar) {
      depthBar.setAttribute("data-rddtwnd-depth", String(cycle));
      depthBar.setAttribute("data-rddtwnd-bar", "on");
    }
  }

  function scan() {
    state.scanScheduled = false;
    state.pendingPosts = [];
    state.pendingComments = [];
    const settings = state.settings;
    if (!settings || !settings.enabled) return;
    for (const post of allPosts()) {
      decoratePost(post, settings);
      if (state.chrome.has(post)) applyPostStates(post);
    }
    for (const comment of allComments()) {
      decorateComment(comment);
    }
    ensureThreadNav();
  }

  // One pass per animation frame over the nodes Reddit actually added. A
  // post or comment may arrive as the added node or inside an added wrapper,
  // so both cases are collected; the skin's own nodes are skipped.
  function collectAdded(node, settings) {
    if (!node || node.nodeType !== 1) return;
    if (node.hasAttribute && node.hasAttribute("data-rddtwnd")) return;
    if (SELECTORS.post.some((selector) => safeMatches(node, selector))) {
      state.pendingPosts.push(node);
    } else if (SELECTORS.comment.some((selector) => safeMatches(node, selector))) {
      state.pendingComments.push(node);
    }
    for (const selector of SELECTORS.post.concat(SELECTORS.comment)) {
      try {
        for (const found of node.querySelectorAll(selector)) {
          if (found.hasAttribute("data-rddtwnd")) continue;
          if (SELECTORS.post.includes(selector)) state.pendingPosts.push(found);
          else state.pendingComments.push(found);
        }
      } catch (_) {}
    }
  }

  function safeMatches(node, selector) {
    try {
      return node.matches(selector);
    } catch (_) {
      return false;
    }
  }

  function flushPending() {
    state.scanScheduled = false;
    const settings = state.settings;
    if (!settings || !settings.enabled) {
      state.pendingPosts = [];
      state.pendingComments = [];
      return;
    }
    const posts = state.pendingPosts;
    const comments = state.pendingComments;
    state.pendingPosts = [];
    state.pendingComments = [];
    for (const post of posts) {
      if (!post.isConnected) continue;
      decoratePost(post, settings);
      if (state.chrome.has(post)) applyPostStates(post);
    }
    for (const comment of comments) {
      if (!comment.isConnected) continue;
      decorateComment(comment);
    }
    ensureThreadNav();
  }

  function scheduleScan() {
    if (state.scanScheduled) return;
    state.scanScheduled = true;
    window.requestAnimationFrame(flushPending);
  }

  function observeFeed() {
    stopObservers();
    const observer = new MutationObserver((mutations) => {
      const settings = state.settings;
      if (!settings || !settings.enabled) return;
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          collectAdded(node, settings);
        }
      }
      if (state.pendingPosts.length || state.pendingComments.length) scheduleScan();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    state.observers.push(observer);
  }

  function currentSortPath() {
    return state.settings && state.settings.feed_sort === "new" ? "new/" : "";
  }

  function collectSubreddits(settings) {
    const seen = new Set();
    const items = [];
    const add = (name, favourite) => {
      const clean = String(name || "").toLowerCase().replace(/^r\//, "").trim();
      if (!/^[a-z0-9_]{2,30}$/.test(clean) || seen.has(clean)) return;
      seen.add(clean);
      items.push({ name: clean, favourite });
    };
    for (const name of settings.favourite_subreddits) add(name, true);
    for (const name of Object.keys(settings.subreddit_prefs || {})) add(name, false);
    const match = window.location.pathname.match(/^\/r\/([^/]+)/i);
    if (match) add(match[1], false);
    add("popular", false);
    add("all", false);
    return items;
  }

  function discoveredSubreddits() {
    const found = [];
    const seen = new Set();
    for (const anchor of Array.from(document.querySelectorAll("a[href^='/r/']")).slice(0, 200)) {
      const match = /^\/r\/([a-z0-9_]{2,30})(?:\/|$)/i.exec(anchor.getAttribute("href") || "");
      if (!match) continue;
      const name = match[1].toLowerCase();
      if (seen.has(name)) continue;
      seen.add(name);
      found.push({ name, favourite: false });
    }
    return found;
  }

  function closeSwitcher() {
    const existing = document.getElementById("rddtwnd-switcher");
    if (existing) existing.remove();
    state.switcher = null;
  }

  function openSwitcher(settings) {
    closeSwitcher();
    const overlay = document.createElement("div");
    overlay.id = "rddtwnd-switcher";
    overlay.setAttribute("data-rddtwnd", "ui");
    const panel = document.createElement("div");
    panel.className = "rddtwnd-switcher-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Subreddit switcher");
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Jump to a subreddit";
    input.setAttribute("aria-label", "Subreddit quick switcher");
    const list = document.createElement("ul");
    list.className = "rddtwnd-switcher-list";
    panel.appendChild(input);
    panel.appendChild(list);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    const allItems = collectSubreddits(settings);
    const switcher = { overlay, input, list, items: allItems, matches: [], selected: 0 };
    state.switcher = switcher;

    const go = (name) => {
      closeSwitcher();
      window.location.href = "/r/" + name + "/" + currentSortPath();
    };
    const render = (query) => {
      const q = query.toLowerCase();
      const pool = q ? allItems : allItems.concat(discoveredSubreddits());
      switcher.matches = pool.filter((item) => item.name.includes(q)).slice(0, 12);
      switcher.selected = 0;
      list.textContent = "";
      switcher.matches.forEach((item, index) => {
        const li = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = "r/" + item.name;
        li.appendChild(label);
        if (item.favourite) {
          const small = document.createElement("small");
          small.textContent = "Favourite";
          li.appendChild(small);
        }
        if (index === 0) li.classList.add("rddtwnd-selected");
        li.addEventListener("click", () => go(item.name));
        list.appendChild(li);
      });
    };
    input.addEventListener("input", () => render(input.value.trim()));
    input.addEventListener("keydown", (event) => {
      const matches = switcher.matches;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeSwitcher();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!matches.length) return;
        const delta = event.key === "ArrowDown" ? 1 : -1;
        switcher.selected = (switcher.selected + delta + matches.length) % matches.length;
        Array.from(list.children).forEach((li, index) => {
          li.classList.toggle("rddtwnd-selected", index === switcher.selected);
        });
      } else if (event.key === "Enter") {
        event.preventDefault();
        const item = matches[switcher.selected];
        if (item) go(item.name);
      }
    });
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeSwitcher();
    });
    render("");
    input.focus();
  }

  function mediaTarget(href) {
    let url;
    try {
      url = new URL(href, window.location.href);
    } catch (_) {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase();
    const path = url.pathname.toLowerCase();
    if (host === "youtu.be" || host.endsWith("youtube.com")) return { type: "youtube", url: url.href };
    if (host === "v.redd.it") return { type: "videos", url: url.href };
    if (/\.(gif|gifv)$/.test(path)) return { type: "gifs", url: url.href };
    if (/\.(mp4|webm|mov)$/.test(path)) return { type: "videos", url: url.href };
    if (/\.(jpe?g|png|webp|avif)$/.test(path) || host === "i.redd.it" || host === "preview.redd.it") {
      return { type: "images", url: url.href };
    }
    return null;
  }

  function closeMedia() {
    const existing = document.getElementById("rddtwnd-media");
    if (existing) existing.remove();
    pauseActivePlayer();
  }

  function pauseActivePlayer() {
    const player = state.activePlayer;
    state.activePlayer = null;
    if (player) {
      try {
        player.pause();
      } catch (_) {}
    }
  }

  function openMedia(url, isVideo) {
    closeMedia();
    const overlay = document.createElement("div");
    overlay.id = "rddtwnd-media";
    overlay.setAttribute("data-rddtwnd", "ui");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", "Media viewer");
    const closer = document.createElement("button");
    closer.className = "rddtwnd-media-close";
    closer.type = "button";
    closer.textContent = "Close";
    closer.setAttribute("aria-label", "Close media");
    closer.addEventListener("click", closeMedia);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeMedia();
    });
    let media;
    if (isVideo) {
      media = document.createElement("video");
      media.controls = true;
      media.autoplay = false;
      media.preload = "metadata";
      media.src = url;
      state.activePlayer = media;
    } else {
      media = document.createElement("img");
      media.alt = "";
      media.src = url;
    }
    overlay.appendChild(media);
    overlay.appendChild(closer);
    document.body.appendChild(overlay);
  }

  // Top area subreddit switcher, desktop layout only (CSS hides it in
  // portrait, where the bottom bar owns the switcher).
  function ensureSwitcherTrigger(settings) {
    const existing = document.getElementById("rddtwnd-switcher-trigger");
    if (settings.portrait) {
      if (existing) existing.remove();
      return;
    }
    if (existing || !document.body) return;
    const button = document.createElement("button");
    button.type = "button";
    button.id = "rddtwnd-switcher-trigger";
    button.className = "rddtwnd-switcher-trigger";
    button.setAttribute("data-rddtwnd", "ui");
    button.textContent = "Subreddits";
    button.setAttribute("aria-label", "Open the subreddit quick switcher");
    button.addEventListener("click", () => openSwitcher(state.settings || settings));
    document.body.appendChild(button);
  }

  function onCommentsPath() {
    return /\/comments\//.test(window.location.pathname || "");
  }

  // Top level comments in reading order: those with no comment ancestor.
  function topLevelComments() {
    const top = [];
    for (const comment of allComments()) {
      let parent = comment.parentElement;
      let nested = false;
      while (parent) {
        if (
          parent.tagName === "SHREDDIT-COMMENT" ||
          (parent.classList && parent.classList.contains("comment"))
        ) {
          nested = true;
          break;
        }
        parent = parent.parentElement;
      }
      if (!nested) top.push(comment);
    }
    return top;
  }

  function ensureThreadNav() {
    const existing = document.getElementById("rddtwnd-thread-nav");
    if (!onCommentsPath()) {
      if (existing) existing.remove();
      return;
    }
    if (existing) {
      const count = existing.querySelector(".rddtwnd-thread-count");
      if (count && !existing.querySelector(".rddtwnd-current")) {
        count.textContent = "Thread 0 of " + topLevelComments().length;
      }
      return;
    }
    if (!document.body) return;
    const nav = document.createElement("div");
    nav.id = "rddtwnd-thread-nav";
    nav.className = "rddtwnd-thread-nav";
    nav.setAttribute("data-rddtwnd", "ui");
    nav.setAttribute("role", "group");
    nav.setAttribute("aria-label", "Top level thread navigation");
    const count = document.createElement("span");
    count.className = "rddtwnd-thread-count";
    count.setAttribute("aria-live", "polite");
    count.textContent = "Thread 0 of " + topLevelComments().length;
    const prev = document.createElement("button");
    prev.type = "button";
    prev.textContent = "Prev thread";
    prev.setAttribute("aria-label", "Previous top level thread");
    prev.addEventListener("click", () => stepThread(-1));
    const next = document.createElement("button");
    next.type = "button";
    next.textContent = "Next thread";
    next.setAttribute("aria-label", "Next top level thread");
    next.addEventListener("click", () => stepThread(1));
    nav.appendChild(count);
    nav.appendChild(prev);
    nav.appendChild(next);
    document.body.appendChild(nav);
  }

  function stepThread(delta) {
    const threads = topLevelComments();
    const count = document.querySelector("#rddtwnd-thread-nav .rddtwnd-thread-count");
    if (!threads.length) {
      if (count) count.textContent = "Thread 0 of 0";
      return;
    }
    let index = threads.findIndex((node) => node.classList.contains("rddtwnd-current"));
    if (index < 0) {
      index = threads.findIndex((node) => node.getBoundingClientRect().bottom > 0);
      if (index < 0) index = 0;
      if (delta > 0) index -= 1;
    } else {
      threads[index].classList.remove("rddtwnd-current");
      index += delta;
    }
    index = Math.max(0, Math.min(threads.length - 1, index));
    const target = threads[index];
    target.classList.add("rddtwnd-current");
    const reduce =
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    if (count) count.textContent = "Thread " + (index + 1) + " of " + threads.length;
  }

  function ensurePortraitBar(settings) {
    const existing = document.getElementById("rddtwnd-portrait-bar");
    if (!settings.portrait) {
      if (existing) existing.remove();
      return;
    }
    if (existing || !document.body) return;
    const bar = document.createElement("nav");
    bar.id = "rddtwnd-portrait-bar";
    bar.className = "rddtwnd-portrait-bar";
    bar.setAttribute("data-rddtwnd", "ui");
    bar.setAttribute("aria-label", "RddtWnd navigation");
    const items = [
      ["Feed", "/"],
      ["Popular", "/r/popular/"],
      ["New", "/new/"],
      ["Switcher", "#switcher"],
    ];
    for (const [label, href] of items) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.setAttribute("aria-label", label);
      button.addEventListener("click", () => {
        if (href === "#switcher") {
          openSwitcher(settings);
        } else {
          window.location.href = href;
        }
      });
      bar.appendChild(button);
    }
    document.body.appendChild(bar);
  }

  // The single entry point the shell calls with fresh settings. Startup state
  // arrives inline in INITIAL; live updates arrive through ExecuteScript.
  function apply(payload) {
    const source = payload && payload.settings ? payload.settings : payload;
    const settings = setup(source);
    settings.portrait = Boolean(payload && payload.portrait);
    state.settings = settings;
    state.portrait = settings.portrait;
    const readIds = payload && Array.isArray(payload.read_ids) ? payload.read_ids : [];
    for (const id of readIds) state.readSet.add(String(id).replace(/^t3_/, ""));
    for (const id of state.readNew) state.readSet.add(String(id).replace(/^t3_/, ""));
    if (!settings.enabled) {
      destroy();
      return;
    }
    writeFlags(settings);
    writeStyle(settings);
    if (!state.listenersAttached) {
      document.addEventListener("click", onCaptureClick, true);
      state.listenersAttached = true;
    }
    // Settings can change the buttons, header and blur states, so the skin's
    // own chrome is rebuilt from scratch on every apply. At document-created
    // time there is no body yet, so the DOM work waits for it.
    clearChrome();
    state.processed = new WeakSet();
    const finishApply = () => {
      scan();
      ensurePortraitBar(settings);
      ensureSwitcherTrigger(settings);
      if (!state.observers.length && document.body) {
        observeFeed();
      }
    };
    if (document.body) {
      finishApply();
    } else {
      document.addEventListener("DOMContentLoaded", finishApply, { once: true });
    }
  }

  window.__rddtwnd = {
    version: 2,
    apply,
    destroy,
    takeReadIds,
    selectors: SELECTORS,
    pure: { entryMatches, onAccent, contrastRatio, luminance, cssCustomProperties },
  };

  const INITIAL = /*__RDDTWND_STATE__*/null;
  if (INITIAL) {
    apply(INITIAL);
  } else {
    const boot = () => {
      if (state.settings !== null) {
        apply({ settings: state.settings, portrait: state.portrait, read_ids: [] });
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot, { once: true });
    } else {
      boot();
    }
  }
})();
