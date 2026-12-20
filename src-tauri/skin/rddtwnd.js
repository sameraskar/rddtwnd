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
    removal: {
      promotedTags: [
        "shreddit-ad-post",
        "reddit-ad-post",
        "shreddit-promoted-post",
        "shreddit-sponsored-post",
      ],
      railContainer:
        "aside, [role='complementary'], [data-testid*='sidebar'], [data-testid*='right-rail'], [data-testid*='rail']",
      adBoxes: [
        "shreddit-sidebar-ad",
        "reddit-sidebar-ad",
        "[data-testid='sidebar-ad']",
        "[data-testid='right-rail-ad']",
        "[data-testid='ad-slot']",
      ],
      clutterBoxes: [
        "shreddit-premium-upsell",
        "shreddit-trending-posts",
        "shreddit-happening-now",
        "shreddit-community-spotlight",
        "shreddit-app-banner",
        "shreddit-open-in-app-banner",
        "[data-testid='premium-upsell']",
        "[data-testid='trending-posts']",
        "[data-testid='happening-now']",
        "[data-testid='community-spotlight']",
        "[data-testid='open-in-app-banner']",
        "[data-testid='app-redirect-banner']",
      ],
      banners: [
        "[data-testid*='app-banner']",
        "[data-testid*='open-in-app']",
        "[data-testid*='app-install']",
        "[data-testid*='xpromo']",
        "xpromo-top-banner",
      ],
      headings: "h1, h2, h3, h4, [role='heading'], [data-testid*='heading' i], [data-testid*='title' i]",
      controls: "button, [role='button'], a",
      awardIcons: [
        "[data-testid*='award' i]",
        "[slot*='award' i]",
        "award-badge",
        "shreddit-award",
        "[aria-label*='award' i]",
      ].join(", "),
    },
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
    view: "large_card_fixed",
    thumbnail_side: "right",
    left_handed: false,
    feed_sort: "new",
    recent_first: true,
    autoplay_videos: false,
    autoplay_gifs: false,
    mute_autoplay: true,
    hide_read_posts: false,
    nsfw_blur: true,
    hide_promoted: true,
    hide_rail_clutter: true,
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
    pendingRoots: [],
    removed: [],
    hiddenStatic: [],
    processed: new WeakSet(),
    declinedAd: new WeakSet(),
    chrome: new WeakMap(),
    chromeNodes: [],
    style: null,
    switcher: null,
    listenersAttached: false,
    activePlayer: null,
    recentHooks: null,
    onRouteChange: null,
    internalNav: false,
    needsSortRefresh: null,
    prefNew: [],
    media: null,
    localView: null,
    lastShellView: null,
    waitingForBody: false,
    feedObserver: null,
  };

  // Counters and the queue behind takeDiagnostics. Nothing here is page
  // content: only counts, element names, attribute names and the path.
  const diag = {
    declined: 0,
    queue: [],
    last: "",
    timer: null,
    emitted: 0,
    media: {
      pausedByPolicy: 0,
      playEvents: 0,
      blocked: 0,
      allowed: 0,
      shadowRoots: 0,
    },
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

  function deepQueryAll(root, selector) {
    const found = [];
    const seen = new Set();
    const visit = (scope) => {
      if (!scope || seen.has(scope) || typeof scope.querySelectorAll !== "function") return;
      seen.add(scope);
      try {
        for (const node of Array.from(scope.querySelectorAll(selector))) found.push(node);
      } catch (_) {}
      let all = [];
      try {
        all = Array.from(scope.querySelectorAll("*"));
      } catch (_) {}
      for (const node of all) {
        const inner = node.shadowRoot || shadowHosts.get(node);
        if (inner) visit(inner);
      }
    };
    visit(root);
    return found;
  }

  function tryDeep(root, selectorList) {
    for (const selector of selectorList) {
      const found = deepQueryAll(root, selector);
      if (found.length) return found[0];
    }
    return null;
  }

  function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        const pending = navigator.clipboard.writeText(text);
        if (pending && typeof pending.catch === "function") pending.catch(() => {});
        return true;
      }
    } catch (_) {}
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      if (area.select) area.select();
      const ok = document.execCommand ? document.execCommand("copy") : false;
      area.remove();
      return Boolean(ok);
    } catch (_) {
      return false;
    }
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
    state.feedObserver = null;
  }

  function byId(id) {
    if (typeof document.getElementById !== "function") return null;
    return document.getElementById(id);
  }

  function queryAll(selector) {
    if (typeof document.querySelectorAll !== "function") return [];
    try {
      return Array.from(document.querySelectorAll(selector));
    } catch (_) {
      return [];
    }
  }

  function removeById(id) {
    const node = byId(id);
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

  // ---- Removal rules -------------------------------------------------------
  // Every rule is marker based. A post is only treated as promoted or
  // recommended when Reddit itself says so in an attribute or a label slot,
  // never because of words in its title or body. A container is never
  // removed while it holds a normal post, a comment or a form.

  function normalizeText(value) {
    return String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
  }

  function truthyMarker(value) {
    if (value === null || value === undefined) return false;
    const text = String(value).toLowerCase().trim();
    return text !== "" && text !== "false" && text !== "0" && text !== "no" && text !== "off";
  }

  function attrMap(node) {
    const map = {};
    if (node && node.attributes) {
      for (const attr of Array.from(node.attributes)) map[attr.name.toLowerCase()] = attr.value;
    }
    return map;
  }

  function hasBooleanMarker(map, keys) {
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(map, key)) continue;
      if (map[key] === "" || truthyMarker(map[key])) return true;
    }
    return false;
  }

  function promotedMarker(attrs) {
    const map = {};
    for (const key of Object.keys(attrs || {})) map[key.toLowerCase()] = attrs[key];
    const booleanMarkers = [
      "promoted",
      "is-promoted",
      "is_promoted",
      "sponsored",
      "is-sponsored",
      "is_sponsored",
      "data-promoted",
      "data-sponsored",
    ];
    if (hasBooleanMarker(map, booleanMarkers)) return true;
    for (const key of ["ad-id", "ad_id", "data-ad-id", "adserverimpressionid"]) {
      if (truthyMarker(map[key])) return true;
    }
    // Any attribute whose name says promoted or sponsored, but only when it is
    // a plain flag. A text value such as a label must never mark a post.
    for (const key of Object.keys(map)) {
      if (!/(^|[-_])(promoted|sponsored)([-_]|$)/.test(key)) continue;
      if (["", "true", "1", "yes"].includes(String(map[key]).toLowerCase().trim())) return true;
    }
    const type = normalizeText(map["post-type"] || map["post_type"] || map["data-type"]);
    return ["promoted", "sponsored", "ad", "advertisement", "promo"].includes(type);
  }

  function recommendedMarker(attrs) {
    const map = {};
    for (const key of Object.keys(attrs || {})) map[key.toLowerCase()] = attrs[key];
    const booleanMarkers = [
      "recommended",
      "is-recommended",
      "recommendation",
      "suggested",
      "is-suggested",
    ];
    if (hasBooleanMarker(map, booleanMarkers)) return true;
    if (normalizeText(map["recommendation-source"]) !== "") return true;
    const type = normalizeText(
      map["post-type"] || map["post_type"] || map["feed-element"] || map["data-type"]
    );
    return ["recommended", "recommendation", "suggested"].includes(type);
  }

  const HEADER_AD_WORDS = ["ad", "promoted", "sponsored"];
  const HEADER_CONTAINER_SELECTOR = [
    "[slot='credit-bar']",
    "[slot*='credit' i]",
    "[slot*='post-header' i]",
    "[slot*='post-meta' i]",
    "[data-testid*='credit-bar' i]",
    "[data-testid*='post-header' i]",
    "shreddit-post-credit-bar",
    "shreddit-post-header",
  ].join(", ");

  // A standalone Ad or Promoted label in the post header, also when the
  // header renders it inline after the author with a dash or dot separator.
  const HEADER_SEPARATOR = /^[-,\u2013\u2014.:;()\u2022\u00b7|]+$/;

  function headerLabelText(text) {
    const normalized = normalizeText(text);
    if (!normalized) return false;
    const parts = normalized.split(/\s+/).filter(Boolean);
    for (let index = 0; index < parts.length; index++) {
      const word = parts[index].replace(
        /^[-,\u2013\u2014.:;()\u2022\u00b7|]+|[-,\u2013\u2014.:;()\u2022\u00b7|]+$/g,
        ""
      );
      if (!HEADER_AD_WORDS.includes(word)) continue;
      if (parts.length === 1) return true;
      const prev = index > 0 ? parts[index - 1] : "";
      const next = index + 1 < parts.length ? parts[index + 1] : "";
      if (HEADER_SEPARATOR.test(prev) || HEADER_SEPARATOR.test(next)) return true;
    }
    return false;
  }

  function headerAdContainers(post) {
    const containers = [];
    try {
      if (post.matches && post.matches(HEADER_CONTAINER_SELECTOR)) containers.push(post);
      for (const node of Array.from(post.querySelectorAll(HEADER_CONTAINER_SELECTOR))) {
        containers.push(node);
      }
    } catch (_) {}
    if (containers.length) return containers;
    for (const node of Array.from(post.children || [])) {
      const slot = (node.getAttribute && node.getAttribute("slot")) || "";
      if (/title|text-body|media|comment|flair|award|thumbnail/i.test(slot)) continue;
      containers.push(node);
    }
    return containers;
  }

  function headerHasAdLabel(post) {
    if (!post || !post.isConnected) return false;
    for (const container of headerAdContainers(post)) {
      if (headerLabelText(container.textContent)) return true;
      let parts = [];
      try {
        parts = Array.from(container.querySelectorAll("span, a, div, p"));
      } catch (_) {}
      for (const node of parts) {
        if (node.children && node.children.length) continue;
        if (headerLabelText(node.textContent)) return true;
      }
      let labelled = [];
      try {
        labelled = Array.from(container.querySelectorAll("[aria-label], [title]"));
      } catch (_) {}
      for (const node of labelled) {
        if (
          headerLabelText(node.getAttribute("aria-label")) ||
          headerLabelText(node.getAttribute("title"))
        ) {
          return true;
        }
      }
    }
    return false;
  }

  function postContainerShape(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = node.tagName.toLowerCase();
    const testid = normalizeText(node.getAttribute("data-testid"));
    if (tag !== "shreddit-post" && testid !== "post-container") return false;
    if (!holdsOnlyOnePost(node)) return false;
    if (tag === "shreddit-post") return true;
    const attrs = attrMap(node);
    return Boolean(
      attrs.permalink ||
        attrs.author ||
        attrs["post-id"] ||
        attrs["comment-count"] !== undefined ||
        attrs.score !== undefined
    );
  }

  function isAdPost(post, settings) {
    if (!post || !post.isConnected) return false;
    const attrs = attrMap(post);
    if (promotedMarker(attrs)) return true;
    let label = null;
    try {
      label = post.querySelector(
        "[slot='promoted-label'], [slot='sponsored-label'], " +
          "[data-testid='promoted-label'], [data-testid='sponsored-label']"
      );
    } catch (_) {}
    if (label) return true;
    return headerHasAdLabel(post);
  }

  function isAwardControl(label) {
    const text = normalizeText(label).replace(/_/g, "-");
    if (!text) return false;
    return (
      /^((give|send|add)[- ])?(an?[- ]|reddit[- ])?awards?([- ]?(button|control))?$/.test(text) ||
      text === "award this post" ||
      text === "award this comment"
    );
  }

  function isNoiseControl(label) {
    const text = normalizeText(label);
    if (!text) return false;
    if (/(reply|edit|collapse)/.test(text)) return false;
    return /^(repost|crosspost)\b/.test(text);
  }

  function railHeadingKind(text) {
    const title = normalizeText(text);
    if (!title) return "";
    if (
      /^(trending|trending now|trending today|trending posts|trending on reddit)$/.test(title)
    ) {
      return "trending";
    }
    if (title === "happening now") return "happening-now";
    if (title === "community spotlight" || title === "spotlight") return "spotlight";
    if (
      /^(reddit )?premium$/.test(title) ||
      title === "premium upsell" ||
      title === "reddit premium membership"
    ) {
      return "premium";
    }
    if (title === "recommended communities" || title === "explore communities") {
      return "communities";
    }
    if (title === "sponsored" || title === "advertisement" || title === "promoted") {
      return "sponsored";
    }
    if (
      /^open (reddit )?in (the )?app$/.test(title) ||
      title === "get the app" ||
      title === "get reddit app"
    ) {
      return "open-in-app";
    }
    return "";
  }

  const PROTECTED_CONTAINERS = [
    "BODY",
    "HTML",
    "MAIN",
    "SHREDDIT-FEED",
    "SHREDDIT-POST",
    "SHREDDIT-COMMENT",
    "ASIDE",
  ];

  function isProtectedContainer(node) {
    if (!node || node.nodeType !== 1) return true;
    if (PROTECTED_CONTAINERS.includes(node.tagName)) return true;
    const role = (node.getAttribute("role") || "").toLowerCase();
    return role === "main" || role === "feed" || role === "complementary";
  }

  // True when the node holds anything the skin must never hide: a normal
  // post, a comment thread or a form.
  function containsNormalPost(node, settings) {
    if (!node || node.nodeType !== 1) return false;
    try {
      const selector = SELECTORS.post.join(",");
      for (const post of Array.from(node.querySelectorAll(selector))) {
        const attrs = attrMap(post);
        const promoted = settings.hide_promoted && (promotedMarker(attrs) || headerHasAdLabel(post));
        const recommended = settings.hide_recommended && recommendedMarker(attrs);
        if (!promoted && !recommended) return true;
      }
      if (node.querySelector("shreddit-comment, div.comment, form, textarea")) return true;
    } catch (_) {}
    return false;
  }

  function restoreRemovedNodes() {
    for (let i = state.removed.length - 1; i >= 0; i--) {
      const record = state.removed[i];
      try {
        const node = record.node;
        if (!node || node.isConnected || !record.parent) continue;
        if (record.next && record.next.parentNode === record.parent) {
          record.parent.insertBefore(node, record.next);
        } else {
          record.parent.appendChild(node);
        }
      } catch (_) {}
    }
    state.removed = [];
  }

  function restoreStaticNodes() {
    for (let i = state.hiddenStatic.length - 1; i >= 0; i--) {
      const record = state.hiddenStatic[i];
      try {
        if (record.node) {
          record.node.hidden = record.hidden;
          record.node.removeAttribute("data-rddtwnd-removed");
        }
      } catch (_) {}
    }
    state.hiddenStatic = [];
    for (const node of queryAll("[data-rddtwnd-removed]")) {
      node.removeAttribute("data-rddtwnd-removed");
    }
  }

  function resetRemovalMarks() {
    restoreRemovedNodes();
    restoreStaticNodes();
    for (const node of queryAll("[data-rddtwnd-award]")) {
      node.removeAttribute("data-rddtwnd-award");
      node.removeAttribute("aria-disabled");
    }
    for (const node of queryAll("[data-rddtwnd-noise]")) {
      node.removeAttribute("data-rddtwnd-noise");
    }
  }

  // True when a node holds at most one post element and no comment or form.
  function holdsOnlyOnePost(node) {
    try {
      if (node.querySelectorAll(SELECTORS.post.join(",")).length > 1) return false;
      return !node.querySelector("shreddit-comment, div.comment, form, textarea");
    } catch (_) {
      return false;
    }
  }

  function removeFeedNode(node, reason, adPost) {
    if (!node || node.nodeType !== 1 || !node.parentNode) return false;
    const settings = state.settings;
    if (!settings || !settings.enabled) return false;
    if (containsNormalPost(node, settings)) {
      // An element named as an ad post holds the ad itself, which Reddit may
      // render through one nested post element. That one is still the ad.
      if (!(adPost && holdsOnlyOnePost(node))) {
        diag.declined += 1;
        return false;
      }
    }
    const chrome = state.chrome.get(node);
    if (chrome) {
      if (chrome.header && chrome.header.parentNode) chrome.header.remove();
      if (chrome.actions && chrome.actions.parentNode) chrome.actions.remove();
      state.chromeNodes = state.chromeNodes.filter(
        (entry) => entry !== chrome.header && entry !== chrome.actions
      );
      state.chrome.delete(node);
    }
    let target = node;
    const parent = node.parentNode;
    if (parent && !isProtectedContainer(parent) && parent !== document.body) {
      let others = 0;
      for (const child of Array.from(parent.childNodes)) {
        if (child === node) continue;
        if (child.nodeType === 3 && child.textContent.trim() === "") continue;
        if (child.nodeType === 8) continue;
        if (child.nodeType === 1) {
          if (child.hasAttribute("data-rddtwnd")) continue;
          if (chrome && (child === chrome.header || child === chrome.actions)) continue;
          if (["SCRIPT", "STYLE", "TEMPLATE"].includes(child.tagName)) continue;
        }
        others += 1;
        break;
      }
      if (others === 0) target = parent;
    }
    const targetParent = target.parentNode;
    if (!targetParent) return false;
    const next = target.nextSibling;
    target.remove();
    state.removed.push({ node: target, parent: targetParent, next, reason });
    state.pendingPosts = state.pendingPosts.filter((entry) => entry !== node);
    state.pendingComments = state.pendingComments.filter((entry) => entry !== node);
    return true;
  }

  function hideStaticNode(node, reason) {
    if (!node || node.nodeType !== 1) return false;
    if (node.hasAttribute("data-rddtwnd")) return false;
    const settings = state.settings;
    if (!settings || !settings.enabled) return false;
    if (containsNormalPost(node, settings)) return false;
    if (node.getAttribute("data-rddtwnd-removed") === reason) return true;
    if (!node.hasAttribute("data-rddtwnd-removed")) {
      state.hiddenStatic.push({ node, hidden: Boolean(node.hidden) });
    }
    node.hidden = true;
    node.setAttribute("data-rddtwnd-removed", reason);
    return true;
  }

  function markDisplayOnly(node) {
    if (!node || node.nodeType !== 1 || node.hasAttribute("data-rddtwnd")) return;
    if (node.getAttribute("data-rddtwnd-award") === "display") return;
    node.setAttribute("data-rddtwnd-award", "display");
    node.setAttribute("aria-disabled", "true");
  }

  function markAwardsAndNoise(container, includeNoise) {
    if (!container || container.nodeType !== 1) return;
    try {
      const controls = Array.from(container.querySelectorAll(SELECTORS.removal.controls));
      for (const control of controls) {
        if (control.hasAttribute("data-rddtwnd")) continue;
        const labels = [
          control.getAttribute("aria-label"),
          control.getAttribute("title"),
          control.getAttribute("data-testid"),
          control.textContent,
        ];
        if (labels.some((label) => isAwardControl(label))) {
          markDisplayOnly(control);
          continue;
        }
        if (includeNoise && labels.some((label) => isNoiseControl(label))) {
          control.setAttribute("data-rddtwnd-noise", "hidden");
        }
      }
      const icons = Array.from(container.querySelectorAll(SELECTORS.removal.awardIcons));
      for (const icon of icons) {
        if (icon.hasAttribute("data-rddtwnd")) continue;
        markDisplayOnly(icon);
      }
    } catch (_) {}
  }

  function applyRemovalToPost(post, settings) {
    if (!post || !post.isConnected) return false;
    const attrs = attrMap(post);
    if (settings.hide_promoted) {
      if (promotedMarker(attrs)) return removeFeedNode(post, "promoted");
      let label = null;
      try {
        label = post.querySelector(
          "[slot='promoted-label'], [slot='sponsored-label'], " +
            "[data-testid='promoted-label'], [data-testid='sponsored-label']"
        );
      } catch (_) {}
      if (label) return removeFeedNode(post, "promoted");
      if (headerHasAdLabel(post)) {
        if (postContainerShape(post)) return removeFeedNode(post, "promoted-header");
        if (!state.declinedAd.has(post)) {
          state.declinedAd.add(post);
          diag.declined += 1;
        }
      }
    }
    if (settings.hide_recommended && recommendedMarker(attrs)) {
      return removeFeedNode(post, "recommended");
    }
    return false;
  }

  function hideRailHeadings(root, settings) {
    if (!root || root.nodeType !== 1) return;
    const railSelector = SELECTORS.removal.railContainer;
    const containers = [];
    try {
      if (safeMatches(root, railSelector)) containers.push({ rail: root, scope: root });
      const owningRail = root.closest ? root.closest(railSelector) : null;
      if (owningRail && !containers.length) {
        containers.push({ rail: owningRail, scope: root });
      }
      for (const rail of Array.from(root.querySelectorAll(railSelector))) {
        containers.push({ rail, scope: rail });
      }
    } catch (_) {
      return;
    }
    if (!containers.length) return;
    const seen = new Set();
    for (const entry of containers) {
      const rail = entry.rail;
      const scope = entry.scope;
      let headings = [];
      try {
        if (scope !== rail) {
          if (safeMatches(scope, SELECTORS.removal.headings)) headings.push(scope);
          headings = headings.concat(
            Array.from(scope.querySelectorAll(SELECTORS.removal.headings))
          );
        } else {
          headings = Array.from(rail.querySelectorAll(SELECTORS.removal.headings));
        }
      } catch (_) {
        continue;
      }
      for (const heading of headings) {
        if (seen.has(heading)) continue;
        seen.add(heading);
        if (heading.closest("[data-rddtwnd]")) continue;
        const kind = railHeadingKind(heading.textContent);
        if (!kind) continue;
        const isAdKind = kind === "sponsored";
        if (isAdKind && !settings.hide_promoted) continue;
        if (!isAdKind && !settings.hide_rail_clutter) continue;
        let box = heading;
        for (let step = 0; step < 6; step++) {
          const parent = box.parentElement;
          if (!parent || parent === rail || safeMatches(parent, railSelector)) break;
          if (PROTECTED_CONTAINERS.includes(parent.tagName)) break;
          if (containsNormalPost(parent, settings)) break;
          box = parent;
        }
        if (box === rail || containsNormalPost(box, settings)) continue;
        hideStaticNode(box, isAdKind ? "promoted-ad" : "rail-" + kind);
      }
    }
  }

  function hideOpenInApp(root, settings) {
    if (!root || root.nodeType !== 1) return;
    try {
      for (const selector of SELECTORS.removal.banners) {
        if (safeMatches(root, selector)) hideStaticNode(root, "open-in-app");
        for (const node of Array.from(root.querySelectorAll(selector))) {
          hideStaticNode(node, "open-in-app");
        }
      }
      const controls = [];
      if (safeMatches(root, "a, button, [role='button']")) controls.push(root);
      const found = Array.from(root.querySelectorAll("a, button, [role='button']"));
      for (const control of controls.concat(found)) {
        if (control.closest("[data-rddtwnd]")) continue;
        const label = normalizeText(control.textContent);
        if (!/^(open (reddit )?in (the )?app|get the app|get reddit app)$/.test(label)) {
          continue;
        }
        const container = control.closest(
          "[data-testid*='banner' i], [class*='banner' i], [class*='promo' i], " +
            "aside, [role='complementary']"
        );
        if (!container || container === control) continue;
        hideStaticNode(container, "open-in-app");
      }
    } catch (_) {}
  }

  // Elements Reddit names as ads. The tag name is split at dashes and one of
  // the parts must be ad, ads, promoted, sponsored or advertisement, so
  // shreddit-ad-post and shreddit-post-ad match and header, load or thread do
  // not. A dated list of exact tags missed new names; this follows the naming.
  const AD_TAG_WORD = /(^|-)(ad|ads|adid|promoted|sponsored|advertisement)(-|$)/i;

  function isAdTagName(tagName) {
    const tag = String(tagName || "").toLowerCase();
    return tag.indexOf("-") !== -1 && AD_TAG_WORD.test(tag);
  }

  function removeAdElement(node) {
    const parts = node.tagName.toLowerCase().split("-");
    if (parts.includes("post")) return removeFeedNode(node, "promoted", true);
    return hideStaticNode(node, "promoted-ad");
  }

  function removeAdTags(root) {
    if (!root || root.nodeType !== 1) return;
    let nodes = [];
    try {
      nodes = Array.from(root.querySelectorAll("*"));
    } catch (_) {
      return;
    }
    for (const node of nodes) {
      if (!isAdTagName(node.tagName) || node.hasAttribute("data-rddtwnd")) continue;
      removeAdElement(node);
    }
  }

  function applyRemovalToRoot(root, settings) {
    if (!root || root.nodeType !== 1 || !root.isConnected) return;
    if (root.hasAttribute("data-rddtwnd")) return;
    const selectors = SELECTORS.removal.promotedTags.concat(
      SELECTORS.removal.adBoxes,
      SELECTORS.removal.clutterBoxes,
      SELECTORS.removal.banners
    );
    const visit = (node) => {
      if (!node || node.nodeType !== 1 || node.hasAttribute("data-rddtwnd")) return;
      const matchesAny = (list) => list.some((selector) => safeMatches(node, selector));
      if (settings.hide_promoted && isAdTagName(node.tagName)) {
        removeAdElement(node);
        return;
      }
      if (settings.hide_promoted && matchesAny(SELECTORS.removal.promotedTags)) {
        removeFeedNode(node, "promoted");
        return;
      }
      if (settings.hide_promoted && matchesAny(SELECTORS.removal.adBoxes)) {
        hideStaticNode(node, "promoted-ad");
        return;
      }
      if (settings.hide_rail_clutter && matchesAny(SELECTORS.removal.clutterBoxes)) {
        hideStaticNode(node, "rail-clutter");
        return;
      }
      if (settings.hide_rail_clutter && matchesAny(SELECTORS.removal.banners)) {
        hideStaticNode(node, "open-in-app");
      }
    };
    visit(root);
    try {
      for (const selector of selectors) {
        for (const node of Array.from(root.querySelectorAll(selector))) visit(node);
      }
    } catch (_) {}
    if (settings.hide_promoted) removeAdTags(root);
    if (settings.hide_promoted || settings.hide_rail_clutter) {
      hideRailHeadings(root, settings);
    }
    if (settings.hide_rail_clutter) hideOpenInApp(root, settings);
  }

  function applyRemovals(settings) {
    resetRemovalMarks();
    diag.declined = 0;
    const hidePromoted = settings.hide_promoted !== false;
    const hideClutter = settings.hide_rail_clutter !== false;
    const hideRecommended = settings.hide_recommended !== false;
    const active = Object.assign({}, settings, {
      hide_promoted: hidePromoted,
      hide_rail_clutter: hideClutter,
      hide_recommended: hideRecommended,
    });
    const hideAll = (selectorList, reason) => {
      for (const selector of selectorList) {
        try {
          for (const node of Array.from(document.querySelectorAll(selector))) {
            hideStaticNode(node, reason);
          }
        } catch (_) {}
      }
    };
    if (hidePromoted) {
      for (const selector of SELECTORS.removal.promotedTags) {
        try {
          for (const node of Array.from(document.querySelectorAll(selector))) {
            removeFeedNode(node, "promoted");
          }
        } catch (_) {}
      }
      hideAll(SELECTORS.removal.adBoxes, "promoted-ad");
      removeAdTags(document.body || document.documentElement);
    }
    if (hideClutter) hideAll(SELECTORS.removal.clutterBoxes, "rail-clutter");
    for (const post of allPosts()) {
      if (applyRemovalToPost(post, active)) continue;
      markAwardsAndNoise(post, true);
    }
    for (const comment of allComments()) {
      markAwardsAndNoise(comment, false);
    }
    if (document.body && (hidePromoted || hideClutter)) {
      hideRailHeadings(document.body, active);
    }
    if (document.body && hideClutter) hideOpenInApp(document.body, active);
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
    removeRecentHooks();
    restoreAllMedia();
    clearChrome();
    resetRemovalMarks();
    state.pendingPosts = [];
    state.pendingComments = [];
    state.pendingRoots = [];
    state.prefNew = [];
    state.needsSortRefresh = null;
    state.internalNav = false;
    removeById("rddtwnd-style");
    removeById("rddtwnd-dock");
    removeById("rddtwnd-switcher-trigger");
    removeById("rddtwnd-thread-nav");
    removeById("rddtwnd-portrait-bar");
    removeById("rddtwnd-portrait-button");
    closeSwitcher();
    closeMedia();
    pauseActivePlayer();
    if (state.listenersAttached) {
      document.removeEventListener("click", onCaptureClick, true);
      document.removeEventListener("keydown", onShortcutKey, true);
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
    for (const node of queryAll(".rddtwnd-focused")) {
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
    const storedPrefs =
      settings && settings.subreddit_prefs && typeof settings.subreddit_prefs === "object"
        ? settings.subreddit_prefs
        : {};
    merged.subreddit_prefs = Object.assign({}, storedPrefs);
    const pending = readPendingPrefs();
    let pendingChanged = false;
    for (const name of Object.keys(pending)) {
      const wanted = pending[name];
      const stored =
        storedPrefs[name] && typeof storedPrefs[name] === "object" ? storedPrefs[name] : {};
      const unconfirmed = {};
      if (wanted.view && stored.view !== wanted.view) unconfirmed.view = wanted.view;
      if (wanted.sort && stored.sort !== wanted.sort) unconfirmed.sort = wanted.sort;
      if (Object.keys(unconfirmed).length) {
        merged.subreddit_prefs[name] = Object.assign({}, stored, unconfirmed);
        state.prefNew.push(Object.assign({ subreddit: name }, unconfirmed));
      } else {
        delete pending[name];
        pendingChanged = true;
      }
    }
    if (pendingChanged) writePendingPrefs(pending);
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
/* Portrait layout: no left navigation, no right rail, compact top bar, full
   width cards, the action bar on every card and readable text. */
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] nav:not(.rddtwnd-portrait-bar),
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] aside,
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] [role="complementary"],
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] [data-testid="left-nav"],
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] [data-testid*="left-nav"],
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] [data-testid*="right-rail"],
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] [data-testid*="sidebar"],
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] #left-sidebar {
  display: none !important;
}
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] header {
  min-height: 0 !important;
  max-height: 48px !important;
  padding-top: 4px !important;
  padding-bottom: 4px !important;
  overflow: hidden !important;
}
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] body {
  padding-bottom: 72px !important;
  font-size: 15px;
}
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] shreddit-post,
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] [data-rddtwnd-card] {
  width: 100% !important;
  max-width: 100% !important;
  margin-left: 0 !important;
  margin-right: 0 !important;
}
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] .rddtwnd-card-header,
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] .rddtwnd-actions {
  max-width: 100% !important;
  width: 100%;
}
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] .rddtwnd-actions {
  display: flex !important;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px;
}
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] shreddit-post h1,
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] shreddit-post h2,
:root[data-rddtwnd="on"][data-rddtwnd-portrait="on"] shreddit-post h3 {
  font-size: 1.05rem !important;
  line-height: 1.35 !important;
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
/* One action bar: Reddit's native action row is hidden so the skin row is
   the only bar on a card and every control in it stays clickable. */
:root[data-rddtwnd="on"] shreddit-post [slot="post-actions"],
:root[data-rddtwnd="on"] shreddit-post [data-testid="post-actions"],
:root[data-rddtwnd="on"] shreddit-post [data-testid="post-action-bar"],
:root[data-rddtwnd="on"] shreddit-post shreddit-post-action-bar,
:root[data-rddtwnd="on"] shreddit-post shreddit-post-actions,
:root[data-rddtwnd="on"] shreddit-post post-action-bar,
:root[data-rddtwnd="on"] shreddit-post #post-actions {
  display: none !important;
}
/* Visible play affordance for paused media whose own controls are hidden. */
.rddtwnd-media-gate {
  position: fixed;
  z-index: 2147483645;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 56px;
  height: 36px;
  padding: 0 14px;
  margin: 0;
  border-radius: 999px;
  border: 1px solid var(--rddtwnd-border);
  background: color-mix(in srgb, var(--rddtwnd-bg) 86%, transparent);
  color: var(--rddtwnd-text);
  font: 600 13px/1 "Segoe UI", system-ui, sans-serif;
  cursor: pointer;
  transform: translate(-50%, -50%);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
}
.rddtwnd-media-gate:hover {
  border-color: var(--rddtwnd-accent);
}
.rddtwnd-media-gate:focus-visible {
  outline: 2px solid var(--rddtwnd-accent);
  outline-offset: 2px;
}
/* Views: list and small card layouts, plus the large media two column card as
   the default desktop card. */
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
:root[data-rddtwnd="on"] [data-rddtwnd-hidden],
:root[data-rddtwnd="on"] [hidden][data-rddtwnd-removed],
:root[data-rddtwnd="on"] [data-rddtwnd-removed] {
  display: none !important;
}
:root[data-rddtwnd="on"] [data-rddtwnd-award="display"] {
  pointer-events: none !important;
  cursor: default !important;
}
:root[data-rddtwnd="on"] [data-rddtwnd-noise="hidden"] {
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
/* Blur until click: NSFW and spoiler. Spoiler titles, body text and media all
   stay hidden until the post itself is revealed. */
:root[data-rddtwnd="on"] [data-rddtwnd-blurred] img,
:root[data-rddtwnd="on"] [data-rddtwnd-blurred] video,
:root[data-rddtwnd="on"] [data-rddtwnd-blurred] shreddit-media-poster {
  filter: blur(24px);
  transition: filter 160ms ease-out;
}
:root[data-rddtwnd="on"] [data-rddtwnd-blurred] shreddit-title,
:root[data-rddtwnd="on"] [data-rddtwnd-blurred] [slot="title"],
:root[data-rddtwnd="on"] [data-rddtwnd-blurred] [slot="text-body"] {
  filter: blur(8px);
  user-select: none;
  transition: filter 160ms ease-out;
}
:root[data-rddtwnd="on"] [data-rddtwnd-blurred].rddtwnd-revealed img,
:root[data-rddtwnd="on"] [data-rddtwnd-blurred].rddtwnd-revealed video,
:root[data-rddtwnd="on"] [data-rddtwnd-blurred].rddtwnd-revealed shreddit-media-poster,
:root[data-rddtwnd="on"] [data-rddtwnd-blurred].rddtwnd-revealed shreddit-title,
:root[data-rddtwnd="on"] [data-rddtwnd-blurred].rddtwnd-revealed [slot="title"],
:root[data-rddtwnd="on"] [data-rddtwnd-blurred].rddtwnd-revealed [slot="text-body"] {
  filter: none;
  user-select: auto;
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
/* Desktop quick controls docked at the bottom edge, clear of Reddit's
   header controls: search, create, chat, inbox and profile. */
.rddtwnd-dock {
  position: fixed;
  right: 14px;
  bottom: 18px;
  z-index: 2147483644;
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  font-family: "Segoe UI", system-ui, sans-serif;
}
:root[data-rddtwnd-left-handed="on"] .rddtwnd-dock {
  right: auto;
  left: 14px;
}
:root[data-rddtwnd-portrait="on"] .rddtwnd-dock {
  display: none;
}
.rddtwnd-dock button {
  position: static;
  min-height: 44px;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid var(--rddtwnd-border);
  background: var(--rddtwnd-surface);
  color: var(--rddtwnd-text);
  font: 600 13px/1.2 "Segoe UI", system-ui, sans-serif;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
}
.rddtwnd-dock button:hover {
  border-color: var(--rddtwnd-accent);
}
.rddtwnd-dock button:focus-visible {
  outline: 2px solid var(--rddtwnd-accent);
  outline-offset: 2px;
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
  bottom: 74px;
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
.rddtwnd-portrait-bar select {
  appearance: auto;
  background: var(--rddtwnd-surface);
  color: var(--rddtwnd-text);
  border: 1px solid var(--rddtwnd-border);
  border-radius: 10px;
  min-width: 96px;
  min-height: 44px;
  padding: 0 6px;
  font: 500 11px/1.2 "Segoe UI", system-ui, sans-serif;
  cursor: pointer;
}
.rddtwnd-portrait-bar select:focus-visible {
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
    let style = byId("rddtwnd-style");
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
    html.dataset.rddtwndView = activeView(settings);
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

  // Per-subreddit view and sort memory. The shell drains takeSubredditPrefs
  // through ExecuteScript on its timer, like the read ids. A choice also goes
  // into localStorage until the shell confirms it in the next settings push,
  // so a navigation fired right after a choice carries it into the next page.
  const PENDING_PREFS_KEY = "rddtwnd.subredditPrefs";

  function readPendingPrefs() {
    try {
      if (!window.localStorage) return {};
      const raw = window.localStorage.getItem(PENDING_PREFS_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const clean = {};
      for (const name of Object.keys(parsed)) {
        const entry = parsed[name];
        if (!entry || typeof entry !== "object") continue;
        const value = {};
        if (VIEW_OPTIONS.some(([option]) => option === entry.view)) value.view = entry.view;
        if (entry.sort === "new" || entry.sort === "stock") value.sort = entry.sort;
        if (value.view || value.sort) clean[name] = value;
      }
      return clean;
    } catch (_) {
      return {};
    }
  }

  function writePendingPrefs(pending) {
    try {
      if (!window.localStorage) return;
      if (pending && Object.keys(pending).length) {
        window.localStorage.setItem(PENDING_PREFS_KEY, JSON.stringify(pending));
      } else {
        window.localStorage.removeItem(PENDING_PREFS_KEY);
      }
    } catch (_) {}
  }

  function rememberSubredditPref(name, patch) {
    const settings = state.settings;
    if (!settings || !name) return;
    const prefs = (settings.subreddit_prefs = settings.subreddit_prefs || {});
    const current = prefs[name] && typeof prefs[name] === "object" ? prefs[name] : {};
    prefs[name] = Object.assign({}, current, patch);
    const pending = readPendingPrefs();
    pending[name] = Object.assign({}, pending[name] || {}, patch);
    writePendingPrefs(pending);
    state.prefNew.push(Object.assign({ subreddit: name }, patch));
  }

  function takeSubredditPrefs() {
    const prefs = state.prefNew.slice();
    state.prefNew = [];
    return prefs;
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
      link.href = "https://www.reddit.com/r/" + encodeURIComponent(subreddit) + "/";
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
      button.addEventListener("click", (event) => {
        if (event) event.stopPropagation();
      });
      if (type === "vote") {
        button.textContent = "Upvote" + (score ? " " + score : "");
        button.setAttribute("aria-label", "Upvote");
        button.addEventListener("click", () => {
          button.classList.toggle("rddtwnd-voted");
          const vote = tryDeep(post, [
            "faceplate-upvote-button button",
            "shreddit-post-vote button",
            "button[aria-label*='upvote' i]",
          ]);
          if (vote) vote.click();
        });
      } else if (type === "comments") {
        button.textContent = "Comments" + (commentCount ? " " + commentCount : "");
        button.setAttribute("aria-label", "Open comments");
        button.addEventListener("click", () => {
          const href = permalink
            ? new URL(permalink, "https://www.reddit.com").href
            : postHref(post) || window.location.href;
          window.location.href = href;
        });
      } else if (type === "share") {
        button.textContent = "Share";
        button.setAttribute("aria-label", "Copy link");
        button.addEventListener("click", () => {
          const url = permalink
            ? new URL(permalink, "https://www.reddit.com").href
            : postHref(post) || window.location.href;
          copyText(url);
          button.textContent = "Copied";
          window.setTimeout(() => {
            button.textContent = "Share";
          }, 1200);
        });
      } else if (type === "save") {
        button.textContent = "Save";
        button.setAttribute("aria-label", "Save post");
        button.addEventListener("click", () => {
          const save = tryDeep(post, [
            "shreddit-save-button button",
            "button[aria-label*='save' i]",
          ]);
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
          const menu = tryDeep(post, [
            "shreddit-overflow-menu",
            "button[aria-label*='overflow' i]",
            "button[aria-label*='more actions' i]",
          ]);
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
    post.setAttribute("data-rddtwnd-card", activeView(settings));
    hideNativeActionsInRoot(post.shadowRoot || shadowHosts.get(post));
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
    post.classList.remove("rddtwnd-reveal", "rddtwnd-revealed");
    post.removeAttribute("data-rddtwnd-blurred");
    post.removeAttribute("data-rddtwnd-label");
    if (spoiler || (nsfw && settings.nsfw_blur)) {
      post.classList.add("rddtwnd-reveal");
      post.setAttribute("data-rddtwnd-blurred", spoiler ? "spoiler" : "nsfw");
      post.setAttribute("data-rddtwnd-label", (spoiler ? "Spoiler" : "NSFW") + ", click to show");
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
    state.pendingRoots = [];
    const settings = state.settings;
    if (!settings || !settings.enabled) return;
    applyRemovals(settings);
    for (const post of allPosts()) {
      decoratePost(post, settings);
      if (state.chrome.has(post)) applyPostStates(post);
    }
    for (const comment of allComments()) {
      decorateComment(comment);
    }
    applyMediaPolicy(settings);
    ensureThreadNav();
    noteDiagnostics();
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
      state.pendingRoots = [];
      return;
    }
    const posts = state.pendingPosts;
    const comments = state.pendingComments;
    const roots = state.pendingRoots;
    state.pendingPosts = [];
    state.pendingComments = [];
    state.pendingRoots = [];
    for (const post of posts) {
      if (!post.isConnected) continue;
      try {
        if (applyRemovalToPost(post, settings)) continue;
        decoratePost(post, settings);
        if (state.chrome.has(post)) applyPostStates(post);
        markAwardsAndNoise(post, true);
      } catch (_) {}
    }
    for (const comment of comments) {
      if (!comment.isConnected) continue;
      try {
        decorateComment(comment);
        markAwardsAndNoise(comment, false);
      } catch (_) {}
    }
    for (const root of roots) {
      try {
        applyRemovalToRoot(root, settings);
      } catch (_) {}
    }
    const media = state.media;
    const mediaRoots = roots.concat(media ? media.pending : []);
    if (media) media.pending = [];
    for (const root of mediaRoots) {
      if (!root || root.isConnected === false) continue;
      try {
        applyMediaPolicy(settings, root);
      } catch (_) {}
    }
    ensureThreadNav();
    noteDiagnostics();
  }

  function scheduleScan() {
    if (state.scanScheduled) return;
    state.scanScheduled = true;
    window.requestAnimationFrame(flushPending);
  }

  function observeFeed() {
    if (state.feedObserver) return;
    const observer = new MutationObserver((mutations) => {
      const settings = state.settings;
      if (!settings || !settings.enabled) return;
      for (const mutation of mutations) {
        try {
          for (const node of mutation.addedNodes) {
            if (node.nodeType === 1 && !node.hasAttribute("data-rddtwnd")) {
              state.pendingRoots.push(node);
            }
            collectAdded(node, settings);
          }
        } catch (_) {}
      }
      if (
        state.pendingPosts.length ||
        state.pendingComments.length ||
        state.pendingRoots.length
      ) {
        scheduleScan();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    state.observers.push(observer);
    state.feedObserver = observer;
  }

  function currentSubreddit() {
    let pathname = (window.location && window.location.pathname) || "";
    pathname = pathname.replace(/\/+$/, "");
    const segments = pathname.split("/").filter(Boolean);
    if (segments.length !== 2 && segments.length !== 3) return null;
    if (segments[0].toLowerCase() !== "r") return null;
    if (
      segments.length === 3 &&
      !/^(new|hot|top|rising|controversial|best)$/i.test(segments[2])
    ) {
      return null;
    }
    let name;
    try {
      name = decodeURIComponent(segments[1]).toLowerCase();
    } catch (_) {
      return null;
    }
    return /^[a-z0-9_]{2,30}$/.test(name) ? name : null;
  }

  function subredditPref(settings, name) {
    if (!settings || !name) return null;
    const prefs = settings.subreddit_prefs;
    if (!prefs || typeof prefs !== "object") return null;
    const entry = prefs[name];
    return entry && typeof entry === "object" ? entry : null;
  }

  function sortForSubreddit(settings, name) {
    const pref = subredditPref(settings, name);
    if (pref && (pref.sort === "new" || pref.sort === "stock")) return pref.sort;
    return settings && settings.feed_sort === "stock" ? "stock" : "new";
  }

  function currentSortPath(name) {
    if (name) {
      const pref = subredditPref(state.settings, name);
      if (pref && (pref.sort === "new" || pref.sort === "stock")) {
        return pref.sort === "new" ? "new/" : "";
      }
    }
    return state.settings && state.settings.feed_sort === "new" ? "new/" : "";
  }

  function viewForSubreddit(settings, name) {
    const pref = subredditPref(settings, name);
    if (pref && VIEW_OPTIONS.some(([value]) => value === pref.view)) return pref.view;
    if (state.localView) return state.localView;
    return settings.view;
  }

  function activeView(settings) {
    return viewForSubreddit(settings, currentSubreddit());
  }

  // Remembered sort for the subreddit a URL is about to open, if any. Only a
  // plain /r/<name> feed carries a memory; home, search and posts use the
  // global setting.
  function prefSortForUrl(settings, input) {
    let url;
    try {
      url = new URL(input);
    } catch (_) {
      return null;
    }
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length !== 2 || segments[0].toLowerCase() !== "r") return null;
    const pref = subredditPref(settings, segments[1].toLowerCase());
    return pref && (pref.sort === "new" || pref.sort === "stock") ? pref.sort : null;
  }

  function applyRoute() {
    const settings = state.settings;
    if (!settings || !settings.enabled) return;
    const subreddit = currentSubreddit();
    const view = activeView(settings);
    writeFlags(settings);
    const html = document.documentElement;
    if (html) {
      html.dataset.rddtwndSort = subreddit
        ? sortForSubreddit(settings, subreddit)
        : settings.feed_sort;
    }
    for (const post of allPosts()) post.setAttribute("data-rddtwnd-card", view);
    const select = byId("rddtwnd-portrait-view");
    if (select) select.value = view;
    const pending = readPendingPrefs();
    const pendingSort = subreddit && pending[subreddit] ? pending[subreddit].sort : null;
    const pathname = (window.location && window.location.pathname) || "";
    const base = subreddit ? "https://www.reddit.com/r/" + encodeURIComponent(subreddit) + "/" : "";
    if (
      subreddit &&
      pendingSort === "stock" &&
      /^\/r\/[^/]+\/new\/?$/i.test(pathname) &&
      state.needsSortRefresh !== subreddit
    ) {
      state.needsSortRefresh = subreddit;
      try {
        state.internalNav = true;
        if (window.history && typeof window.history.replaceState === "function") {
          window.history.replaceState(null, "", base);
        }
      } catch (_) {
      } finally {
        state.internalNav = false;
      }
    } else if (subreddit && state.needsSortRefresh === subreddit) {
      const pref = subredditPref(settings, subreddit);
      if (!pendingSort && pref && pref.sort === "stock") {
        state.needsSortRefresh = null;
        try {
          window.location.href = base;
        } catch (_) {}
      }
    }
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
    const existing = byId("rddtwnd-switcher");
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
      window.location.href =
        "https://www.reddit.com/r/" + encodeURIComponent(name) + "/" + currentSortPath(name);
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
    const existing = byId("rddtwnd-media");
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

  // Shared bottom dock for the desktop quick controls. It stays clear of
  // Reddit's header controls and is not created in portrait mode, where the
  // bottom bar owns the switcher and the portrait toggle.
  function ensureDock() {
    let dock = byId("rddtwnd-dock");
    if (!dock && document.body) {
      dock = document.createElement("div");
      dock.id = "rddtwnd-dock";
      dock.className = "rddtwnd-dock";
      dock.setAttribute("data-rddtwnd", "ui");
      document.body.appendChild(dock);
    }
    return dock;
  }

  // Subreddit switcher trigger, desktop layout only (the portrait bottom bar
  // owns the switcher in portrait mode).
  function ensureSwitcherTrigger(settings) {
    const existing = byId("rddtwnd-switcher-trigger");
    if (settings.portrait) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;
    const dock = ensureDock();
    if (!dock) return;
    const button = document.createElement("button");
    button.type = "button";
    button.id = "rddtwnd-switcher-trigger";
    button.className = "rddtwnd-switcher-trigger";
    button.setAttribute("data-rddtwnd", "ui");
    button.textContent = "Subreddits";
    button.setAttribute("aria-label", "Open the subreddit quick switcher");
    button.addEventListener("click", () => openSwitcher(state.settings || settings));
    dock.appendChild(button);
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
    const existing = byId("rddtwnd-thread-nav");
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

  const VIEW_OPTIONS = [
    ["list", "List"],
    ["small_card", "Small card"],
    ["large_card_fixed", "Large card (fixed)"],
    ["large_card_full", "Large card (full)"],
    ["gallery", "Gallery"],
    ["cards2", "Two columns"],
  ];

  function setLocalView(view) {
    const settings = state.settings;
    if (!settings || !VIEW_OPTIONS.some(([value]) => value === view)) return;
    state.localView = view;
    settings.view = view;
    const subreddit = currentSubreddit();
    if (subreddit) rememberSubredditPref(subreddit, { view: view });
    writeFlags(settings);
    writeStyle(settings);
    for (const post of allPosts()) post.setAttribute("data-rddtwnd-card", view);
  }

  function ensurePortraitBar(settings) {
    const existing = byId("rddtwnd-portrait-bar");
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
    const view = document.createElement("select");
    view.id = "rddtwnd-portrait-view";
    view.setAttribute("aria-label", "View type");
    view.title = "View type";
    for (const [value, label] of VIEW_OPTIONS) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      view.appendChild(option);
    }
    view.value = activeView(settings);
    view.addEventListener("change", () => setLocalView(view.value));
    bar.appendChild(view);
    document.body.appendChild(bar);
  }

  function ensurePortraitButton(settings) {
    const existing = byId("rddtwnd-portrait-button");
    if (!settings.enabled || settings.portrait) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;
    const dock = ensureDock();
    if (!dock) return;
    const button = document.createElement("button");
    button.type = "button";
    button.id = "rddtwnd-portrait-button";
    button.className = "rddtwnd-portrait-button";
    button.setAttribute("data-rddtwnd", "ui");
    button.textContent = "Portrait";
    button.title = "Switch to portrait mode (Ctrl+Alt+P)";
    button.setAttribute("aria-label", "Switch to portrait mode");
    button.addEventListener("click", () => sendPageAction("portrait"));
    dock.appendChild(button);
  }

  // The single entry point the shell calls with fresh settings. Startup state
  // arrives inline in INITIAL; live updates arrive through ExecuteScript.
  function apply(payload) {
    const source = payload && payload.settings ? payload.settings : payload;
    const settings = setup(source);
    settings.portrait = Boolean(payload && payload.portrait);
    // A view picked from the portrait bar lives for this page session. A view
    // pushed from settings or the tray differs from the last pushed value and
    // replaces it, while unrelated pushes (portrait, read state) keep it.
    const incomingView = settings.view;
    if (state.lastShellView === null || incomingView !== state.lastShellView) {
      state.lastShellView = incomingView;
      state.localView = incomingView;
    }
    if (state.localView) settings.view = state.localView;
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
    installRecentHooks(settings);
    if (!state.listenersAttached) {
      document.addEventListener("click", onCaptureClick, true);
      document.addEventListener("keydown", onShortcutKey, true);
      state.listenersAttached = true;
    }
    // Settings can change the buttons, header and blur states, so the skin's
    // own chrome is rebuilt from scratch on every apply. At document-created
    // time there is no body yet, so the DOM work waits for it.
    clearChrome();
    removeById("rddtwnd-portrait-bar");
    removeById("rddtwnd-dock");
    removeById("rddtwnd-switcher-trigger");
    removeById("rddtwnd-portrait-button");
    state.processed = new WeakSet();
    const finishApply = () => {
      const latest = state.settings;
      if (!latest || !latest.enabled) return;
      scan();
      applyRoute();
      ensurePortraitBar(latest);
      ensureSwitcherTrigger(latest);
      ensurePortraitButton(latest);
      if (!state.feedObserver && document.body) {
        observeFeed();
      }
    };
    if (document.body) {
      finishApply();
    } else if (!state.waitingForBody) {
      state.waitingForBody = true;
      document.addEventListener(
        "DOMContentLoaded",
        () => {
          state.waitingForBody = false;
          finishApply();
        },
        { once: true }
      );
    }
  }

  // ---- Recent first --------------------------------------------------------
  // Same rules as src-tauri/src/recent.rs. Keep the two copies in step.
  const RECENT_FEED_HOSTS = [
    "reddit.com",
    "www.reddit.com",
    "old.reddit.com",
    "new.reddit.com",
    "m.reddit.com",
    "np.reddit.com",
  ];
  const RECENT_SKIP_FIRST = [
    "user",
    "u",
    "profile",
    "settings",
    "prefs",
    "message",
    "messages",
    "submit",
    "account",
    "login",
    "register",
    "chat",
    "mod",
  ];

  function recentTarget(input, enabled) {
    if (enabled === false) return null;
    let url;
    try {
      url = new URL(input);
    } catch (_) {
      return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (!RECENT_FEED_HOSTS.includes(host)) return null;
    for (const key of url.searchParams.keys()) {
      if (key.toLowerCase() === "sort") return null;
    }
    const segments = url.pathname.split("/").filter(Boolean);
    const lower = segments.map((segment) => segment.toLowerCase());
    if (lower.some((segment) => segment === "comments" || segment === "wiki")) return null;
    const customFeed =
      (lower.length === 4 &&
        (lower[0] === "r" || lower[0] === "user" || lower[0] === "u") &&
        lower[2] === "m") ||
      (lower.length === 2 && lower[0] === "m");
    if (customFeed) {
      url.pathname = url.pathname.replace(/\/+$/, "") + "/new/";
      const mapped = url.toString();
      return mapped === input ? null : mapped;
    }
    if (lower.length && RECENT_SKIP_FIRST.includes(lower[0])) return null;
    if (!lower.length) {
      url.pathname = "/new/";
      return url.toString();
    }
    if (lower[lower.length - 1] === "search") {
      url.searchParams.append("sort", "new");
      return url.toString();
    }
    if (lower.length === 2 && lower[0] === "r") {
      url.pathname = "/r/" + segments[1] + "/new/";
      return url.toString();
    }
    return null;
  }

  // Route hooks run while the skin is on: they apply per-subreddit view and
  // sort on every SPA route change. They never redirect. The Recent first URL
  // rewrite happens in one place only, the shell's navigation handler in
  // webview_hooks.rs, which sees server redirects and carries the loop guard.
  // A second rewrite here fought Reddit's own redirect and ended in HTTP 429.
  function installRecentHooks(settings) {
    const loc = window.location;
    if (!settings || !settings.enabled) {
      removeRecentHooks();
      return;
    }
    if (!loc || !window.history) return;
    if (typeof window.history.pushState !== "function") return;
    state.onRouteChange = applyRoute;
    if (state.recentHooks) return;
    const hooks = {
      push: window.history.pushState,
      replace: window.history.replaceState,
      onPop: null,
    };
    window.history.pushState = function () {
      const result = hooks.push.apply(this, arguments);
      if (!state.internalNav && state.onRouteChange) state.onRouteChange();
      return result;
    };
    window.history.replaceState = function () {
      const result = hooks.replace.apply(this, arguments);
      if (!state.internalNav && state.onRouteChange) state.onRouteChange();
      return result;
    };
    hooks.onPop = () => {
      if (!state.internalNav && state.onRouteChange) state.onRouteChange();
    };
    try {
      window.addEventListener("popstate", hooks.onPop);
    } catch (_) {}
    state.recentHooks = hooks;
  }

  function removeRecentHooks() {
    state.onRouteChange = null;
    const hooks = state.recentHooks;
    if (!hooks) return;
    state.recentHooks = null;
    try {
      if (window.history) {
        window.history.pushState = hooks.push;
        window.history.replaceState = hooks.replace;
      }
      if (hooks.onPop) window.removeEventListener("popstate", hooks.onPop);
    } catch (_) {}
  }

  // ---- Autoplay and gif controls -------------------------------------------
  // Video and gif previews are paused unless their toggle allows autoplay. A
  // deliberate click or keypress on the player always plays, with stock
  // controls and sound. True gif images only get swapped when Reddit exposes a
  // static preview attribute on the element; no canvas frame extraction.
  function mediaStore() {
    if (!state.media) {
      state.media = {
        videos: new Map(),
        gifs: new Map(),
        intent: new WeakMap(),
        shadowRoots: new WeakSet(),
        observers: [],
        pending: [],
        gestureAttached: false,
        onGesture: null,
        gates: new Map(),
        gateHandlers: null,
        gateFrame: 0,
      };
    }
    return state.media;
  }

  function ensureGateListeners(media) {
    if (media.gateHandlers) return;
    const update = () => scheduleGates(media);
    media.gateHandlers = { update };
    try {
      window.addEventListener("scroll", update, true);
      window.addEventListener("resize", update, true);
    } catch (_) {}
  }

  function scheduleGates(media) {
    if (media.gateFrame) return;
    const run = () => {
      media.gateFrame = 0;
      for (const [target, gate] of Array.from(media.gates)) {
        if (!target.isConnected) {
          removeMediaGate(media, target);
          continue;
        }
        placeGate(media, target, gate);
      }
    };
    try {
      media.gateFrame = requestAnimationFrame(run);
    } catch (_) {
      run();
    }
  }

  function gateState(media, target, kind) {
    if (kind === "gif") {
      const record = media.gifs.get(target);
      if (!record || !record.hasPreview) return null;
      if (record.active) return "play";
      return record.clicked ? "pause" : null;
    }
    if (target.paused) return "play";
    if (
      hasIntent(target) ||
      (target.getAttribute && target.getAttribute("data-rddtwnd-autoplay") === "off")
    ) {
      return "pause";
    }
    return null;
  }

  function placeGate(media, target, gate) {
    const label = gateState(media, target, gate.kind);
    if (!label) {
      if (gate.button.style.display !== "none") gate.button.style.display = "none";
      return;
    }
    if (gate.label !== label) {
      gate.label = label;
      const text = label === "play" ? "Play" : "Pause";
      gate.button.textContent = text;
      gate.button.setAttribute(
        "aria-label",
        gate.kind === "gif" ? text + " GIF" : text + " media"
      );
    }
    let rect = null;
    try {
      rect = target.getBoundingClientRect();
    } catch (_) {}
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    if (
      !rect ||
      rect.width < 48 ||
      rect.height < 32 ||
      rect.bottom <= 0 ||
      rect.top >= vh ||
      rect.right <= 0 ||
      rect.left >= vw
    ) {
      gate.button.style.display = "none";
      return;
    }
    const left = Math.max(44, Math.min(vw - 44, rect.left + rect.width / 2));
    const top = Math.max(28, Math.min(vh - 28, rect.top + rect.height / 2));
    gate.button.style.display = "inline-flex";
    gate.button.style.left = left + "px";
    gate.button.style.top = top + "px";
  }

  function gateElementFor(media, target, kind) {
    let gate = media.gates.get(target);
    if (gate && gate.button && gate.button.isConnected) return gate;
    if (!document.body) return null;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "rddtwnd-media-gate";
    button.setAttribute("data-rddtwnd", "chrome");
    button.addEventListener("click", (event) => {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      toggleMediaGate(media, target, kind);
    });
    document.body.appendChild(button);
    gate = { button, label: "", kind, wanted: false };
    media.gates.set(target, gate);
    ensureGateListeners(media);
    return gate;
  }

  function updateMediaGate(media, target, kind) {
    if (!media || !target || !document.body) return;
    let gate = media.gates.get(target);
    const label = gateState(media, target, kind);
    if (!label) {
      if (gate && gate.button) gate.button.style.display = "none";
      return;
    }
    if (!gate) {
      gate = gateElementFor(media, target, kind);
      if (!gate) return;
    }
    gate.kind = kind;
    gate.wanted = true;
    placeGate(media, target, gate);
  }

  function removeMediaGate(media, target) {
    const gate = media.gates.get(target);
    if (!gate) return;
    media.gates.delete(target);
    try {
      if (gate.button && gate.button.parentNode) gate.button.remove();
    } catch (_) {}
  }

  function toggleMediaGate(media, target, kind) {
    if (kind === "gif") {
      const record = media.gifs.get(target);
      if (!record || !record.hasPreview) return;
      record.clicked = true;
      if (record.active) restoreGifSource(target, record);
      else pauseGifSource(target, record);
      updateMediaGate(media, target, "gif");
      return;
    }
    markIntent(target);
    try {
      if (target.paused) {
        const playback = target.play();
        if (playback && typeof playback.catch === "function") playback.catch(() => {});
      } else {
        target.pause();
      }
    } catch (_) {}
    updateMediaGate(media, target, "video");
  }

  // Shadow roots by host, closed ones included. The hook below sees every root
  // at the moment the page creates it, so a video the page builds inside a
  // root that did not exist at scan time is still reached.
  const shadowHosts = new WeakMap();

  const SHADOW_NATIVE_ACTIONS_CSS =
    "#action-row, #post-actions, [data-testid='post-actions'], " +
    "[data-testid='post-action-bar'], shreddit-post-action-bar, shreddit-post-actions, " +
    "post-action-bar, [slot='post-actions'] { display: none !important; }";

  function hideNativeActionsInRoot(root) {
    if (!root || typeof root.querySelector !== "function") return;
    try {
      if (root.querySelector("style[data-rddtwnd-hide]")) return;
      const style = document.createElement("style");
      style.setAttribute("data-rddtwnd-hide", "native-actions");
      style.textContent = SHADOW_NATIVE_ACTIONS_CSS;
      root.appendChild(style);
    } catch (_) {}
  }

  // The play event does not bubble out of a shadow root, so the capture
  // listener sits on the document and on every root. A blocked autoplay is
  // paused here at the moment it starts, whichever scan found the video.
  function onPlayCapture(event) {
    const video = event && event.target;
    if (!video || video.tagName !== "VIDEO") return;
    diag.media.playEvents += 1;
    try {
      onVideoPlay(video);
    } catch (_) {}
  }

  function installShadowHook() {
    if (window.__rddtwndShadowHook) return;
    window.__rddtwndShadowHook = true;
    try {
      document.addEventListener("play", onPlayCapture, true);
    } catch (_) {}
    const proto = window.Element && window.Element.prototype;
    if (!proto || typeof proto.attachShadow !== "function") return;
    const original = proto.attachShadow;
    proto.attachShadow = function () {
      const root = original.apply(this, arguments);
      try {
        shadowHosts.set(this, root);
        diag.media.shadowRoots += 1;
        root.addEventListener("play", onPlayCapture, true);
        if (this.tagName === "SHREDDIT-POST") hideNativeActionsInRoot(root);
      } catch (_) {}
      return root;
    };
  }

  function observeShadowRoot(shadowRoot, media) {
    if (!shadowRoot || media.shadowRoots.has(shadowRoot)) return;
    if (typeof MutationObserver !== "function") return;
    media.shadowRoots.add(shadowRoot);
    try {
      const observer = new MutationObserver((mutations) => {
        const settings = state.settings;
        if (!settings || !settings.enabled) return;
        let added = false;
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (node.nodeType === 1 && !(node.hasAttribute && node.hasAttribute("data-rddtwnd"))) {
              media.pending.push(node);
              added = true;
            }
          }
        }
        if (added) scheduleScan();
      });
      observer.observe(shadowRoot, { childList: true, subtree: true });
      media.observers.push(observer);
      state.observers.push(observer);
    } catch (_) {}
  }

  function deepWalk(root, visit) {
    if (!root) return;
    const media = mediaStore();
    if (root.nodeType === 1) visit(root);
    let nodes;
    try {
      nodes = root.querySelectorAll("*");
    } catch (_) {
      nodes = [];
    }
    for (const node of nodes) {
      visit(node);
      const inner = node.shadowRoot || shadowHosts.get(node);
      if (inner) {
        observeShadowRoot(inner, media);
        deepWalk(inner, visit);
      }
    }
  }

  function collectDeepVideos(root) {
    const found = [];
    deepWalk(root, (node) => {
      if (node.tagName === "VIDEO") found.push(node);
    });
    return found;
  }

  function isGifVideo(video) {
    if (video.loop) return true;
    if (video.hasAttribute && video.hasAttribute("loop")) return true;
    const muted = video.muted || (video.hasAttribute && video.hasAttribute("muted"));
    return Boolean(muted) && !video.controls;
  }

  function markIntent(video) {
    if (!video) return;
    mediaStore().intent.set(video, true);
  }

  function hasIntent(video) {
    return mediaStore().intent.get(video) === true;
  }

  function onVideoClick(event, video, media) {
    const path = event && typeof event.composedPath === "function" ? event.composedPath() : [];
    const target = event && event.target;
    if (path.length && path[0] !== video) return;
    if (!path.length && target !== video) return;
    if (video.controls) {
      const rect = video.getBoundingClientRect ? video.getBoundingClientRect() : null;
      if (rect && typeof event.clientY === "number" && event.clientY >= rect.bottom - 56) {
        return;
      }
    }
    markIntent(video);
    const wasPaused = Boolean(video.paused);
    const finish = () => {
      if (!video.isConnected) return;
      if (Boolean(video.paused) !== wasPaused) {
        updateMediaGate(media, video, "video");
        return;
      }
      try {
        if (wasPaused) {
          const playback = video.play();
          if (playback && typeof playback.catch === "function") playback.catch(() => {});
        } else {
          video.pause();
        }
      } catch (_) {}
      updateMediaGate(media, video, "video");
    };
    try {
      setTimeout(finish, 0);
    } catch (_) {
      finish();
    }
  }

  function markGesture(event) {
    if (!event) return;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    for (const node of path) {
      if (!node || node.nodeType !== 1) continue;
      if (node.tagName === "VIDEO") {
        markIntent(node);
        return;
      }
      const tag = node.tagName || "";
      // Only a player or a media container counts. Any element with a shadow
      // root used to count, which made a click on a vote button or a key press
      // on a focused post mark that post's video as wanted.
      const container =
        tag.indexOf("PLAYER") !== -1 ||
        tag.indexOf("MEDIA") !== -1 ||
        tag.indexOf("VIDEO") !== -1 ||
        (node.getAttribute && node.getAttribute("slot") === "post-media-container");
      if (!container) continue;
      const videos = collectDeepVideos(node);
      if (videos.length) {
        for (const video of videos) markIntent(video);
        return;
      }
    }
  }

  function ensureGestureListener(media) {
    if (media.gestureAttached) return;
    media.gestureAttached = true;
    media.onGesture = markGesture;
    for (const name of ["pointerdown", "mousedown", "touchstart", "click", "keydown"]) {
      try {
        document.addEventListener(name, media.onGesture, true);
      } catch (_) {}
    }
  }

  function onVideoPlay(video) {
    const settings = state.settings;
    if (!settings || !settings.enabled) return;
    const media = mediaStore();
    ensureGestureListener(media);
    const record = touchVideo(video, media);
    const gif = isGifVideo(video);
    const blocked = gif
      ? !(settings.autoplay_gifs && settings.autoplay_videos)
      : !settings.autoplay_videos;
    if (blocked) {
      if (hasIntent(video)) {
        diag.media.allowed += 1;
        updateMediaGate(media, video, "video");
      } else {
        diag.media.blocked += 1;
        try {
          video.pause();
        } catch (_) {}
        updateMediaGate(media, video, "video");
      }
      return;
    }
    diag.media.allowed += 1;
    if (hasIntent(video)) {
      if (record.muted === false && record.weMuted) {
        try {
          video.muted = false;
        } catch (_) {}
        record.weMuted = false;
      }
    } else if (settings.mute_autoplay) {
      if (record.muted === false) record.weMuted = true;
      try {
        video.muted = true;
      } catch (_) {}
    } else if (record.weMuted) {
      try {
        video.muted = record.muted;
      } catch (_) {}
      record.weMuted = false;
    }
  }

  function touchVideo(video, media) {
    const existing = media.videos.get(video);
    if (existing) return existing;
    const record = {
      autoplay: Boolean(video.autoplay || (video.hasAttribute && video.hasAttribute("autoplay"))),
      preload: video.getAttribute ? video.getAttribute("preload") : null,
      muted: Boolean(video.muted || (video.hasAttribute && video.hasAttribute("muted"))),
      hadAutoplay: Boolean(video.autoplay || (video.hasAttribute && video.hasAttribute("autoplay"))),
      weMuted: false,
      wasBlocked: false,
      handlers: [],
      onPlay: null,
    };
    media.videos.set(video, record);
    const mark = () => markIntent(video);
    for (const name of ["pointerdown", "mousedown", "touchstart", "keydown"]) {
      record.handlers.push([name, mark]);
      try {
        video.addEventListener(name, mark, true);
      } catch (_) {}
    }
    const toggle = (event) => onVideoClick(event, video, media);
    record.handlers.push(["click", toggle]);
    try {
      video.addEventListener("click", toggle, true);
    } catch (_) {}
    const syncGate = () => updateMediaGate(media, video, "video");
    for (const name of ["play", "pause", "ended", "loadedmetadata"]) {
      record.handlers.push([name, syncGate]);
      try {
        video.addEventListener(name, syncGate, true);
      } catch (_) {}
    }
    // Play is handled by the capture listeners, which also see videos this
    // scan has not reached yet.
    record.onPlay = null;
    return record;
  }

  function applyVideoPolicy(video, settings, media) {
    const record = touchVideo(video, media);
    const gif = isGifVideo(video);
    const blocked = gif
      ? !(settings.autoplay_gifs && settings.autoplay_videos)
      : !settings.autoplay_videos;
    if (blocked) {
      record.wasBlocked = true;
      try {
        video.autoplay = false;
      } catch (_) {}
      try {
        if (video.removeAttribute) video.removeAttribute("autoplay");
        video.setAttribute("preload", "metadata");
        video.setAttribute("data-rddtwnd-autoplay", "off");
      } catch (_) {}
      try {
        if (video.paused === false) {
          video.pause();
          diag.media.pausedByPolicy += 1;
        }
      } catch (_) {}
      updateMediaGate(media, video, "video");
      return;
    }
    const wasBlocked = record.wasBlocked;
    record.wasBlocked = false;
    try {
      if (video.removeAttribute) video.removeAttribute("data-rddtwnd-autoplay");
    } catch (_) {}
    if (wasBlocked) {
      try {
        video.autoplay = record.autoplay;
        if (record.autoplay) video.setAttribute("autoplay", "");
      } catch (_) {}
      try {
        if (record.preload === null) video.removeAttribute("preload");
        else video.setAttribute("preload", record.preload);
      } catch (_) {}
      try {
        video.muted = record.muted;
      } catch (_) {}
      record.weMuted = false;
      if (record.hadAutoplay && !hasIntent(video)) {
        if (settings.mute_autoplay) {
          if (record.muted === false) record.weMuted = true;
          try {
            video.muted = true;
          } catch (_) {}
        }
        try {
          const playback = video.play();
          if (playback && typeof playback.catch === "function") playback.catch(() => {});
        } catch (_) {}
      }
      updateMediaGate(media, video, "video");
      return;
    }
    if (hasIntent(video)) {
      if (record.muted === false && record.weMuted) {
        try {
          video.muted = false;
        } catch (_) {}
        record.weMuted = false;
      }
    } else if (settings.mute_autoplay && record.hadAutoplay) {
      if (record.muted === false) record.weMuted = true;
      try {
        video.muted = true;
      } catch (_) {}
    } else if (!settings.mute_autoplay && record.weMuted) {
      try {
        video.muted = record.muted;
      } catch (_) {}
      record.weMuted = false;
    }
    updateMediaGate(media, video, "video");
  }

  function isGifSource(src) {
    return /\.gif(?:[?#]|$)/i.test(String(src || ""));
  }

  function staticPreviewFor(img) {
    const names = ["data-static-preview", "data-preview-src", "data-preview", "poster"];
    for (const name of names) {
      const value = img.getAttribute && img.getAttribute(name);
      if (value && !isGifSource(value)) return value;
    }
    const parent = img.parentElement;
    if (parent && parent.getAttribute) {
      for (const name of names) {
        const value = parent.getAttribute(name);
        if (value && !isGifSource(value)) return value;
      }
    }
    return null;
  }

  function restoreGifSource(img, record) {
    if (!record || !record.active) return;
    record.active = false;
    try {
      if (img.setAttribute) img.setAttribute("src", record.original);
      img.removeAttribute("data-rddtwnd-gif");
    } catch (_) {}
  }

  function pauseGifSource(img, record) {
    if (!record || !record.hasPreview) return;
    record.active = true;
    try {
      if (img.setAttribute) {
        img.setAttribute("src", record.preview);
        img.setAttribute("data-rddtwnd-gif", "static");
      }
    } catch (_) {}
  }

  function applyGifPolicy(img, settings, media) {
    const record = media.gifs.get(img);
    if (record && record.clicked) return;
    const src = img.getAttribute ? img.getAttribute("src") : img.src;
    if (!record && !isGifSource(src)) return;
    if (!settings.autoplay_gifs) {
      if (record) {
        if (!record.hasPreview) return;
        if (!record.active) pauseGifSource(img, record);
        updateMediaGate(media, img, "gif");
        return;
      }
      const preview = staticPreviewFor(img);
      if (!preview) {
        try {
          if (img.setAttribute) img.setAttribute("data-rddtwnd-gif", "unsupported");
        } catch (_) {}
        return;
      }
      const fresh = {
        original: src,
        preview,
        active: true,
        clicked: false,
        hasPreview: true,
        onClick: null,
      };
      fresh.onClick = (event) => {
        if (event) {
          event.preventDefault();
          event.stopPropagation();
        }
        fresh.clicked = true;
        if (fresh.active) restoreGifSource(img, fresh);
        else pauseGifSource(img, fresh);
        updateMediaGate(media, img, "gif");
      };
      media.gifs.set(img, fresh);
      try {
        img.setAttribute("data-rddtwnd-gif", "static");
        img.setAttribute("src", preview);
        img.addEventListener("click", fresh.onClick, true);
      } catch (_) {}
      updateMediaGate(media, img, "gif");
      return;
    }
    if (record) restoreGifSource(img, record);
    try {
      if (img.removeAttribute) img.removeAttribute("data-rddtwnd-gif");
    } catch (_) {}
    updateMediaGate(media, img, "gif");
  }

  function applyMediaPolicy(settings, scope) {
    if (!settings || !settings.enabled) return;
    const media = mediaStore();
    ensureGestureListener(media);
    const root = scope || document.documentElement || document.body;
    if (!root) return;
    deepWalk(root, (node) => {
      if (node.tagName === "VIDEO") {
        applyVideoPolicy(node, settings, media);
      } else if (node.tagName === "IMG") {
        applyGifPolicy(node, settings, media);
      } else if (node.tagName === "SHREDDIT-POST") {
        hideNativeActionsInRoot(node.shadowRoot || shadowHosts.get(node));
      }
    });
  }

  function restoreAllMedia() {
    const media = state.media;
    if (!media) return;
    for (const target of Array.from(media.gates.keys())) removeMediaGate(media, target);
    if (media.gateHandlers) {
      try {
        window.removeEventListener("scroll", media.gateHandlers.update, true);
        window.removeEventListener("resize", media.gateHandlers.update, true);
      } catch (_) {}
    }
    if (media.gateFrame) {
      try {
        cancelAnimationFrame(media.gateFrame);
      } catch (_) {}
    }
    if (media.onGesture) {
      for (const name of ["pointerdown", "mousedown", "touchstart", "click", "keydown"]) {
        try {
          document.removeEventListener(name, media.onGesture, true);
        } catch (_) {}
      }
    }
    const dropped = new Set(media.observers);
    for (const observer of media.observers) {
      try {
        observer.disconnect();
      } catch (_) {}
    }
    state.observers = state.observers.filter((observer) => !dropped.has(observer));
    for (const [video, record] of media.videos) {
      try {
        if (video.removeAttribute) video.removeAttribute("data-rddtwnd-autoplay");
        if (video.removeAttribute) video.removeAttribute("autoplay");
      } catch (_) {}
      try {
        video.autoplay = record.autoplay;
        if (record.autoplay) video.setAttribute("autoplay", "");
      } catch (_) {}
      try {
        if (record.preload === null) video.removeAttribute("preload");
        else video.setAttribute("preload", record.preload);
      } catch (_) {}
      try {
        video.muted = record.muted;
      } catch (_) {}
      for (const [name, handler] of record.handlers || []) {
        try {
          video.removeEventListener(name, handler, true);
        } catch (_) {}
        try {
          video.removeEventListener(name, handler, false);
        } catch (_) {}
      }
      if (record.onPlay) {
        try {
          video.removeEventListener("play", record.onPlay);
        } catch (_) {}
      }
    }
    for (const [img, record] of media.gifs) {
      if (record.onClick) {
        try {
          img.removeEventListener("click", record.onClick, true);
        } catch (_) {}
      }
      if (record.active) restoreGifSource(img, record);
      try {
        if (img.removeAttribute) img.removeAttribute("data-rddtwnd-gif");
      } catch (_) {}
    }
    state.media = null;
  }

  // ---- Keyboard shortcuts --------------------------------------------------
  // j/k move between posts, o or Enter open, u/d vote, c opens comments, s
  // shares, p toggles portrait mode and r toggles Recent first (the
  // subreddit's remembered sort on a subreddit feed). Typing in any field,
  // dialog or media overlay leaves the keys with Reddit.
  function shortcutTyping(event) {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    for (const node of path) {
      if (!node || node.nodeType !== 1) continue;
      const tag = (node.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      if (node.isContentEditable) return true;
      const role = node.getAttribute && node.getAttribute("role");
      if (role === "textbox" || role === "searchbox" || role === "combobox") return true;
    }
    return false;
  }

  function visiblePosts() {
    return allPosts().filter((post) => {
      if (!post || post.hidden) return false;
      if (post.getAttribute && post.getAttribute("data-rddtwnd-filtered") !== null) return false;
      const rect = post.getBoundingClientRect ? post.getBoundingClientRect() : null;
      return !rect || rect.height > 0;
    });
  }

  function focusedPostIndex(posts) {
    const active = document.activeElement;
    if (active) {
      let index = posts.indexOf(active);
      if (index < 0 && active.closest) {
        const holder = active.closest("shreddit-post, [data-rddtwnd-card]");
        if (holder) index = posts.indexOf(holder);
      }
      if (index >= 0) return index;
    }
    const marked = posts.findIndex(
      (post) => post.classList && post.classList.contains("rddtwnd-focused")
    );
    if (marked >= 0) return marked;
    const height = window.innerHeight || 800;
    const mid = height / 2;
    let best = -1;
    let bestDist = Infinity;
    posts.forEach((post, index) => {
      const rect = post.getBoundingClientRect ? post.getBoundingClientRect() : null;
      if (!rect || rect.height <= 0) return;
      if (rect.bottom <= 0 || rect.top >= height) return;
      const dist = Math.abs(rect.top + rect.height / 2 - mid);
      if (dist < bestDist) {
        best = index;
        bestDist = dist;
      }
    });
    return best < 0 ? 0 : best;
  }

  function focusPost(post) {
    if (!post) return;
    for (const node of queryAll(".rddtwnd-focused")) {
      if (node !== post) node.classList.remove("rddtwnd-focused");
    }
    post.classList.add("rddtwnd-focused");
    try {
      post.scrollIntoView({ block: "center", behavior: "auto" });
    } catch (_) {
      try {
        post.scrollIntoView();
      } catch (_) {}
    }
  }

  function postHref(post) {
    if (!post) return null;
    const link = tryFirst(post, [
      'a[slot="full-post-link"]',
      'a[data-testid="post-title"]',
      'a[href*="/comments/"]',
    ]);
    if (link && link.href) return link.href;
    const permalink = post.getAttribute ? post.getAttribute("permalink") : "";
    if (permalink) {
      try {
        return new URL(permalink, "https://www.reddit.com").href;
      } catch (_) {}
    }
    return null;
  }

  function clickPostVote(post, direction) {
    const selectors =
      direction === "up"
        ? [
            "faceplate-upvote-button button",
            "shreddit-post-vote button",
            "button[aria-label*='upvote' i]",
          ]
        : [
            "faceplate-downvote-button button",
            "button[aria-label*='downvote' i]",
            "button[aria-label*='down vote' i]",
          ];
    const control = tryFirst(post, selectors);
    if (control) {
      control.click();
      return true;
    }
    if (direction === "up") {
      const chrome = state.chrome.get(post);
      const own = chrome && chrome.actions
        ? chrome.actions.querySelector('[data-rddtwnd-action="vote"]')
        : null;
      if (own) {
        own.click();
        return true;
      }
    }
    return false;
  }

  function shareFocusedPost(post) {
    if (!post) return;
    const chrome = state.chrome.get(post);
    const own = chrome && chrome.actions
      ? chrome.actions.querySelector('[data-rddtwnd-action="share"]')
      : null;
    if (own) {
      own.click();
      return;
    }
    const control = tryFirst(post, [
      "button[aria-label*='share' i]",
      "shreddit-share-button button",
      "faceplate-share-button button",
    ]);
    if (control) {
      control.click();
      return;
    }
    const href = postHref(post);
    if (href && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(href).catch(() => {});
    }
  }

  function sendPageAction(name) {
    try {
      const frame = document.createElement("iframe");
      frame.setAttribute("data-rddtwnd", "action");
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.style.display = "none";
      frame.src = "https://action.rddtwnd.invalid/" + name;
      (document.body || document.documentElement).appendChild(frame);
      window.setTimeout(() => {
        try {
          frame.remove();
        } catch (_) {}
      }, 1200);
    } catch (_) {}
  }

  function onShortcutKey(event) {
    const settings = state.settings;
    if (!settings || !settings.enabled) return;
    if (event.defaultPrevented) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (shortcutTyping(event)) return;
    if (state.switcher) return;
    if (state.activePlayer || byId("rddtwnd-media")) return;
    const raw = event.key || "";
    const key = raw.length === 1 ? raw.toLowerCase() : raw;
    const posts = visiblePosts();
    const current = () => (posts.length ? posts[focusedPostIndex(posts)] : null);
    if (key === "j" || key === "k") {
      if (!posts.length) return;
      event.preventDefault();
      const index = focusedPostIndex(posts);
      const step = key === "j" ? 1 : -1;
      const next = Math.min(posts.length - 1, Math.max(0, index + step));
      focusPost(posts[next]);
      return;
    }
    if (key === "o" || key === "Enter") {
      if (key === "Enter") {
        const active = document.activeElement;
        const tag = active ? (active.tagName || "").toUpperCase() : "";
        if (tag === "BUTTON" || tag === "A" || tag === "SUMMARY" || tag === "SELECT") return;
      }
      const href = postHref(current());
      if (!href) return;
      event.preventDefault();
      window.location.href = href;
      return;
    }
    if (key === "u" || key === "d") {
      const post = current();
      if (!post) return;
      if (clickPostVote(post, key === "u" ? "up" : "down")) event.preventDefault();
      return;
    }
    if (key === "c") {
      const href = postHref(current());
      if (!href) return;
      event.preventDefault();
      window.location.href = href;
      return;
    }
    if (key === "s") {
      const post = current();
      if (!post) return;
      event.preventDefault();
      shareFocusedPost(post);
      return;
    }
    if (key === "p") {
      event.preventDefault();
      sendPageAction("portrait");
      return;
    }
    if (key === "r") {
      event.preventDefault();
      const settings = state.settings;
      const subreddit = currentSubreddit();
      if (subreddit && settings) {
        const next = sortForSubreddit(settings, subreddit) === "new" ? "stock" : "new";
        rememberSubredditPref(subreddit, { sort: next });
        applyRoute();
        const path = (window.location && window.location.pathname) || "";
        const onNew = /^\/r\/[^/]+\/new\/?$/i.test(path);
        const base = "https://www.reddit.com/r/" + encodeURIComponent(subreddit) + "/";
        if (next === "new" && !onNew) {
          window.location.href = base + "new/";
        } else if (next === "stock" && onNew) {
          window.location.href = base;
        }
      } else {
        sendPageAction("recent-first");
      }
    }
  }

  // ---- Diagnostics ---------------------------------------------------------
  // Counts the shell can log through takeDiagnostics, so a removal or autoplay
  // problem on the live site shows up as numbers: which ad like elements the
  // page holds, how many are still visible, and what the video elements did.
  // Only counts, element names, attribute names and the path leave the page.
  const DIAG_WORD = /(^|[-_])(ad|ads|adid|promoted|sponsored|advertisement|promo)([-_]|$)/i;

  function bump(map, key) {
    map[key] = (map[key] || 0) + 1;
  }

  function firstEntries(map, limit) {
    const out = {};
    for (const key of Object.keys(map).sort().slice(0, limit)) out[key] = map[key];
    return out;
  }

  function diagnosticsSnapshot() {
    const adTags = {};
    const adAttrs = {};
    const adSlots = {};
    const postTypes = {};
    let posts = 0;
    let promotedPostsLeft = 0;
    let adElementsLeft = 0;
    let gifImages = 0;
    let nodes = [];
    try {
      nodes = Array.from(document.querySelectorAll("*"));
    } catch (_) {}
    for (const node of nodes) {
      const tag = node.tagName.toLowerCase();
      if (tag.indexOf("-") !== -1 && DIAG_WORD.test(tag)) {
        bump(adTags, tag);
        if (!node.hidden && !node.hasAttribute("data-rddtwnd-removed")) adElementsLeft += 1;
      }
      const slot = node.getAttribute("slot");
      if (slot && DIAG_WORD.test(slot)) bump(adSlots, slot);
      if (tag === "img" && isGifSource(node.getAttribute("src"))) gifImages += 1;
      if (tag !== "shreddit-post") continue;
      posts += 1;
      for (const attr of Array.from(node.attributes)) {
        if (DIAG_WORD.test(attr.name)) bump(adAttrs, attr.name);
      }
      const type = node.getAttribute("post-type");
      if (type) bump(postTypes, type.slice(0, 24));
      if (isAdPost(node, state.settings || {})) promotedPostsLeft += 1;
    }
    const removed = {};
    for (const record of state.removed) bump(removed, record.reason);
    for (const record of state.hiddenStatic) {
      const reason = record.node && record.node.getAttribute("data-rddtwnd-removed");
      if (reason) bump(removed, reason);
    }
    const settings = state.settings || {};
    let videos = 0;
    let playing = 0;
    if (settings.enabled) {
      for (const video of collectDeepVideos(document.documentElement)) {
        videos += 1;
        if (!video.paused && !video.ended) playing += 1;
      }
    }
    return {
      path: (window.location && window.location.pathname) || "",
      frame: window.top === window ? "top" : "sub",
      posts,
      adTags: firstEntries(adTags, 10),
      adElementsLeft,
      promotedPostsLeft,
      removed: firstEntries(removed, 10),
      declined: diag.declined,
      adAttrs: firstEntries(adAttrs, 10),
      adSlots: firstEntries(adSlots, 10),
      postTypes: firstEntries(postTypes, 8),
      hidePromoted: settings.hide_promoted !== false,
      media: Object.assign(
        { videos, playing, gifImages, autoplayVideos: Boolean(settings.autoplay_videos) },
        diag.media
      ),
    };
  }

  // One record at most every twelve seconds, and only when it changed.
  function noteDiagnostics() {
    if (diag.timer) return;
    const delay = diag.emitted ? 12000 : 4000;
    diag.timer = window.setTimeout(() => {
      diag.timer = null;
      try {
        const record = diagnosticsSnapshot();
        const text = JSON.stringify(record);
        if (text === diag.last) return;
        diag.last = text;
        diag.emitted += 1;
        diag.queue.push(record);
        if (diag.queue.length > 8) diag.queue.shift();
      } catch (_) {}
    }, delay);
  }

  function takeDiagnostics() {
    const records = diag.queue.slice();
    diag.queue = [];
    return records;
  }

  installShadowHook();

  window.__rddtwnd = {
    version: 3,
    takeDiagnostics,
    apply,
    destroy,
    takeReadIds,
    takeSubredditPrefs,
    selectors: SELECTORS,
    pure: {
      entryMatches,
      onAccent,
      contrastRatio,
      luminance,
      cssCustomProperties,
      promotedMarker,
      recommendedMarker,
      headerLabelText,
      headerHasAdLabel,
      postContainerShape,
      isAwardControl,
      isNoiseControl,
      railHeadingKind,
      recentUrl: (input, enabled = true) => recentTarget(input, enabled),
      currentSubreddit,
      sortForSubreddit,
      viewForSubreddit,
      prefSortForUrl,
      readPendingPrefs,
      rememberSubredditPref,
      mediaAllowed: (video, settings) =>
        isGifVideo(video)
          ? Boolean(settings.autoplay_gifs && settings.autoplay_videos)
          : Boolean(settings.autoplay_videos),
    },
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
