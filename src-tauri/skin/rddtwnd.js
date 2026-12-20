(() => {
  "use strict";
  if (window.__rddtwndLoaded && window.__rddtwnd && window.__rddtwnd.destroy) {
    try {
      window.__rddtwnd.destroy();
    } catch (_) {}
  }
  window.__rddtwndLoaded = true;

  const INITIAL = /*__RDDTWND_STATE__*/null;

  // Every Reddit selector and attribute name lives here. Reddit changes its
  // markup without notice, so a missing one degrades to no styling at all
  // instead of a broken page.
  const SELECTORS = {
    post: [
      "shreddit-post",
      "article[data-testid=\"post-container\"]",
      "div[data-testid=\"post-container\"]",
      "div.Post",
      "[data-fullname^=\"t3_\"]",
    ],
    comment: ["shreddit-comment", "div.comment"],
    styleId: "rddtwnd-style",
  };

  const state = {
    settings: null,
    instance: null,
  };

  function root() {
    return document.documentElement;
  }

  function removeNode(id) {
    const node = document.getElementById(id);
    if (node) node.remove();
  }

  function teardown() {
    if (state.instance && state.instance.stop) {
      state.instance.stop();
    }
    state.instance = null;
    removeNode(SELECTORS.styleId);
    removeNode("rddtwnd-ui");
    const html = root();
    if (html) {
      delete html.dataset.rddtwnd;
      delete html.dataset.rddtwndTheme;
      delete html.dataset.rddtwndView;
      delete html.dataset.rddtwndPortrait;
      delete html.dataset.rddtwndLeftHanded;
      delete html.dataset.rddtwndThumbnails;
    }
  }

  function apply(payload) {
    if (!payload || !payload.settings) return;
    const settings = payload.settings;
    state.settings = settings;
    if (!settings.enabled) {
      teardown();
      return;
    }
    const html = root();
    if (!html) return;
    html.dataset.rddtwnd = "on";
    html.dataset.rddtwndTheme = settings.theme || "night";
    html.dataset.rddtwndView = settings.view || "cards2";
    html.dataset.rddtwndThumbnails = settings.thumbnail_side || "right";
    html.dataset.rddtwndLeftHanded = settings.left_handed ? "on" : "off";
    html.dataset.rddtwndPortrait = payload.portrait ? "on" : "off";
    html.style.setProperty("--rddtwnd-accent", settings.accent || "#ff4500");
    let style = document.getElementById(SELECTORS.styleId);
    if (!style) {
      style = document.createElement("style");
      style.id = SELECTORS.styleId;
      (document.head || html).appendChild(style);
    }
    style.textContent = "";
  }

  function destroy() {
    teardown();
    state.settings = null;
  }

  function takeReadIds() {
    return [];
  }

  window.__rddtwnd = {
    version: 1,
    apply,
    destroy,
    takeReadIds,
    selectors: SELECTORS,
  };

  apply(INITIAL);
})();
