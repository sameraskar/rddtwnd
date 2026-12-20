(() => {
  "use strict";

  const CARD_BUTTON_ORDER = ["vote", "comments", "share", "save", "mark_read", "overflow"];
  const MEDIA_TYPES = ["images", "gifs", "videos", "youtube"];
  const FILTER_FIELDS = ["keywords", "subreddits", "domains", "authors", "flairs"];
  const APP_FIELDS = [
    "keep_ready",
    "start_with_windows",
    "download_complete_dialog",
    "update_check_enabled",
    "zoom_percent",
    "hidden_threshold_minutes",
    "gpu_acceleration",
    "portrait_always_on_top",
  ];

  const state = {
    view: null,
    saveTimer: null,
    saving: false,
    queued: false,
    accentValid: true,
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function invoke(command, args) {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== "function") {
      return Promise.reject(new Error("The app bridge is not available in this page."));
    }
    return internals.invoke(command, args || {}).catch((error) => {
      throw new Error(command + ": " + describeError(error));
    });
  }

  function describeError(error) {
    if (typeof error === "string") return error;
    if (error && typeof error.message === "string") return error.message;
    try {
      return JSON.stringify(error);
    } catch (_) {
      return String(error);
    }
  }

  function setStatus(text, kind) {
    const node = byId("status");
    node.textContent = text;
    if (kind) node.dataset.kind = kind;
    else delete node.dataset.kind;
  }

  function showError(message) {
    const banner = byId("error-banner");
    byId("error-text").textContent = message;
    banner.hidden = false;
    setStatus("Not saved", "error");
  }

  function clearError() {
    byId("error-banner").hidden = true;
  }

  function linesToList(text) {
    return String(text || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  function listToLines(list) {
    return Array.isArray(list) ? list.join("\n") : "";
  }

  function normalizeAccent(value) {
    const text = String(value || "").trim();
    if (/^#[0-9a-fA-F]{6}$/.test(text)) return text.toLowerCase();
    return null;
  }

  function updateScaleOutputs() {
    const title = Number(byId("title_scale").value);
    const comment = Number(byId("comment_scale").value);
    byId("title_scale_out").textContent = title.toFixed(2);
    byId("comment_scale_out").textContent = comment.toFixed(2);
  }

  function renderDiagnostics(view) {
    byId("diag_version").textContent = view.version || "-";
    byId("diag_portrait").textContent = view.portrait_active ? "Active" : "Off";
    byId("diag_config").textContent = view.config_path || "-";
    byId("diag_log").textContent = view.log_path || "-";
    byId("diag_last_check").textContent = view.last_update_check || "Never";
    byId("diag_failure").textContent = view.last_update_failure || "None";
  }

  function render(view) {
    state.view = view;
    const skin = view.skin;
    for (const field of APP_FIELDS) {
      if (field === "zoom_percent") {
        fillZoomOptions(view.zoom_steps || [], view.zoom_percent);
        continue;
      }
      const input = byId(field);
      if (!input) continue;
      if (input.type === "checkbox") input.checked = Boolean(view[field]);
      else input.value = String(view[field]);
    }

    byId("skin_enabled").checked = Boolean(skin.enabled);
    byId("theme").value = skin.theme;
    const accent = normalizeAccent(skin.accent) || "#ff4500";
    byId("accent_picker").value = accent;
    byId("accent_text").value = skin.accent;
    state.accentValid = Boolean(normalizeAccent(skin.accent));

    byId("title_scale").value = String(skin.title_scale);
    byId("comment_scale").value = String(skin.comment_scale);
    updateScaleOutputs();
    byId("left_handed").checked = Boolean(skin.left_handed);

    byId("view").value = skin.view;
    byId("thumbnail_side").value = skin.thumbnail_side;
    byId("feed_sort").value = skin.feed_sort;
    byId("recent_first").checked = Boolean(skin.recent_first);
    byId("hide_read_posts").checked = Boolean(skin.hide_read_posts);
    byId("nsfw_blur").checked = Boolean(skin.nsfw_blur);
    byId("hide_promoted").checked = Boolean(skin.hide_promoted);
    byId("hide_rail_clutter").checked = Boolean(skin.hide_rail_clutter);
    byId("hide_recommended").checked = Boolean(skin.hide_recommended);

    byId("autoplay_videos").checked = Boolean(skin.autoplay_videos);
    byId("autoplay_gifs").checked = Boolean(skin.autoplay_gifs);
    byId("mute_autoplay").checked = Boolean(skin.mute_autoplay);

    const filters = skin.filters || {};
    for (const name of FILTER_FIELDS) {
      byId("filter_" + name).value = listToLines(filters[name]);
    }
    byId("favourite_subreddits").value = listToLines(skin.favourite_subreddits);

    const buttons = Array.isArray(skin.card_buttons) ? skin.card_buttons : [];
    for (const box of document.querySelectorAll("input[data-button]")) {
      box.checked = buttons.includes(box.dataset.button);
    }
    const inline = skin.inline_media || {};
    for (const media of MEDIA_TYPES) {
      byId("inline_" + media).value = inline[media] || "in_app";
    }
    renderDiagnostics(view);
  }

  function fillZoomOptions(steps, current) {
    const select = byId("zoom_percent");
    if (!select) return;
    select.textContent = "";
    for (const step of steps) {
      const option = document.createElement("option");
      option.value = String(step);
      option.textContent = step + "%";
      select.appendChild(option);
    }
    if (!steps.includes(current)) {
      const option = document.createElement("option");
      option.value = String(current);
      option.textContent = current + "%";
      select.appendChild(option);
    }
    select.value = String(current);
  }

  function viewFromForm() {
    const view = JSON.parse(JSON.stringify(state.view));
    const skin = view.skin;
    for (const field of APP_FIELDS) {
      if (field === "zoom_percent") {
        view.zoom_percent = Number(byId("zoom_percent").value);
      } else if (field === "hidden_threshold_minutes") {
        const raw = Number(byId("hidden_threshold_minutes").value);
        view.hidden_threshold_minutes = Number.isFinite(raw) ? Math.round(raw) : view.hidden_threshold_minutes;
      } else {
        const input = byId(field);
        if (input && input.type === "checkbox") view[field] = input.checked;
      }
    }
    skin.enabled = byId("skin_enabled").checked;
    skin.theme = byId("theme").value;
    const accent = normalizeAccent(byId("accent_text").value);
    if (accent) skin.accent = accent;
    skin.title_scale = Number(byId("title_scale").value);
    skin.comment_scale = Number(byId("comment_scale").value);
    skin.left_handed = byId("left_handed").checked;
    skin.view = byId("view").value;
    skin.thumbnail_side = byId("thumbnail_side").value;
    skin.feed_sort = byId("feed_sort").value;
    skin.recent_first = byId("recent_first").checked;
    skin.hide_read_posts = byId("hide_read_posts").checked;
    skin.nsfw_blur = byId("nsfw_blur").checked;
    skin.hide_promoted = byId("hide_promoted").checked;
    skin.hide_rail_clutter = byId("hide_rail_clutter").checked;
    skin.hide_recommended = byId("hide_recommended").checked;
    skin.autoplay_videos = byId("autoplay_videos").checked;
    skin.autoplay_gifs = byId("autoplay_gifs").checked;
    skin.mute_autoplay = byId("mute_autoplay").checked;
    if (!skin.filters) skin.filters = {};
    for (const name of FILTER_FIELDS) {
      skin.filters[name] = linesToList(byId("filter_" + name).value);
    }
    skin.favourite_subreddits = linesToList(byId("favourite_subreddits").value);
    const chosen = [];
    for (const name of CARD_BUTTON_ORDER) {
      const box = document.querySelector('input[data-button="' + name + '"]');
      if (box && box.checked) chosen.push(name);
    }
    skin.card_buttons = chosen;
    if (!skin.inline_media) skin.inline_media = {};
    for (const media of MEDIA_TYPES) {
      skin.inline_media[media] = byId("inline_" + media).value;
    }
    if (!state.accentValid) skin.accent = state.view.skin.accent;
    return view;
  }

  function patchFromView(view) {
    const patch = { skin: view.skin };
    for (const field of APP_FIELDS) patch[field] = view[field];
    return patch;
  }

  function scheduleSave(delay) {
    clearTimeout(state.saveTimer);
    setStatus("Saving", "pending");
    state.saveTimer = setTimeout(saveNow, typeof delay === "number" ? delay : 180);
  }

  function saveNow() {
    clearTimeout(state.saveTimer);
    if (!state.view) return;
    if (state.saving) {
      state.queued = true;
      return;
    }
    state.saving = true;
    const view = viewFromForm();
    invoke("update_settings", { patch: patchFromView(view) })
      .then((next) => {
        state.saving = false;
        const active = document.activeElement;
        const typing = active && (active.tagName === "TEXTAREA" || (active.tagName === "INPUT" && active.type === "text"));
        if (!typing) render(next);
        else state.view = next;
        clearError();
        setStatus("Saved", "saved");
        if (state.queued) {
          state.queued = false;
          saveNow();
        }
      })
      .catch((error) => {
        state.saving = false;
        state.queued = false;
        showError(String(error && error.message ? error.message : error));
      });
  }

  function load() {
    setStatus("Loading");
    invoke("get_settings")
      .then((view) => {
        clearError();
        render(view);
        setStatus("All changes saved", "saved");
      })
      .catch((error) => {
        showError(String(error && error.message ? error.message : error));
      });
  }

  function onAccentInput(source) {
    const textInput = byId("accent_text");
    const picker = byId("accent_picker");
    if (source === "picker") {
      const next = normalizeAccent(picker.value);
      if (!next) return;
      textInput.value = next;
    }
    const normalized = normalizeAccent(textInput.value);
    state.accentValid = Boolean(normalized);
    if (normalized) picker.value = normalized;
    textInput.setAttribute("aria-invalid", normalized ? "false" : "true");
    if (normalized) scheduleSave();
  }

  function bind() {
    const form = byId("settings-form");
    form.addEventListener("submit", (event) => event.preventDefault());

    const saveInputs = form.querySelectorAll('input[type="checkbox"], select, input[type="range"], input[type="number"]');
    for (const input of saveInputs) {
      input.addEventListener("change", () => {
        if (input.id === "title_scale" || input.id === "comment_scale") updateScaleOutputs();
        scheduleSave();
      });
    }

    for (const range of document.querySelectorAll('input[type="range"]')) {
      range.addEventListener("input", () => {
        updateScaleOutputs();
        scheduleSave(260);
      });
    }

    byId("accent_picker").addEventListener("input", () => onAccentInput("picker"));
    byId("accent_text").addEventListener("input", () => onAccentInput("text"));
    byId("accent_text").addEventListener("change", () => {
      if (!state.accentValid && state.view) {
        byId("accent_text").value = state.view.skin.accent;
        onAccentInput("text");
      }
    });

    const textInputs = form.querySelectorAll("textarea");
    for (const area of textInputs) {
      area.addEventListener("input", () => scheduleSave(420));
    }

    byId("retry-button").addEventListener("click", load);
    byId("save-log-button").addEventListener("click", () => {
      const hint = byId("log-hint");
      hint.textContent = "Opening save dialog";
      invoke("save_support_log")
        .then(() => {
          hint.textContent = "Support log saved";
        })
        .catch((error) => {
          hint.textContent = String(error && error.message ? error.message : error);
        });
    });

    window.addEventListener("focus", () => {
      if (!state.view || state.saving || state.saveTimer) return;
      const active = document.activeElement;
      if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT")) return;
      invoke("get_settings")
        .then((view) => {
          if (state.saveTimer) return;
          render(view);
        })
        .catch(() => {});
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bind();
    load();
  });
})();
