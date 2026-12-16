// ==UserScript==
// @name         SJTU Course Assistant Plus
// @name:zh-CN   交大选课助手+
// @namespace    https://course.sjtu.plus/
// @version      1.0.1-rc.1
// @description  Enhance SJTU course selection with curriculum labels, saved filters, conflict filtering, jCourse reviews, and manageable LLM summary providers.
// @description:zh-CN  增强交大选课页面，支持培养方案标注、筛选条件、冲突筛选、选课社区评价和可管理的 LLM 总结来源。
// @author       Codex
// @license      UNLICENSED
// @supportURL   https://github.com/yingyx/sjtu-user-scripts/issues
// @match        https://i.sjtu.edu.cn/xsxk/zzxkyzb_cxZzxkYzbIndex.html?*
// @match        https://i.sjtu.edu.cn/xsxk/tjxkbkk_cxTjxkBkkIndex.html?*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// @connect      course.sjtu.plus
// @connect      geek.sjtu.edu.cn
// @connect      api.deepseek.com
// @connect      *
// ==/UserScript==

(function () {
  "use strict";

  const COURSE_API_BASE = "https://course.sjtu.plus/api";
  const RECOMMENDED_TIMETABLE_PATH = "/xsxk/tjxkbkk_cxTjxkBkkIndex.html";
  const FINDER_RATINGS_CACHE_KEY = "finder-ratings-v3";
  const COMMUNITY_RETRY_DELAY_MS = 15000;
  const COMMUNITY_TIMEOUT_MS = 5000;
  const RECENT_RATING_DAYS = 365;
  const RECENT_RATING_MIN_COUNT = 8;
  const MIN_RATING_SAMPLE = 5;
  const CAMPUS_CHAT_STREAM_IDLE_MS = 45000;
  const CAMPUS_CHAT_MAX_GENERATION_MS = 240000;
  const REVIEWERS_ICON = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><circle cx="6" cy="5" r="2"/><path d="M2 13v-1a4 4 0 0 1 8 0v1m1-9.9a2 2 0 0 1 0 3.8m1 2a3 3 0 0 1 2 2.9V13"/></svg>';
  const COURSE_PLUS_DATA = "https://geek.sjtu.edu.cn/course-plus-data";
  const CAMPUS_CHAT_ORIGIN = "https://chat.sjtu.edu.cn";
  const SETTINGS_KEY = "sjtuCoursePlus.settings.v2";
  const JCACHE_KEY = "sjtuCoursePlus.jcourseCache.v2";
  const LCACHE_KEY = "sjtuCoursePlus.llmCache.v2";
  const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 14;
  const CACHE_MAX_ENTRIES = 250;
  const SCAN_DEBOUNCE_MS = 350;
  const LOAD_MORE_WAIT_TIMEOUT_MS = 8000;
  const EXPAND_WAIT_TIMEOUT_MS = 4000;
  const EXPAND_WAIT_INTERVAL_MS = 150;
  const ACADEMIC_PROGRESS_PAGE = "/xjyj/xsxyqk_ckXsXyxxHtmlView.html?gnmkdm=N551225&layout=default";
  const ACADEMIC_PROGRESS_API = "/xjyj/xsxyqk_ckXsXyxxHtmlView.html?doType=query&xh_id=";
  const COURSE_ROSTER_API = "/xkcx/xkmdcx_cxXkmdcxIndex.html?doType=query&gnmkdm=N255010";
  const PERSONAL_TIMETABLE_API = "/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151";
  const TERM_CODES = { 1: "3", 2: "12", 3: "16" };
  const CREDIT_DISCLAIMER = "学分提示仅供参考，是否达标以教务审核为准。";
  const GENERAL_EDUCATION_SECTION = "通识核心类模块";
  const DEFAULT_DIMENSIONS = [
    { type: "yesno", label: "是否点名", note: "若能判断线上/线下，必须说明线上或线下" },
    { type: "yesno", label: "是否有互动", note: "" },
    { type: "yesno", label: "是否有考试", note: "如果没有人提到评分标准中包含考试，则认为没有" },
  ];
  const BUILT_IN_PROVIDER = {
    id: "deepseek",
    label: "DeepSeek",
    endpoint: "https://api.deepseek.com/chat/completions",
    key: "",
    model: "deepseek-v4-flash",
    builtIn: true,
  };
  const CAMPUS_CHAT_PROVIDER = {
    id: "sjtu-chat",
    label: "交大对话（网页登录）",
    endpoint: `${CAMPUS_CHAT_ORIGIN}/api/chat/completions`,
    key: "",
    model: "",
    builtIn: true,
  };

  const state = {
    updateChecked: false,
    rowSchedules: new WeakMap(),
    cacheWriteTimer: 0,
    scanTimer: 0,
    observer: null,
    selectedSlots: [],
    selectedCourses: [],
    settings: loadSettings(),
    jcourseCache: loadJson(JCACHE_KEY, {}),
    llmCache: loadJson(LCACHE_KEY, {}),
    activeRequests: new Map(),
    applyingPreset: false,
    progressCheck: null,
    progressRequest: null,
    plan: null,
    finderRatings: null,
    communityRetryAt: 0,
    campusChatModel: "",
    errorCount: 0,
    zeroDomReported: false,
    noticeTimer: 0,
    loadMoreObserver: null,
    loadMoreControl: null,
    loadMorePending: false,
    loadMoreFailedControl: null,
    loadMoreFallbackBound: false,
    loadMoreFallbackTimer: 0,
  };

  injectStyles();
  init();

  function init() {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot, { once: true });
    } else {
      boot();
    }
  }

  function boot() {
    window.addEventListener("pagehide", () => {
      if (state.cacheWriteTimer) flushCommunityCache();
    });
    ensureToolbar();
    if (!isRecommendedTimetable()) {
      document.addEventListener("click", (event) => {
        if (event.target.closest?.("[id^='tab_kklx_']")) scheduleScan();
      }, true);
      document.addEventListener("click", preserveOtherExpandedCourses, true);
      ensureAutoLoadMore();
    }
    observeDom();
    scheduleScan();
    const delayedScans = [1000, 2500, 5000];
    for (let i = 0; i < delayedScans.length; i += 1) {
      window.setTimeout(scheduleScan, delayedScans[i]);
    }
    window.__sjtuCoursePlusDebug = {
      parseScheduleText,
      schedulesConflict,
      collectSelectedSlots,
      collectCandidatePanels,
      scanNow,
      settings: state.settings,
    };
  }

  function isRecommendedTimetable() {
    return location.pathname === RECOMMENDED_TIMETABLE_PATH;
  }

  function loadSettings() {
    const saved = loadJson(SETTINGS_KEY, {});
    const providers = normalizeProviderSettings(saved);
    const requestedActive = normalizeProviderId(saved.activeProviderId || (Array.isArray(saved.enabledProviders) ? saved.enabledProviders[0] : ""));
    let activeProviderId = providers[0].id;
    for (let i = 0; i < providers.length; i += 1) {
      if (providers[i].id === requestedActive) activeProviderId = requestedActive;
    }
    return {
      hideConflicts: Boolean(saved.hideConflicts),
      autoLoadMore: saved.autoLoadMore !== false,
      planLabels: saved.planLabels !== false,
      summaryReviewLimit: normalizeReviewLimit(saved.summaryReviewLimit),
      activeProviderId,
      providers,
      jcourseApiKey: typeof saved.jcourseApiKey === "string" ? saved.jcourseApiKey : "",
      dimensions: normalizeDimensionSettings(saved.dimensions),
      presets: normalizePresetSettings(saved.presets),
    };
  }

  function normalizeReviewLimit(value) {
    const number = Number.parseInt(value, 10);
    return Number.isFinite(number) ? Math.min(20, Math.max(3, number)) : 12;
  }

  function normalizePresetSettings(value) {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (let i = 0; i < value.length && out.length < 30; i += 1) {
      const preset = normalizePreset(value[i], i);
      if (preset) out.push(preset);
    }
    return out;
  }

  function normalizePreset(value, index) {
    if (!value || typeof value !== "object") return null;
    const label = normalizeText(value.label || value.name || "").slice(0, 40);
    if (!label) return null;
    const filters = [];
    const sourceFilters = Array.isArray(value.filters) ? value.filters : [];
    for (let i = 0; i < sourceFilters.length; i += 1) {
      const item = sourceFilters[i];
      if (!item || typeof item !== "object") continue;
      const indexValue = String(item.index || "").trim();
      const group = String(item.group || "").trim();
      if (!indexValue || !group) continue;
      filters.push({
        index: indexValue.slice(0, 120),
        group: group.slice(0, 80),
        value: String(item.value || "").slice(0, 120),
        label: normalizeText(item.label || item.text || indexValue).slice(0, 80),
      });
    }
    const inputs = [];
    const sourceInputs = Array.isArray(value.inputs) ? value.inputs : [];
    for (let i = 0; i < sourceInputs.length; i += 1) {
      const group = String(sourceInputs[i] && sourceInputs[i].group || "").trim();
      const inputValue = normalizeText(sourceInputs[i] && sourceInputs[i].value || "").slice(0, 120);
      if (group && inputValue) inputs.push({ group, value: inputValue });
    }
    return {
      id: normalizePresetId(value.id) || `preset-${Date.now()}-${index}`,
      label,
      tabCode: String(value.tabCode || "").slice(0, 12),
      tabLabel: normalizeText(value.tabLabel || "").slice(0, 60),
      search: normalizeText(value.search || "").slice(0, 120),
      filters,
      inputs,
    };
  }

  function normalizePresetId(value) {
    return String(value || "").trim().replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  }

  function normalizeProviderSettings(saved) {
    const providerKeys = saved.providerKeys && typeof saved.providerKeys === "object" ? saved.providerKeys : {};
    const providerModels = saved.providerModels && typeof saved.providerModels === "object" ? saved.providerModels : {};
    const deepSeek = cloneProvider(BUILT_IN_PROVIDER);
    const campusChat = cloneProvider(CAMPUS_CHAT_PROVIDER);
    deepSeek.key = typeof providerKeys.deepseek === "string" ? providerKeys.deepseek : "";
    const oldModel = typeof providerModels.deepseek === "string" ? providerModels.deepseek.trim() : "";
    if (oldModel && oldModel !== "deepseek-chat") deepSeek.model = oldModel;
    const source = Array.isArray(saved.providers) ? saved.providers : [];
    const out = [];
    for (let i = 0; i < source.length; i += 1) {
      const normalized = normalizeProvider(source[i], i);
      if (!normalized) continue;
      if (normalized.id === "deepseek") {
        deepSeek.key = normalized.key;
        deepSeek.model = normalized.model || deepSeek.model;
      } else if (normalized.id === campusChat.id) {
        campusChat.model = normalized.model;
      } else if (!providerIdExists(out, normalized.id)) {
        out.push(normalized);
      }
    }
    return [deepSeek, campusChat].concat(out);
  }

  function normalizeProvider(value, index) {
    if (!value || typeof value !== "object") return null;
    const label = normalizeText(value.label || value.name || "").slice(0, 40);
    const endpoint = normalizeText(value.endpoint || "");
    if (!label || !endpoint) return null;
    const rawId = normalizeProviderId(value.id || label) || `custom-${index + 1}`;
    return {
      id: rawId === "deepseek" ? "deepseek" : uniqueProviderId(rawId),
      label,
      endpoint,
      key: typeof value.key === "string" ? value.key : "",
      model: normalizeText(value.model || ""),
      builtIn: rawId === "deepseek",
    };
  }

  function cloneProvider(provider) {
    return {
      id: provider.id,
      label: provider.label,
      endpoint: provider.endpoint,
      key: provider.key || "",
      model: provider.model || "",
      builtIn: Boolean(provider.builtIn),
    };
  }

  function normalizeProviderId(value) {
    return String(value || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  }

  function uniqueProviderId(base) {
    const normalized = normalizeProviderId(base) || "custom";
    return normalized === "deepseek" ? `custom-${Date.now()}` : normalized;
  }

  function providerIdExists(providers, id) {
    for (let i = 0; i < providers.length; i += 1) {
      if (providers[i].id === id) return true;
    }
    return false;
  }

  function cloneDefaultDimensions() {
    const out = [];
    for (let i = 0; i < DEFAULT_DIMENSIONS.length; i += 1) {
      out.push({ type: DEFAULT_DIMENSIONS[i].type, label: DEFAULT_DIMENSIONS[i].label, note: DEFAULT_DIMENSIONS[i].note || "" });
    }
    return out;
  }

  function normalizeDimensionSettings(value) {
    if (!Array.isArray(value) || !value.length) return cloneDefaultDimensions();
    const out = [];
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (typeof item === "string") {
        const label = item.trim();
        if (label) out.push({ type: "yesno", label, note: defaultDimensionNote(label, "yesno") });
      } else if (item && typeof item === "object") {
        const label = String(item.label || item.name || "").trim();
        const type = normalizeDimensionType(item.type);
        const note = String(item.note || item.remark || item.description || "").trim() || defaultDimensionNote(label, type);
        if (label) out.push({ type, label, note });
      }
    }
    return out.length ? out : cloneDefaultDimensions();
  }

  function defaultDimensionNote(label, type) {
    const normalizedLabel = normalizeText(label);
    const normalizedType = normalizeDimensionType(type);
    for (let i = 0; i < DEFAULT_DIMENSIONS.length; i += 1) {
      const item = DEFAULT_DIMENSIONS[i];
      if (normalizeDimensionType(item.type) === normalizedType && normalizeText(item.label) === normalizedLabel) {
        return item.note || "";
      }
    }
    return "";
  }

  function normalizeDimensionType(type) {
    const raw = String(type || "").trim().toLowerCase();
    if (raw === "open" || raw === "开放") return "open";
    return "yesno";
  }

  function saveSettings() {
    GM_setValue(SETTINGS_KEY, JSON.stringify(state.settings));
  }

  function loadJson(key, fallback) {
    try {
      const raw = GM_getValue(key, "");
      return raw ? JSON.parse(raw) : fallback;
    } catch (error) {
      return fallback;
    }
  }

  function scheduleCommunityCacheWrite() {
    if (!state.cacheWriteTimer) state.cacheWriteTimer = window.setTimeout(flushCommunityCache, 600);
  }

  function flushCommunityCache() {
    window.clearTimeout(state.cacheWriteTimer);
    state.cacheWriteTimer = 0;
    saveJson(JCACHE_KEY, state.jcourseCache);
  }

  function saveJson(key, value) {
    GM_setValue(key, JSON.stringify(value));
  }

  function injectStyles() {
    if (document.querySelector("#sjtu-course-plus-style")) return;
    const style = document.createElement("style");
    style.id = "sjtu-course-plus-style";
    style.textContent = `
      .jcp-toolbar {
        margin: 8px 0;
        padding: 8px 10px;
        border: 1px solid #bce8f1;
        background: #f7fcff;
        color: #333;
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 12px;
      }
      .jcp-toolbar button, .jcp-panel button, .jcp-summary-btn {
        border: 1px solid #c5d5e2;
        background: #fff;
        color: #295977;
        border-radius: 3px;
        padding: 3px 7px;
        line-height: 1.35;
        font-size: 12px;
        cursor: pointer;
      }
      .jcp-toolbar button.jcp-primary, .jcp-panel button.jcp-primary, .jcp-summary-btn.jcp-primary {
        border-color: #2e6da4;
        background: #337ab7;
        color: #fff;
      }
      .jcp-community-link, .jcp-summary-btn.jcp-primary {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        box-sizing: border-box;
        min-height: 24px;
        border: 1px solid #c5d5e2;
        background: #fff;
        color: #337ab7;
        border-radius: 3px;
        padding: 2px 6px;
        line-height: 1.35;
        font-size: 12px;
        white-space: nowrap;
        text-decoration: none;
        vertical-align: middle;
      }
      .jcp-summary-btn.jcp-primary { background: #edf5fb; }
      .jcp-community-link:hover, .jcp-summary-btn.jcp-primary:hover:not(:disabled) {
        color: #23527c;
        border-color: #9ebbd2;
        background: #e5f0f8;
        text-decoration: none;
      }
      .jcp-community-link::after {
        content: "";
        flex: 0 0 11px;
        height: 11px;
        background: currentColor;
        mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M9 2.5h4.5V7m0-4.5L7 9m-.5-5.5h-3v9h9v-3'/%3E%3C/svg%3E") center / contain no-repeat;
      }
      .jcp-toolbar button:disabled, .jcp-summary-btn:disabled {
        cursor: default;
        opacity: 0.65;
      }
      .jcp-preset-quick {
        display: inline-flex;
        align-items: center;
        margin-left: -1px;
        vertical-align: middle;
      }
      .jcp-preset-quick-select {
        width: auto;
        min-width: 112px;
        max-width: 210px;
        height: 24px;
        box-sizing: border-box;
        border: 1px solid #ccc;
        border-radius: 0;
        background: #fff;
        color: #333;
        padding: 2px 24px 2px 8px;
        font-size: 12px;
        line-height: 18px;
        cursor: pointer;
      }
      .jcp-preset-quick-select:focus {
        position: relative;
        z-index: 2;
        border-color: #720808;
        outline: 0;
        box-shadow: none;
      }
      .jcp-preset-quick-select:disabled { cursor: default; background: #f5f5f5; color: #999; }
      .jcp-badge {
        display: inline-block;
        margin-left: 6px;
        padding: 2px 5px;
        border-radius: 3px;
        border: 1px solid #ccd6dd;
        background: #f6f8fa;
        color: #333;
        font-size: 12px;
        font-style: normal;
        vertical-align: middle;
        white-space: normal;
      }
      .jcp-rating { border-color: #bce8f1; background: #eef9ff; color: #245269; }
      .jcp-summary { border-color: #d6e9c6; background: #f6fff0; color: #2b542c; }
      .jcp-warning { border-color: #faebcc; background: #fff8e5; color: #8a6d3b; }
      .jcp-conflict-tag { border-color: #ebccd1; background: #fff0f0; color: #a94442; }
      .jcp-ok-tag { border-color: #d6e9c6; background: #f6fff0; color: #2b542c; }
      .jcp-selected-tag { border-color: #bce8f1; background: #eef9ff; color: #245269; }
      .jcp-conflict-details {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: auto;
        white-space: nowrap;
        overflow: visible;
        font-family: inherit;
        line-height: 1.4;
        cursor: pointer;
      }
      .jcp-conflict-details::after {
        content: "";
        width: 5px;
        height: 5px;
        margin: -2px 2px 0 6px;
        border-right: 1px solid currentColor;
        border-bottom: 1px solid currentColor;
        transform: rotate(45deg);
      }
      .jcp-conflict-popover {
        display: none;
        position: absolute;
        z-index: 1060;
        top: calc(100% + 6px);
        right: var(--jcp-popover-right, 0px);
        width: max-content;
        min-width: 220px;
        max-width: min(360px, 80vw);
        padding: 9px 11px;
        border: 1px solid #e3b9b9;
        border-radius: 4px;
        background: #fff;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.16);
        color: #555;
        font-size: 12px;
        font-weight: normal;
        line-height: 1.5;
        text-align: left;
        white-space: normal;
      }
      .jcp-conflict-details:hover .jcp-conflict-popover,
      .jcp-conflict-details:focus .jcp-conflict-popover,
      .jcp-conflict-details.jcp-popover-open .jcp-conflict-popover { display: block; }
      .jcp-conflict-popover-layer { position: relative; z-index: 30; }
      .jcp-conflict-popover-layer .panel-body.table-responsive { overflow: visible; }
      .jcp-conflict-details.jcp-popover-up .jcp-conflict-popover { top: auto; bottom: calc(100% + 6px); }
      .jcp-conflict-popover strong { display: block; margin-bottom: 4px; color: #a94442; }
      .jcp-conflict-popover ul { margin: 0; padding-left: 18px; }
      .jcp-conflict-popover li + li { margin-top: 4px; }
      .jcp-title-rating {
        margin-left: 8px;
        margin-right: 8px;
        color: #31708f;
        font-size: 12px;
        font-weight: normal;
        white-space: nowrap;
        cursor: help;
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .jcp-course-conflict > .panel-heading { background: #fff4f4 !important; }
      tr.jcp-row-conflict { background: #fff4f4 !important; }
      tr.jcp-row-selected { background: #eef9ff !important; }
      .jcp-hidden-conflict { display: none !important; }
      .panel-heading[data-jcp-course-heading] {
        position: relative;
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px 12px;
        box-sizing: border-box;
        height: auto;
        min-height: 36px;
      }
      .panel-heading[data-jcp-course-heading] > .panel-title {
        flex: 1 1 22rem;
        min-width: 0;
        padding-right: 0;
        line-height: 1.55;
        overflow-wrap: anywhere;
      }
      /* Keep the native toggle in its own column, even on pages with absolute positioning. */
      .panel-heading[data-jcp-course-heading]:has(> .expand_close) {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto max-content;
        padding-right: 12px !important;
      }
      .panel-heading[data-jcp-course-heading] > .expand_close {
        grid-area: 1 / 3;
        position: static !important;
        inset: auto !important;
        margin: 0 !important;
        transform: none !important;
        align-self: center;
        justify-self: center;
      }
      .panel-heading[data-jcp-course-heading] > .jcp-heading-summary-line { grid-column: 1 / -1; }
      .panel-heading[data-jcp-course-heading]:has(.expand_close):not(:has(> .expand_close)) {
        padding-right: 48px !important;
      }
      .panel-heading[data-jcp-course-heading] :not(.jcp-heading-right) .expand_close {
        right: 12px !important;
        left: auto !important;
      }
      .jcp-heading-right {
        grid-area: 1 / 2;
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        padding: 0;
        margin-left: auto;
        justify-content: flex-end;
      }
      .panel-heading[data-jcp-course-heading] span.jcp-plan-label,
      #tjkbtable .jcp-plan-label {
        display: inline-block;
        vertical-align: middle;
        margin: 0 5px;
        padding: 1px 6px;
        border: 1px solid currentColor;
        border-radius: 4px;
        background: #f5f9fc;
        color: #42617a;
        font: 12px/1.45 "Microsoft YaHei", sans-serif;
        white-space: normal;
        cursor: help;
      }
      .jcp-plan-label::before { content: attr(data-label); }
      .jcp-plan-label:not([data-balance=""])::after {
        content: attr(data-balance);
        display: inline-block;
        margin-left: 6px;
        padding-left: 6px;
        border-left: 1px solid #b7cbd7;
        font-weight: 500;
      }
      #tjkbtable a[data-jcp-choice] { border-radius: 3px; box-decoration-break: clone; }
      #tjkbtable a[data-jcp-choice="已选"] { background-color: #d9f2df !important; color: #215c39 !important; }
      #tjkbtable a[data-jcp-choice="已选"]::after { content: " ✓"; font-weight: bold; }
      #tjkbtable a[data-jcp-choice="未选"] { background-color: #eef3f8 !important; color: #345f82 !important; }
      #tjkbtable a[data-jcp-choice]:hover { text-decoration: underline; }
      .panel-heading[data-jcp-course-heading] span.jcp-plan-label[data-label="交叉模块"],
      #tjkbtable span.jcp-plan-label[data-label="交叉"] { color: #654797; background: #f5efff; }
      :is(.panel-heading[data-jcp-course-heading], #tjkbtable) span.jcp-plan-label[data-kind="必修"] { color: #245c96; background: #edf6ff; }
      :is(.panel-heading[data-jcp-course-heading], #tjkbtable) span.jcp-plan-label[data-kind="限选"] { color: #875311; background: #fff6df; }
      :is(.panel-heading[data-jcp-course-heading], #tjkbtable) span.jcp-plan-label[data-kind="选修"] { color: #176e65; background: #edf9f6; }
      #tjkbtable a span.jcp-plan-label {
        margin: 0 3px 0 0;
        padding: 0 2px;
        font-size: 11px;
        line-height: 15px;
        vertical-align: 1px;
        cursor: inherit;
      }
      .jcp-plan-info { color: #517084; font-size: 12px; }
      .jcp-plan-info:empty { display: none; }
      .jcp-heading-right:empty { display: none; }
      .panel-heading[data-jcp-course-heading] .jcp-heading-right > .jcp-heading-status {
        order: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        min-height: 24px;
        min-width: 8.5em;
        margin: 0;
        padding: 2px 5px;
        font: 12px/1.35 "Microsoft YaHei", sans-serif;
        white-space: nowrap;
      }
      .jcp-review-actions {
        display: inline-flex;
        align-items: stretch;
        font: 12px/1.35 "Microsoft YaHei", sans-serif;
      }
      .panel-heading[data-jcp-course-heading] span.jcp-review-actions,
      .panel-heading[data-jcp-course-heading] .jcp-summary-card span { padding: 0; }
      .panel-heading[data-jcp-course-heading] .jcp-conflict-popover { padding: 9px 11px; }
      .jcp-review-actions > button.jcp-summary-btn {
        margin: 0;
        padding: 2px 8px;
        font: inherit;
        white-space: nowrap;
        color: #286090;
        background: #fff;
        border-color: #bfd3e1;
        border-radius: 0 4px 4px 0;
      }
      .jcp-review-actions > button.jcp-score-button {
        border-radius: 4px 0 0 4px;
        margin-right: -1px;
      }
      .jcp-review-actions > button.jcp-summary-btn:is(:hover,:focus-visible) { background: #edf6fd; z-index: 1; }
      .jcp-heading-right .jcp-community-link, .jcp-row-summary-wrap .jcp-community-link {
        color: #27648e;
        background: transparent;
        border: none;
        padding: 2px;
        font: 12px/1.35 "Microsoft YaHei", sans-serif;
      }
      .jcp-heading-right .jcp-community-link:hover, .jcp-row-summary-wrap .jcp-community-link:hover { text-decoration: underline; }
      @container (max-width: 810px) {
        .panel-heading[data-jcp-course-heading]:has(> .expand_close) {
          grid-template-columns: minmax(0, 1fr) max-content;
        }
        .panel-heading[data-jcp-course-heading] > .expand_close { grid-column: 2; }
        .panel-heading[data-jcp-course-heading] > .jcp-heading-right {
          grid-area: 2 / 1 / 3 / -1;
          margin: 0;
          justify-content: flex-start;
        }
        .panel-heading[data-jcp-course-heading] .jcp-heading-right > .jcp-heading-status { margin-left: auto; }
      }
      .panel:has(> [data-jcp-course-heading]) { container-type: inline-size; }
      .jcp-heading-status.jcp-warning { color: #526570; background: #fff; border-color: #c5d5e2; }
      .jcp-score { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .jcp-score-count { display: inline-flex; align-items: center; gap: 2px; color: #576976; font-size: 11px; }
      .jcp-score-warning { display: block; margin-top: 2px; color: #8a5b12; font-size: 11px; white-space: nowrap; }
      .jcp-score-sample { color: #815417; font-size: 11px; font-weight: normal; white-space: nowrap; }
      .panel-heading[data-jcp-course-heading] > span.jcp-heading-right,
      .panel-heading[data-jcp-course-heading] .jcp-score-button span { padding: 0; }
      button.jcp-summary-btn.jcp-score-button {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 4px;
        min-height: 24px;
        padding: 2px 6px;
        color: #337ab7;
        border-color: #c5d5e2;
      }
      button.jcp-score-button:hover:not(:disabled) { color: #23527c; background: #e5f0f8; border-color: #9ebbd2; }
      .jcp-heading-summary-line,
      .jcp-row-summary-card {
        flex: 1 0 100%;
        width: 100%;
        padding: 6px 8px;
        box-sizing: border-box;
        border: 1px solid #d5e1ea;
        border-radius: 4px;
        background: #fff;
        color: #333;
        font-size: 12px;
        font-weight: 400;
        line-height: 1.45;
        text-align: left;
      }
      .jcp-summary-card * { box-sizing: border-box; }
      .jcp-summary-card-head {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 2px 8px;
        margin-bottom: 3px;
        color: #245269;
      }
      .jcp-summary-card-head strong { font-size: inherit; }
      .jcp-summary-context { color: #576976; font-weight: 400; }
      .jcp-summary-state {
        display: flex;
        align-items: center;
        gap: 7px;
        color: #576976;
      }
      .jcp-summary-state.jcp-summary-error { color: #a94442; }
      .jcp-summary-loading-dots {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        min-width: 27px;
      }
      .jcp-summary-loading-dots span {
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: #337ab7;
        animation: jcp-pulse 1.1s ease-in-out infinite;
      }
      .jcp-summary-loading-dots span:nth-child(2) { animation-delay: 0.14s; }
      .jcp-summary-loading-dots span:nth-child(3) { animation-delay: 0.28s; }
      @keyframes jcp-pulse { 0%, 60%, 100% { opacity: 0.28; } 30% { opacity: 1; } }
      .jcp-summary-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
        gap: 3px 10px;
      }
      .jcp-summary-item {
        min-width: 0;
        padding: 4px 0 1px;
        border-top: 1px solid #e7edf2;
      }
      .jcp-summary-item-label {
        margin-right: 5px;
        color: #526570;
        font-weight: 600;
      }
      .jcp-summary-item-value {
        overflow-wrap: anywhere;
      }
      .jcp-summary-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        margin-top: 4px;
      }
      .jcp-summary-meta:empty { display: none; }
      .jcp-summary-meta .jcp-badge { margin: 0; background: #fff; }
      .jcp-row-summary-wrap {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        margin-top: 4px;
      }
      .jcp-action-cell { text-align: center; min-width: 120px; }
      .jcp-action-cell .jcp-review-actions { min-width: max-content; }
      .panel-body.table-responsive table:has(.jcp-action-cell) { min-width: 840px; }
      .jcp-row-summary-wrap .jcp-review-actions > button { padding-inline: 5px; }
      .jcp-action-cell .jcp-row-status { margin: 4px auto 0; }
      .jcp-summary-card .jcp-summary-card-head { background: #f5f9fc; margin: -6px -8px 6px; padding: 5px 8px; }
      .jcp-summary-card .jcp-summary-dismiss {
        margin-left: auto; border: 0; background: transparent; color: #526e80;
        font: 16px/1 sans-serif; padding: 1px 4px; cursor: pointer;
      }
      .jcp-summary-card .jcp-summary-dismiss:hover { background: #dfebf4; color: #245269; }
      .jcp-summary-card[hidden], .jcp-row-summary-detail[hidden] { display: none !important; }
      tr.jcp-row-summary-detail > td {
        padding: 0 8px 6px !important;
        border-top: 0 !important;
        background: #f8fbfd;
      }
      .jcp-row-summary-card { margin-top: 0; }
      .jcp-panel-mask { position: fixed; inset: 0; background: rgba(0,0,0,0.2); z-index: 9998; }
      .jcp-panel {
        position: fixed;
        top: 70px;
        right: 28px;
        width: 440px;
        max-width: calc(100vw - 40px);
        z-index: 9999;
        background: #fff;
        border: 1px solid #ccc;
        box-shadow: 0 4px 20px rgba(0,0,0,0.18);
        padding: 14px;
        color: #333;
        font-size: 13px;
      }
      .jcp-panel h4 { margin: 0 0 10px; font-size: 16px; }
      .jcp-panel label { display: block; margin: 9px 0 4px; font-weight: 600; }
      .jcp-panel input[type="text"], .jcp-panel input[type="password"], .jcp-panel input[type="number"], .jcp-panel textarea {
        width: 100%;
        box-sizing: border-box;
        border: 1px solid #ccc;
        border-radius: 3px;
        padding: 6px;
        font-size: 13px;
      }
      .jcp-panel textarea { min-height: 72px; resize: vertical; }
      .jcp-model-row {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .jcp-model-row select {
        flex: 1 1 auto;
        min-width: 0;
        box-sizing: border-box;
        border: 1px solid #ccc;
        border-radius: 3px;
        padding: 5px;
        font-size: 13px;
      }
      .jcp-model-row button {
        flex: 0 0 auto;
      }
      .jcp-dim-table {
        width: 100%;
        border-collapse: collapse;
        margin-top: 4px;
      }
      .jcp-dim-table th,
      .jcp-dim-table td {
        border: 1px solid #ddd;
        padding: 4px;
        vertical-align: middle;
      }
      .jcp-dim-table th {
        background: #f7f7f7;
        font-weight: 600;
        text-align: left;
      }
      .jcp-dim-table select,
      .jcp-dim-table input {
        width: 100%;
        box-sizing: border-box;
        border: 1px solid #ccc;
        border-radius: 3px;
        padding: 4px;
        font-size: 12px;
      }
      .jcp-dim-table .jcp-dim-type-cell { width: 78px; }
      .jcp-dim-table .jcp-dim-action-cell { width: 52px; text-align: center; }
      .jcp-dim-tools { margin-top: 6px; }
      .jcp-panel .jcp-actions { margin-top: 12px; display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
      .jcp-muted { color: #777; }
      .jcp-toolbar {
        position: relative;
        border-color: #d9e4ec;
        border-radius: 5px;
        background: linear-gradient(135deg, #fbfdff 0%, #f3f8fc 100%);
        box-shadow: 0 1px 3px rgba(34, 78, 112, 0.08);
        padding: 9px 12px;
      }
      .jcp-toolbar-brand { display: inline-flex; align-items: center; gap: 7px; color: #245269; }
      .jcp-toolbar-mark {
        display: inline-flex;
        width: 20px;
        height: 20px;
        align-items: center;
        justify-content: center;
        color: #337ab7;
        font-size: 11px;
      }
      .jcp-toolbar-spacer { flex: 1 1 auto; }
      .jcp-status { color: #6a7c89; }
      .jcp-notice {
        position: fixed;
        right: 24px;
        bottom: 24px;
        z-index: 10001;
        max-width: min(420px, calc(100vw - 48px));
        padding: 10px 13px;
        border: 1px solid #bce8f1;
        border-radius: 5px;
        background: #f2fbff;
        color: #245269;
        box-shadow: 0 5px 18px rgba(0,0,0,0.16);
        font-size: 13px;
      }
      .jcp-notice-error { border-color: #ebccd1; background: #fff7f7; color: #a94442; }
      .jcp-panel-mask { background: rgba(23, 38, 50, 0.26); backdrop-filter: blur(1px); }
      .jcp-panel {
        top: 5vh;
        left: 0;
        right: 0;
        margin: 0 auto;
        box-sizing: border-box;
        width: min(760px, calc(100vw - 48px));
        max-height: 90vh;
        overflow: auto;
        border: 0;
        border-radius: 8px;
        box-shadow: 0 12px 38px rgba(18, 48, 68, 0.25);
        padding: 0;
      }
      .jcp-panel button:not(:disabled):not(.jcp-primary):hover,
      .jcp-toolbar button:not(:disabled):not(.jcp-primary):hover { background: #edf6fc; border-color: #94b9d6; }
      .jcp-panel button.jcp-primary:hover, .jcp-toolbar button.jcp-primary:hover { background: #286090; }
      .jcp-panel :focus-visible, .jcp-toolbar :focus-visible { outline: 2px solid #337ab7; outline-offset: 2px; }
      dialog.jcp-update { inset: 0; margin: auto; width: min(520px, calc(100vw - 32px)); }
      dialog.jcp-update::backdrop { background: rgba(23, 38, 50, 0.3); }
      .jcp-update h4 small { color: #607989; font-size: 12px; }
      .jcp-update .jcp-panel-body { padding: 4px 18px; }
      .jcp-update .jcp-panel-body > div { display: grid; grid-template-columns: 7em 1fr; line-height: 1.65; color: #465d6b; padding: 12px 0; }
      .jcp-update .jcp-panel-body > div:only-child { display: block; }
      .jcp-update .jcp-panel-body > div + div { border-top: 1px solid #e7eef3; }
      .jcp-update strong { color: #245269; }
      .jcp-update .jcp-panel-footer { align-items: center; flex-wrap: wrap; }
      .jcp-update a { color: #337ab7; font-size: 12px; }
      .jcp-panel-header {
        position: sticky;
        top: 0;
        z-index: 2;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 13px 16px;
        border-bottom: 1px solid #dbe5ec;
        background: #f7fbfe;
      }
      .jcp-panel-header h4 { margin: 0; color: #245269; }
      .jcp-panel-body { padding: 4px 16px 16px; }
      .jcp-section { padding: 16px 0 2px; }
      .jcp-section + .jcp-section { margin-top: 14px; border-top: 1px solid #dbe5ec; }
      .jcp-section-title { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .jcp-section-title h5 { margin: 0; font-size: 14px; color: #245269; }
      .jcp-section-actions { display: flex; align-items: center; gap: 6px; }
      .jcp-setting-stack, .jcp-preset-list, .jcp-recommendation-list {
        display: grid;
        margin-top: 9px;
        border: 1px solid #dbe5ec;
        border-radius: 5px;
        overflow: hidden;
      }
      .jcp-setting-option + .jcp-setting-option, .jcp-preset-card + .jcp-preset-card,
      .jcp-recommendation-card + .jcp-recommendation-card { border-top: 1px solid #e4edf3; }
      .jcp-setting-option:hover, .jcp-preset-card:hover, .jcp-recommendation-card:hover { background: #f5faff; }
      .jcp-setting-option {
        display: flex !important;
        align-items: center;
        justify-content: space-between;
        gap: 18px;
        margin: 0 !important;
        padding: 10px 11px;
        background: #fff;
        font-weight: 400 !important;
        cursor: pointer;
      }
      .jcp-setting-copy { min-width: 0; }
      .jcp-setting-copy strong { display: block; color: #334; font-size: 13px; }
      .jcp-setting-copy small { display: block; margin-top: 2px; color: #71808a; font-size: 12px; font-weight: 400; line-height: 1.5; }
      .jcp-setting-option input[type="checkbox"] { flex: 0 0 auto; margin: 0; accent-color: #337ab7; width: 15px; height: 15px; }
      .jcp-field-grid { display: grid; grid-template-columns: minmax(0, 1fr) 180px; gap: 10px 12px; margin-top: 10px; }
      .jcp-field-grid label { margin: 0; color: #667782; font-size: 12px; font-weight: 500; }
      .jcp-field-grid input { margin-top: 4px; }
      .jcp-field-help { grid-column: 1 / -1; margin: -2px 0 0; }
      .jcp-cache-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin-top: 9px; }
      .jcp-cache-row .jcp-muted { margin: 0; }
      .jcp-provider-list { display: grid; gap: 9px; margin-top: 8px; }
      .jcp-provider-card {
        border: 1px solid #d8e1e8;
        border-radius: 6px;
        background: #fff;
        padding: 10px;
      }
      .jcp-provider-card.jcp-active-provider { border-color: #7eb7dc; box-shadow: 0 0 0 2px rgba(51,122,183,0.08); }
      .jcp-provider-head { display: flex; align-items: center; gap: 7px; margin-bottom: 7px; }
      .jcp-provider-head strong { flex: 1 1 auto; color: #245269; }
      .jcp-provider-tag { padding: 1px 5px; border-radius: 9px; background: #eef6fb; color: #31708f; font-size: 11px; }
      .jcp-provider-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px 10px; }
      .jcp-provider-grid label { margin: 0; font-size: 12px; font-weight: 500; color: #667782; }
      .jcp-provider-grid input { margin-top: 3px; }
      .jcp-provider-endpoint,
      .jcp-provider-model-field { min-width: 0; }
      .jcp-preset-panel { width: min(700px, calc(100vw - 48px)); }
      .jcp-preset-create {
        display: grid;
        grid-template-columns: minmax(180px, 1fr) auto;
        gap: 8px;
        align-items: end;
        margin-top: 9px;
      }
      .jcp-preset-create label { margin: 0; color: #667782; font-size: 12px; font-weight: 500; }
      .jcp-preset-create input { margin-top: 4px; }
      .jcp-recommendation-list:empty { display: none; }
      .jcp-preset-card,
      .jcp-recommendation-card {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 11px;
      }
      .jcp-recommendation-card { background: #fbfdff; }
      .jcp-preset-main { flex: 1 1 auto; min-width: 0; }
      .jcp-preset-main strong { display: block; color: #245269; font-size: 13px; }
      .jcp-recommendation-card .jcp-preset-main strong { color: #356635; }
      .jcp-preset-summary { margin-top: 4px; color: #71808a; font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }
      .jcp-preset-actions { display: flex; flex: 0 0 auto; gap: 6px; }
      .jcp-preset-empty {
        padding: 12px;
        border: 0;
        color: #71808a;
        text-align: center;
        background: #fafcfd;
      }
      .jcp-credit-gap {
        display: inline-block;
        margin-left: 6px;
        padding: 1px 6px;
        border-radius: 9px;
        background: #fff0d5;
        color: #8a6d3b;
        font-size: 11px;
        font-weight: 400;
      }
      .jcp-recommendation-status { margin: 8px 0 0; }
      #xskbtable td.jcp-finder-cell { position: relative; }
      #xskbtable button.jcp-finder-trigger {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        display: grid;
        place-items: center;
        background: transparent;
        color: #245269;
        border: 0;
        margin: 0;
        padding: 0;
      }
      #xskbtable .jcp-finder-trigger svg { display: block; opacity: 0; }
      #xskbtable button.jcp-finder-trigger:hover,
      #xskbtable button.jcp-finder-trigger:focus-visible {
        background: rgba(255, 255, 255, .82);
      }
      #xskbtable .jcp-finder-trigger:hover svg,
      #xskbtable .jcp-finder-trigger:focus-visible svg { opacity: 1; }
      .jcp-finder-panel { width: min(950px, calc(100vw - 32px)); }
      .jcp-finder-results { overflow-x: auto; }
      .jcp-finder-table { width: 100%; margin: 8px 0 0; font-size: 12px; }
      .jcp-finder-table td, .jcp-finder-table th { padding: 8px; vertical-align: middle; }
      .jcp-finder-table td:first-child { min-width: 125px; }
      .jcp-finder-table small { display: block; color: #637581; }
      .jcp-finder-table .jcp-finder-schedule { width: 1%; text-align: center; white-space: nowrap; }
      .jcp-finder-actions { display: inline-flex; gap: 4px; align-items: center; white-space: nowrap; }
      .jcp-panel .jcp-finder-actions > button { min-height: 24px; padding: 2px 6px; }
      .jcp-finder-conflict { color: #a33a2d; }
      .jcp-panel-footer {
        position: sticky;
        bottom: 0;
        display: flex;
        justify-content: space-between;
        gap: 10px;
        padding: 11px 16px;
        border-top: 1px solid #dbe5ec;
        background: #fff;
      }
      .jcp-panel-footer .jcp-actions { margin: 0; }
      .jcp-icon-close { border: 0 !important; background: transparent !important; font-size: 18px !important; color: #71808a !important; }
      @media (max-width: 760px) {
        .jcp-toolbar-spacer { display: none; }
        .jcp-status { order: 1; width: 100%; }
        .jcp-toolbar-brand { margin-right: auto; }
        .jcp-update .jcp-panel-body > div { grid-template-columns: 1fr; gap: 3px; }
        .jcp-section-title, .jcp-provider-head, .jcp-section-actions { flex-wrap: wrap; }
        .jcp-provider-grid { grid-template-columns: minmax(0, 1fr); }
        .jcp-field-grid { grid-template-columns: 1fr; }
        .jcp-field-help { grid-column: auto; }
        .jcp-cache-row { align-items: flex-start; flex-direction: column; }
        .jcp-preset-create { grid-template-columns: 1fr; }
        .jcp-preset-card, .jcp-recommendation-card { align-items: flex-start; flex-direction: column; }
        .jcp-preset-actions { width: 100%; }
      }
    `;
    document.documentElement.appendChild(style);
  }

  function showUpdateGuide(preview = false) {
    const version = typeof GM_info !== "undefined" && GM_info?.script?.version;
    if (!version && !preview) return;
    const key = "sjtuCoursePlus.lastVersion";
    if (!preview) {
      const previous = GM_getValue(key, "");
      if (previous === version) return;
      if (!previous && !GM_getValue(SETTINGS_KEY, "") && !Object.keys(state.jcourseCache).length && !Object.keys(state.llmCache).length) {
        GM_setValue(key, version);
        return;
      }
    }
    const dialog = document.createElement("dialog");
    dialog.className = "jcp-panel jcp-update";
    dialog.setAttribute("aria-labelledby", "jcp-update-title");
    dialog.innerHTML = `
      <div class="jcp-panel-header">
        <h4 id="jcp-update-title">交大选课助手+ ${preview ? "更新指引" : "已更新"} <small>${version ? "v" + escapeHtml(version) : ""}</small></h4>
        <button type="button" class="jcp-icon-close" aria-label="关闭">×</button>
      </div>
      <div class="jcp-panel-body">
        ${!version || version.split("-")[0] === "1.0.0" ? `
          <div><strong>培养方案</strong>推荐课表用底色区分已选和未选。悬停在模块标签上，查看学分缺口及估算依据。</div>
          <div><strong>按节次找课</strong>点击侧栏课表中的放大镜，按冲突和评分挑选通识或公选课。</div>
          <div><strong>先看评分</strong>点击「查看评分」即可查看均分和人数，无需调用 AI。样本较少或近期评分变化较大时会有提示。</div>
          <div><strong>使用交大对话</strong>登录交大对话后，在「设置」中选择该来源，即可用它总结评价。</div>
          <div><strong>保存筛选条件</strong>在查询按钮旁选择「添加……」，还可按通识学分缺口创建条件。</div>
        ` : '<div>请查看更新记录了解本次改动，在「设置」中调整课程列表和评价来源。</div>'}
      </div>
      <div class="jcp-panel-footer">
        <a href="https://github.com/yingyx/sjtu-user-scripts/blob/main/scripts/sjtu-course-assistant-plus/CHANGELOG.md" target="_blank" rel="noopener noreferrer">更新记录 ↗</a>
        <div class="jcp-actions">${preview ? "" : '<button type="button" class="jcp-settings">打开设置</button>'}<button type="button" class="jcp-primary" autofocus>知道了</button></div>
      </div>`;
    dialog.addEventListener("click", (event) => {
      if (!event.target.closest("button")) return;
      dialog.close();
      if (event.target.closest(".jcp-settings")) openSettingsPanel();
    });
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.appendChild(dialog);
    dialog.showModal();
    if (!preview) GM_setValue(key, version);
  }

  function ensureToolbar() {
    const recommended = isRecommendedTimetable();
    const existing = document.querySelector(".jcp-toolbar");
    const recommendedGrid = recommended ? document.querySelector("#courseGrid") || document.querySelector("#tjkbtable") : null;
    if (recommended && !recommendedGrid) {
      existing?.remove();
      return false;
    }
    if (existing) {
      if (!recommended) ensurePresetQuickSelect();
      return true;
    }
    const toolbar = document.createElement("div");
    toolbar.className = "jcp-toolbar";
    toolbar.innerHTML = `
      <strong class="jcp-toolbar-brand"><span class="jcp-toolbar-mark"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-9 3v5m-2.5-2.5h5"/></svg></span>交大选课助手+</strong>
      <span class="jcp-muted jcp-status">准备扫描课程</span>
      <span class="jcp-plan-info" role="status"></span>
      <span class="jcp-toolbar-spacer"></span>
      ${recommended ? "" : '<button type="button" class="jcp-presets">筛选条件</button>'}
      <button type="button" class="jcp-primary jcp-rescan">重新扫描</button>
      <button type="button" class="jcp-settings">设置</button>
    `;
    const searchBox = recommended ? null : document.querySelector("#searchBox");
    const target = recommendedGrid || searchBox || document.querySelector("#contentBox, .tjxk_list") || document.body;
    if (target === document.body) {
      document.body.insertAdjacentElement("afterbegin", toolbar);
    } else {
      target.insertAdjacentElement(target === searchBox ? "afterend" : "beforebegin", toolbar);
    }
    toolbar.querySelector(".jcp-presets")?.addEventListener("click", openPresetPanel);
    toolbar.querySelector(".jcp-rescan").addEventListener("click", () => {
      if (state.plan && !state.plan.loading && (state.plan.failed || !state.plan.previous)) state.plan = null;
      scanNow();
    });
    toolbar.querySelector(".jcp-settings").addEventListener("click", openSettingsPanel);
    if (!recommended) ensurePresetQuickSelect();
    return true;
  }

  function ensurePresetQuickSelect() {
    const searchBox = document.querySelector("#searchBox");
    const query = searchBox ? searchBox.querySelector("button[name='query']") : null;
    if (!query || !query.parentElement) return;
    let select = searchBox.querySelector(".jcp-preset-quick-select");
    if (!select) {
      const wrapper = document.createElement("span");
      wrapper.className = "jcp-preset-quick";
      select = document.createElement("select");
      select.className = "jcp-preset-quick-select";
      select.setAttribute("aria-label", "筛选条件");
      select.title = "选择后立即应用并查询";
      wrapper.appendChild(select);
      query.insertAdjacentElement("afterend", wrapper);
      select.addEventListener("change", async () => {
        if (select.value === "+") {
          select.value = "";
          openPresetPanel();
          return;
        }
        const preset = presetById(select.value);
        if (!preset) return;
        select.disabled = true;
        try {
          await applyPreset(preset);
        } finally {
          select.disabled = false;
          select.value = "";
        }
      });
    }
    const wrapper = select.closest(".jcp-preset-quick");
    if (wrapper && query.nextElementSibling !== wrapper) query.insertAdjacentElement("afterend", wrapper);
    observePresetQuickSelectMetrics(wrapper, select, query);
    ensureResetAutoQuery(searchBox);
    syncPresetQuickSelect();
  }

  function syncPresetQuickSelectMetrics(select, query) {
    if (!select || !query) return;
    const height = query.offsetHeight;
    const style = window.getComputedStyle(query);
    if (height > 0) select.style.height = `${height}px`;
    select.style.fontSize = style.fontSize;
    select.style.lineHeight = style.lineHeight;
    select.style.paddingTop = style.paddingTop;
    select.style.paddingBottom = style.paddingBottom;
  }

  function observePresetQuickSelectMetrics(wrapper, select, query) {
    if (!wrapper || wrapper._jcpMetricTarget === query) return;
    if (wrapper._jcpResizeObserver) wrapper._jcpResizeObserver.disconnect();
    wrapper._jcpMetricTarget = query;
    const sync = () => syncPresetQuickSelectMetrics(select, query);
    sync();
    if (typeof ResizeObserver === "function") {
      wrapper._jcpResizeObserver = new ResizeObserver(sync);
      wrapper._jcpResizeObserver.observe(query);
    }
  }

  function ensureResetAutoQuery(searchBox) {
    const reset = searchBox ? searchBox.querySelector("button[name='reset']") : null;
    if (!reset || reset.dataset.jcpAutoQueryBound === "1") return;
    reset.dataset.jcpAutoQueryBound = "1";
    reset.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      window.setTimeout(async () => {
        await waitForCondition(() => {
          const selected = searchBox.querySelector(".selecteds .selected[index]");
          const input = searchBox.querySelector("input[name='searchInput']");
          return !selected && (!input || !input.value);
        }, 1500);
        const query = searchBox.querySelector("button[name='query']");
        if (query && !query.disabled) clickElement(query);
      }, 0);
    });
  }

  function syncPresetQuickSelect() {
    const select = document.querySelector("#searchBox .jcp-preset-quick-select");
    if (!select) return;
    const presets = state.settings.presets || [];
    const signature = JSON.stringify(presets);
    if (select._jcpPresetSignature === signature) return;
    select._jcpPresetSignature = signature;
    select.innerHTML = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "筛选条件";
    select.appendChild(placeholder);
    for (let i = 0; i < presets.length; i += 1) {
      const option = document.createElement("option");
      option.value = presets[i].id;
      option.textContent = presets[i].label;
      option.title = presetSummaryText(presets[i]);
      select.appendChild(option);
    }
    select.appendChild(new Option("添加……", "+"));
    select.value = "";
  }

  function syncSjtuExpandToggle(toggle, expanded) {
    if (!toggle || !toggle.classList) return;
    toggle.classList.toggle("close1", expanded);
    toggle.classList.toggle("expand1", !expanded);
    toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
  }

  function preserveOtherExpandedCourses(event) {
    if (!event || !event.target || !event.target.closest) return;
    if (event.target.closest(".jcp-heading-right, .jcp-summary-card")) return;
    const heading = event.target.closest(".panel-heading.kc_head");
    if (!heading || !heading.closest(".panel.panel-info")) return;
    const clickedPanel = heading.closest(".panel.panel-info");
    const panels = document.querySelectorAll(".panel.panel-info");
    const expanded = [];
    for (let i = 0; i < panels.length; i += 1) {
      if (panels[i] === clickedPanel) continue;
      const body = panels[i].querySelector(".panel-body.table-responsive, .panel-body");
      if (body && !isElementHidden(body)) expanded.push({ body, toggle: panels[i].querySelector(".expand_close") });
    }
    if (!expanded.length) return;
    window.setTimeout(() => {
      for (let i = 0; i < expanded.length; i += 1) {
        expanded[i].body.style.display = "block";
        syncSjtuExpandToggle(expanded[i].toggle, true);
      }
    }, 0);
  }

  function openPresetPanel() {
    closeSettingsPanel();
    const mask = document.createElement("div");
    mask.className = "jcp-panel-mask";
    const panel = document.createElement("div");
    panel.className = "jcp-panel jcp-preset-panel";
    const snapshot = captureCurrentPreset("");
    panel.innerHTML = `
      <div class="jcp-panel-header">
        <h4>交大选课助手+ 筛选条件</h4>
        <button type="button" class="jcp-icon-close jcp-preset-close" title="关闭" aria-label="关闭">×</button>
      </div>
      <div class="jcp-panel-body">
        <section class="jcp-section">
          <div class="jcp-section-title"><h5>保存当前筛选</h5></div>
          <p class="jcp-muted">保存当前课程类型、关键字和高级条件，以后一键恢复并查询。</p>
          <div class="jcp-preset-create">
            <label>条件名称<input type="text" class="jcp-preset-name" maxlength="40" value="${escapeAttr(defaultPresetLabel(snapshot))}" placeholder="例如：闵行自然科学有余量"></label>
            <button type="button" class="jcp-primary jcp-save-preset">保存当前筛选</button>
          </div>
        </section>
        <section class="jcp-section">
          <div class="jcp-section-title"><h5>我的条件</h5></div>
          <div class="jcp-preset-list"></div>
        </section>
        <section class="jcp-section">
          <div class="jcp-section-title">
            <h5>通识学分建议</h5>
            <button type="button" class="jcp-refresh-recommendations">重新检查</button>
          </div>
          <p class="jcp-muted">根据修业情况、个人课表和选课名单估算。学号、成绩和选课明细仅用于本次检查。</p>
          <p class="jcp-muted">${CREDIT_DISCLAIMER}</p>
          <p class="jcp-muted jcp-recommendation-status">正在检查修业要求…</p>
          <div class="jcp-recommendation-list"></div>
        </section>
      </div>
      <div class="jcp-panel-footer">
        <span class="jcp-muted">条件仅保存在用户脚本本地存储中</span>
        <div class="jcp-actions"><button type="button" class="jcp-preset-close">关闭</button></div>
      </div>`;
    document.body.appendChild(mask);
    document.body.appendChild(panel);
    mask.addEventListener("click", closeSettingsPanel);
    const closeButtons = panel.querySelectorAll(".jcp-preset-close");
    for (let i = 0; i < closeButtons.length; i += 1) closeButtons[i].addEventListener("click", closeSettingsPanel);
    panel.querySelector(".jcp-save-preset").addEventListener("click", () => saveCurrentPreset(panel));
    panel.querySelector(".jcp-refresh-recommendations").addEventListener("click", () => loadGeneralEducationRecommendations(panel, true));
    panel.addEventListener("click", (event) => handlePresetPanelClick(event, panel));
    renderPresetList(panel);
    loadGeneralEducationRecommendations(panel);
  }

  function handlePresetPanelClick(event, panel) {
    const target = event.target;
    if (!target || !target.classList) return;
    if (target.classList.contains("jcp-apply-preset")) {
      const preset = presetById(target.dataset.presetId);
      if (!preset) return;
      target.disabled = true;
      applyPreset(preset).finally(() => {
        target.disabled = false;
      });
    } else if (target.classList.contains("jcp-delete-preset")) {
      deletePreset(target.dataset.presetId);
      renderPresetList(panel);
    } else if (target.classList.contains("jcp-create-recommendation")) {
      const index = Number(target.dataset.recommendationIndex);
      const recommendation = panel._jcpRecommendations && panel._jcpRecommendations[index];
      if (!recommendation) return;
      if (hasEquivalentPreset(recommendation)) {
        target.disabled = true;
        target.textContent = "已创建";
        return;
      }
      state.settings.presets.push(recommendation);
      saveSettings();
      syncPresetQuickSelect();
      target.disabled = true;
      target.textContent = "已创建";
      renderPresetList(panel);
      showNotice(`已创建筛选条件“${recommendation.label}”`);
    }
  }

  function captureCurrentPreset(label) {
    const activeTab = currentCourseTypeTab();
    const filters = [];
    const selected = document.querySelectorAll("#searchBox .selecteds .selected[index]");
    for (let i = 0; i < selected.length; i += 1) {
      const index = selected[i].getAttribute("index") || "";
      const source = findFilterSource(index, "");
      const descriptor = source ? filterDescriptorFromNode(source) : selectedFilterDescriptor(selected[i]);
      if (descriptor) filters.push(descriptor);
    }
    const inputs = [];
    const inputNodes = document.querySelectorAll("#searchBox .items[name] input.fixed");
    for (let i = 0; i < inputNodes.length; i += 1) {
      const value = normalizeText(inputNodes[i].value);
      const items = inputNodes[i].closest(".items[name]");
      if (value && items) inputs.push({ group: items.getAttribute("name") || "", value });
    }
    const search = document.querySelector("#searchBox input[name='searchInput']");
    return {
      id: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      label: normalizeText(label).slice(0, 40),
      tabCode: activeTab ? courseTypeCode(activeTab) : "",
      tabLabel: activeTab ? normalizeText(activeTab.textContent) : "",
      search: search ? normalizeText(search.value).slice(0, 120) : "",
      filters,
      inputs,
    };
  }

  function currentCourseTypeTab() {
    const tabs = document.querySelectorAll("[id^='tab_kklx_']");
    for (let i = 0; i < tabs.length; i += 1) {
      if ((tabs[i].parentElement && tabs[i].parentElement.classList.contains("active")) || tabs[i].classList.contains("active") || tabs[i].getAttribute("aria-selected") === "true") {
        return tabs[i];
      }
    }
    return null;
  }

  function courseTypeCode(tab) {
    const match = String(tab && tab.id || "").match(/^tab_kklx_([^_]+)/);
    return match ? match[1] : "";
  }

  function defaultPresetLabel(preset) {
    const parts = [];
    if (preset.tabLabel) parts.push(preset.tabLabel.replace(/课程$/, ""));
    for (let i = 0; i < preset.filters.length && parts.length < 4; i += 1) {
      const label = preset.filters[i].label;
      parts.push(label.indexOf(":") >= 0 ? label.slice(label.indexOf(":") + 1) : label);
    }
    if (preset.search) parts.push(preset.search);
    return parts.length ? parts.join(" · ") : "我的筛选条件";
  }

  function selectedFilterDescriptor(node) {
    const index = node && node.getAttribute ? node.getAttribute("index") || "" : "";
    const link = node && node.querySelector ? node.querySelector("a") : null;
    const label = normalizeText(link ? link.textContent : node ? node.textContent : "");
    const separator = index.lastIndexOf("_");
    const group = separator > 0 ? index.slice(0, separator) : index;
    return index && group ? { index, group, value: separator > 0 ? index.slice(separator + 1) : "", label } : null;
  }

  function filterDescriptorFromNode(node) {
    if (!node || !node.getAttribute) return null;
    const items = node.closest(".items[name]");
    const group = items ? items.getAttribute("name") || "" : "";
    const index = node.getAttribute("index") || "";
    const link = node.querySelector("a");
    if (!group || !index || !link) return null;
    const row = node.closest(".condition-row");
    const titleNode = row ? row.querySelector(".title") : null;
    const title = normalizeText(titleNode ? titleNode.textContent : "").replace(/[：:]$/, "");
    const text = normalizeText(link.textContent);
    const key = link.getAttribute("key") || (index.indexOf(`${group}_`) === 0 ? index.slice(group.length + 1) : "");
    return { index, group, value: key, label: title ? `${title}:${text}` : text };
  }

  function findFilterSource(index, group) {
    const nodes = document.querySelectorAll("#searchBox [index]");
    for (let i = 0; i < nodes.length; i += 1) {
      if (nodes[i].getAttribute("index") !== index) continue;
      const items = nodes[i].closest(".items[name]");
      if (!items) continue;
      if (!group || items.getAttribute("name") === group) return nodes[i];
    }
    return null;
  }

  function saveCurrentPreset(panel) {
    const nameInput = panel.querySelector(".jcp-preset-name");
    const preset = captureCurrentPreset(nameInput ? nameInput.value : "");
    if (!preset.label) {
      showNotice("请先填写筛选条件名称", "error");
      if (nameInput) nameInput.focus();
      return;
    }
    state.settings.presets.push(preset);
    saveSettings();
    syncPresetQuickSelect();
    renderPresetList(panel);
    showNotice(`已保存筛选条件“${preset.label}”`);
  }

  function presetById(id) {
    const presets = state.settings.presets || [];
    for (let i = 0; i < presets.length; i += 1) {
      if (presets[i].id === id) return presets[i];
    }
    return null;
  }

  function deletePreset(id) {
    const presets = state.settings.presets || [];
    const next = [];
    for (let i = 0; i < presets.length; i += 1) {
      if (presets[i].id !== id) next.push(presets[i]);
    }
    state.settings.presets = next;
    saveSettings();
    syncPresetQuickSelect();
  }

  function renderPresetList(panel) {
    const list = panel.querySelector(".jcp-preset-list");
    if (!list) return;
    const presets = state.settings.presets || [];
    if (!presets.length) {
      list.innerHTML = '<div class="jcp-preset-empty">还没有保存的筛选条件</div>';
      return;
    }
    const html = [];
    for (let i = 0; i < presets.length; i += 1) {
      html.push(`
        <div class="jcp-preset-card">
          <div class="jcp-preset-main">
            <strong>${escapeHtml(presets[i].label)}</strong>
            <div class="jcp-preset-summary">${escapeHtml(presetSummaryText(presets[i]))}</div>
          </div>
          <div class="jcp-preset-actions">
            <button type="button" class="jcp-primary jcp-apply-preset" data-preset-id="${escapeAttr(presets[i].id)}">应用</button>
            <button type="button" class="jcp-delete-preset" data-preset-id="${escapeAttr(presets[i].id)}">删除</button>
          </div>
        </div>`);
    }
    list.innerHTML = html.join("");
  }

  function presetSummaryText(preset) {
    const parts = [];
    if (preset.tabLabel) parts.push(`类型:${preset.tabLabel}`);
    for (let i = 0; i < preset.filters.length; i += 1) parts.push(preset.filters[i].label);
    for (let i = 0; i < preset.inputs.length; i += 1) parts.push(`${preset.inputs[i].group}:${preset.inputs[i].value}`);
    if (preset.search) parts.push(`关键字:${preset.search}`);
    return parts.join(" · ") || "无额外条件";
  }

  function presetFingerprint(preset) {
    const parts = [preset.tabCode || "", preset.tabLabel || "", preset.search || ""];
    const filters = preset.filters || [];
    for (let i = 0; i < filters.length; i += 1) parts.push(`${filters[i].group}:${filters[i].index}:${filters[i].value}`);
    const inputs = preset.inputs || [];
    for (let i = 0; i < inputs.length; i += 1) parts.push(`${inputs[i].group}:${inputs[i].value}`);
    return parts.join("|");
  }

  function hasEquivalentPreset(candidate) {
    const fingerprint = presetFingerprint(candidate);
    const presets = state.settings.presets || [];
    for (let i = 0; i < presets.length; i += 1) {
      if (presetFingerprint(presets[i]) === fingerprint) return true;
    }
    return false;
  }

  async function applyPreset(preset) {
    if (state.applyingPreset) return;
    state.applyingPreset = true;
    try {
      const tab = findCourseTypeTab(preset);
      if ((preset.tabLabel || preset.tabCode) && !tab) throw new Error("找不到对应的课程栏目");
      const activeTab = currentCourseTypeTab();
      if (tab && tab !== activeTab) {
        clickElement(tab);
        if (!await waitForCondition(() => {
          const current = currentCourseTypeTab();
          return current && current === findCourseTypeTab(preset);
        }, 8000)) {
          throw new Error("课程栏目加载超时");
        }
      }
      const reset = document.querySelector("#searchBox button[name='reset']");
      if (reset) {
        clickElement(reset);
        if (!await waitForCondition(() => !document.querySelector("#searchBox .selecteds .selected[index]"), 2500)) {
          throw new Error("重置筛选条件超时");
        }
      }
      let category;
      const savedFilters = [];
      for (const filter of preset.filters) {
        if (filter.index.startsWith("category:")) category = filter;
        else savedFilters.push(filter);
      }
      let sources = category ? generalEducationCategoryFilters(category.value) : [];
      if (category && !sources.length) {
        for (const link of document.querySelectorAll("#searchBox a.down")) {
          if (!link.getClientRects().length || normalizeText(link.textContent) !== "展开") continue;
          clickElement(link);
          break;
        }
        await waitForCondition(() => {
          sources = generalEducationCategoryFilters(category.value);
          return sources.length;
        }, 5000);
        if (!sources.length) throw new Error(`当前课程栏目没有“${category.value}”筛选项`);
      }
      let missing = 0;
      for (const filter of [...savedFilters, ...sources]) {
        const source = findFilterSource(filter.index, filter.group);
        const link = source ? source.querySelector("a") : null;
        if (link) clickElement(link);
        else missing += 1;
      }
      for (let i = 0; i < preset.inputs.length; i += 1) {
        const items = findFilterItems(preset.inputs[i].group);
        const input = items ? items.querySelector("input.fixed") : null;
        const sure = items ? items.querySelector("button.sure") : null;
        if (input) {
          input.value = preset.inputs[i].value;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          if (sure) clickElement(sure);
        } else {
          missing += 1;
        }
      }
      const search = document.querySelector("#searchBox input[name='searchInput']");
      if (search) {
        search.value = preset.search || "";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        search.dispatchEvent(new Event("change", { bubbles: true }));
      }
      let query;
      await waitForCondition(() => {
        query = document.querySelector("#searchBox button[name='query']:not(:disabled)");
        return query;
      }, 8000);
      if (!query) throw new Error("选课页面查询按钮暂不可用");
      clickElement(query);
      closeSettingsPanel();
      const message = preset.courseSearch ? `已提交“${preset.label}”的查询` : `已应用筛选条件“${preset.label}”`;
      showNotice(missing ? `${message}，${missing} 个条件未应用` : message, missing ? "error" : "");
    } catch (error) {
      reportError("应用筛选条件失败", error);
    } finally {
      state.applyingPreset = false;
    }
  }

  function findCourseTypeTab(preset) {
    const tabs = document.querySelectorAll("[id^='tab_kklx_']");
    let codeFallback = null;
    for (let i = 0; i < tabs.length; i += 1) {
      const label = normalizeText(tabs[i].textContent);
      const code = courseTypeCode(tabs[i]);
      if (preset.tabLabel && label === preset.tabLabel) return tabs[i];
      if (!codeFallback && preset.tabCode && code === preset.tabCode) codeFallback = tabs[i];
    }
    return codeFallback;
  }

  function findFilterItems(group) {
    const items = document.querySelectorAll("#searchBox .items[name]");
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].getAttribute("name") === group) return items[i];
    }
    return null;
  }

  function waitForCondition(predicate, timeoutMs) {
    const started = Date.now();
    return new Promise((resolve) => {
      const check = () => {
        let matched = false;
        try {
          matched = Boolean(predicate());
        } catch (_) {
          matched = false;
        }
        if (matched || Date.now() - started >= timeoutMs) {
          resolve(matched);
        } else {
          window.setTimeout(check, 80);
        }
      };
      check();
    });
  }

  async function loadGeneralEducationRecommendations(panel, refreshRequested = false) {
    const status = panel.querySelector(".jcp-recommendation-status");
    const list = panel.querySelector(".jcp-recommendation-list");
    if (!status || !list) return;
    status.textContent = "正在检查修业要求…";
    list.innerHTML = "";
    const refresh = panel.querySelector(".jcp-refresh-recommendations");
    if (refresh) refresh.disabled = true;
    try {
      if (!state.progressCheck || (state.progressCheck.finished && (refreshRequested || Date.now() - state.progressCheck.finished > 300000))) {
        const check = { finished: 0 };
        state.progressCheck = check;
        check.result = fetchGeneralEducationGaps().finally(() => { check.finished = Date.now(); });
      }
      const { gaps, rosterUnavailable } = await state.progressCheck.result;
      const recommendations = [];
      for (const gap of gaps) recommendations.push(buildGeneralEducationRecommendation(gap, recommendations.length));
      panel._jcpRecommendations = recommendations;
      if (!gaps.length) {
        status.textContent = "通识核心类别的最低学分要求均已满足。";
        list.innerHTML = '<div class="jcp-preset-empty">暂无需要补足的通识类别</div>';
      } else {
        status.textContent = rosterUnavailable
          ? "个人课表或选课名单未能完整读取，部分已选课程可能未计入。"
          : "已核对选课目标学期及其前一学期的已选课程。";
        list.innerHTML = recommendationCardsHtml(recommendations);
      }
    } catch (error) {
      panel._jcpRecommendations = [];
      status.textContent = `暂时无法读取修业要求：${friendlyErrorText(error)}`;
      list.innerHTML = '<div class="jcp-preset-empty">你仍可保存和使用手动筛选条件</div>';
      console.warn("[交大选课助手+] 修业要求读取失败", error);
    } finally {
      if (refresh) refresh.disabled = false;
    }
  }

  function progressContext() {
    if (!state.progressRequest) {
      state.progressRequest = fetchProgressContext().finally(() => { state.progressRequest = null; });
    }
    return state.progressRequest;
  }

  async function fetchProgressContext() {
    const signal = AbortSignal.timeout(20000);
    const pageResponse = await fetch(ACADEMIC_PROGRESS_PAGE, { credentials: "same-origin", signal });
    if (!pageResponse.ok) throw new Error(`修业情况页面请求失败 ${pageResponse.status}`);
    const pageText = await pageResponse.text();
    const page = new DOMParser().parseFromString(pageText, "text/html");
    const studentIdNode = page.querySelector("#xh_id");
    const studentId = studentIdNode ? String(studentIdNode.value || "").trim() : "";
    if (!studentId) throw new Error("未获取到当前学生的修业查询上下文");
    const queryBody = new URLSearchParams();
    queryBody.set("queryModel.currentPage", "1");
    queryBody.set("queryModel.showCount", "-1");
    queryBody.set("queryModel.sortName", " ");
    queryBody.set("queryModel.sortOrder", "asc");
    const response = await fetch(`${ACADEMIC_PROGRESS_API}${encodeURIComponent(studentId)}`, {
      method: "POST",
      credentials: "same-origin",
      signal,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: queryBody.toString(),
    });
    if (!response.ok) throw new Error(`修业要求请求失败 ${response.status}`);
    const data = await response.json();
    return { studentId, rows: academicProgressRows(data), queryBody };
  }

  async function fetchProgressDetail({ studentId, queryBody }, nodeId, signal) {
    const params = new URLSearchParams({ doType: "query", xh_id: studentId, xfyqjd_id: nodeId });
    const detail = await fetch("/xjyj/xsxyqk_ckDynamicGridData.html?" + params, {
      method: "POST",
      credentials: "same-origin",
      signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-Requested-With": "XMLHttpRequest" },
      body: queryBody.toString(),
    });
    if (!detail.ok) throw new Error("课程明细暂不可用");
    return academicProgressRows(await detail.json());
  }

  async function fetchGeneralEducationGaps() {
    const signal = AbortSignal.timeout(20000);
    const context = await progressContext();
    const { studentId, rows } = context;
    const gaps = [];
    let activeSection = "";
    let recognizedCategories = 0;
    for (let i = 0; i < rows.length; i += 1) {
      const section = stripHtmlText(rows[i].level3 || "").replace(/\([^)]*\)\s*$/, "");
      if (section) activeSection = section;
      if (activeSection !== GENERAL_EDUCATION_SECTION) continue;
      const category = stripHtmlText(rows[i].level4 || "").replace(/\([^)]*\)\s*$/, "");
      if (!category) continue;
      recognizedCategories += 1;
      const required = Number(rows[i].yqzdxf || 0);
      const earned = Number(rows[i].hdxf || 0);
      const exempt = Number(rows[i].hmxf || 0);
      if (!Number.isFinite(required) || required <= earned + exempt) continue;
      gaps.push({ category, missing: required - earned - exempt, nodeId: rows[i].level4_id, detail: rows[i].level4 });
    }
    if (!recognizedCategories) throw new Error("未识别到通识核心类别数据");
    const term = courseSelectionTerm();
    const knownCourses = new Set();
    const verifiedGaps = [];
    let rosterUnavailable = false;
    for (const gap of gaps) {
      const link = new DOMParser().parseFromString(gap.detail, "text/html").querySelector("a[href^='#']");
      const nodeId = gap.nodeId || link?.getAttribute("href").slice(1);
      if (!term || !nodeId || !/^[a-z0-9_-]+$/i.test(nodeId)) continue;
      try {
        const courses = await fetchProgressDetail(context, nodeId, signal);
        Object.assign(gap, inProgressCredits(courses, term));
        verifiedGaps.push(gap);
        for (const row of courses) {
          if (row.kch && String(row.xdzt) !== "3" && !/未修/.test(stripHtmlText(row.bzxx))) {
            knownCourses.add(normalizeText(row.kch).toUpperCase());
          }
        }
      } catch (_) {
        // Keep the official credit gap available if a detail request fails.
      }
    }
    if (verifiedGaps.length) {
      const [year, semester] = term.split("_");
      const xnm = Number(year.slice(0, 4));
      const candidates = [];
      const checked = new Set(knownCourses);
      try {
        const previous = await previousTimetable(term);
        for (const code of previous.codes) {
          candidates.push({ code, xnm: previous.xnm, xqm: previous.xqm, xh: previous.xh, previous: true });
        }
      } catch (_) {
        rosterUnavailable = true;
      }
      for (const course of collectSelectedCourses()) {
        const code = course.label.match(/^([A-Z0-9._-]+)\s/i)?.[1].toUpperCase();
        if (code && /(?:已选上|已选中|选课成功)/.test(course.text)) {
          candidates.push({ code, xnm, xqm: TERM_CODES[semester], xh: studentId, previous: false });
        }
      }
      const requested = new Set();
      const rosterSignal = AbortSignal.timeout(12000);
      for (const candidate of candidates) {
        const { code, xnm, xqm, xh, previous } = candidate;
        const key = `${xnm}:${xqm}:${code}`;
        if (checked.has(code) || requested.has(key)) continue;
        requested.add(key);
        try {
          const body = new URLSearchParams({
            xnm, xqm, kch: code, xh,
            "queryModel.currentPage": "1", "queryModel.showCount": "5",
          });
          const roster = await fetch(COURSE_ROSTER_API, {
            method: "POST", credentials: "same-origin", signal: rosterSignal,
            headers: { "X-Requested-With": "XMLHttpRequest" },
            body,
          });
          if (!roster.ok) throw new Error("选课名单暂不可用");
          const rows = [];
          for (const row of academicProgressRows(await roster.json())) {
            if (normalizeText(row.kch).toUpperCase() === code && String(row.xh || "") === xh) rows.push(row);
          }
          const assignment = rosterCreditAssignment(rows, verifiedGaps);
          if (assignment) {
            checked.add(code);
            assignment.gap.inProgress += assignment.credits;
            assignment.gap.rosterCredits = (assignment.gap.rosterCredits || 0) + assignment.credits;
            if (previous) assignment.gap.previousCredits = (assignment.gap.previousCredits || 0) + assignment.credits;
          }
        } catch (_) {
          rosterUnavailable = true;
          break;
        }
      }
    }
    return { gaps, rosterUnavailable };
  }

  function rosterCreditAssignment(rows, gaps) {
    if (!rows.length) return null;
    const category = normalizeText(rows[0].kcgsmc);
    const credits = Number(rows[0].xf);
    if (!category || !Number.isFinite(credits) || credits <= 0) return null;
    if (!rows.every((row) => normalizeText(row.kcgsmc) === category && Number(row.xf) === credits)) return null;
    for (const gap of gaps) {
      if (category === gap.category) return { gap, credits };
    }
    if (!/[／/]/.test(category)) {
      const categoryName = category.replace(/\s*[(（].*$/, "").trim();
      for (const gap of gaps) {
        if (categoryName === gap.category) return { gap, credits };
      }
    }
    return null;
  }

  function planGroups(rows) {
    const groups = new Map();
    // Merged cells omit the parent on subsequent rows. Only leaf nodes have course grids.
    const levels = [];
    for (const row of rows) {
      let depth = -1;
      for (let i = 0; i < 3; i += 1) {
        const key = "level" + (i + 3);
        const html = String(row[key] || "");
        const name = stripHtmlText(html).replace(/\s*[（(][\d.\s/]+[）)]\s*$/, "").trim();
        if (!name) continue;
        const id = row[key + "_id"] || html.match(/href\s*=\s*["']#([\w-]+)["']/i)?.[1];
        if (levels[i]?.name !== name || levels[i]?.id !== id) levels.length = i;
        levels[i] = { name, id };
        depth = i;
      }
      if (depth < 0) continue;
      const id = levels[depth].id;
      if (!id || !/^[\w-]+$/.test(id)) continue;
      const path = [];
      for (let i = 0; i <= depth; i += 1) {
        if (levels[i]?.name) path.push(levels[i].name);
        if (i < depth) groups.delete(levels[i]?.id);
      }
      if (/水平考|达标测试|劳动教育实践学分/.test(path[0])) continue;
      const kind = path.join(" ").match(/必修|限选|选修|任选/)?.[0] || "";
      const label = path.join(" · ");
      const required = row.yqzdxf == null || String(row.yqzdxf).trim() === "" ? NaN : Number(row.yqzdxf);
      const earned = Number(row.hdxf || 0);
      const exempt = Number(row.hmxf || 0);
      groups.set(id, { id, label, kind, required, earned, exempt, members: new Map() });
    }
    return [...groups.values()].sort((a, b) => Number(b.label.startsWith("专业")) - Number(a.label.startsWith("专业")));
  }

  function planName(value) {
    return normalizeText(value).normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  }

  function indexPlanRows(plan, group, rows) {
    for (const row of rows) {
      const code = stripHtmlText(row.kch).toUpperCase();
      if (!code) continue;
      const name = planName(stripHtmlText(row.kcmc));
      if (!plan.byCode.has(code)) plan.byCode.set(code, new Map());
      const tags = plan.byCode.get(code);
      const note = stripHtmlText(row.bzxx);
      const status = note.match(/未修|在修|已修|免修/)?.[0] || (String(row.xdzt) === "1" || note === "1" ? "在修" : "");
      const text = group.label + (status ? "（" + status + "）" : "");
      const semester = normalizeText(row.jyxdxqmc).match(/^(?:第)?([123])(?:学期)?$/)?.[1];
      const year = normalizeText(row.jyxdxnmc);
      const term = semester && /^\d{4}-\d{4}$/.test(year) ? year + "_" + semester : "";
      const member = group.members.get(code) || { credits: 0, terms: new Set() };
      if (Number(row.xf) > 0) member.credits = Number(row.xf);
      if (status === "在修" && !term) member.undated = true;
      if (status === "在修" && term) member.terms.add(term);
      if (status === "已修" || status === "免修" || /^(?:成绩)?通过$/.test(note)) member.completed = true;
      group.members.set(code, member);
      tags.set(group.id, { group, kind: group.kind, label: group.label, text });
      if (!name) continue;
      if (!plan.byName.has(name)) plan.byName.set(name, code);
      else if (plan.byName.get(name) !== code) plan.byName.set(name, null);
    }
  }

  function planAbbreviation(label, kind) {
    if (/交叉|跨学科|跨专业/.test(label)) return "交叉";
    if (kind) return kind[0];
    const leaf = label.split(" · ").pop().replace(/(?:课程|模块|类)+$/, "");
    const subject = leaf.match(/^(?:大学|高等|基础)?(英语|数学|物理|化学|生物|语文)(?:学|实验)?$/);
    if (subject) return subject[1];
    for (const keyword of ["创新", "实践", "实验", "实习", "个性化", "通识", "核心", "方向", "基础"]) {
      if (label.includes(keyword)) return keyword === "个性化" ? "个性" : keyword;
    }
    return leaf.slice(0, 2) || "课";
  }

  function previousPlanTerm(term) {
    if (!term) return "";
    const [year, semester] = term.split("_");
    const start = Number(year.slice(0, 4));
    return semester === "1" ? (start - 1) + "-" + start + "_2" : year + "_" + (semester === "2" ? "1" : "2");
  }

  async function previousTimetable(term) {
    const previous = previousPlanTerm(term);
    const [year, semester] = previous.split("_");
    const xnm = year.slice(0, 4);
    const xqm = TERM_CODES[semester];
    const timetable = await fetch(PERSONAL_TIMETABLE_API, {
      method: "POST", credentials: "same-origin", signal: AbortSignal.timeout(6000),
      headers: { "X-Requested-With": "XMLHttpRequest" },
      body: new URLSearchParams({ xnm, xqm, kzlx: "ck" }),
    });
    if (!timetable.ok) throw new Error("个人课表暂不可用");
    const { kbList, xsxx } = await timetable.json();
    if (!Array.isArray(kbList) || String(xsxx?.XNM) !== xnm || String(xsxx?.XQM) !== xqm || !xsxx?.XH) {
      throw new Error("无法确认个人课表学期");
    }
    const codes = new Set();
    for (const row of kbList) {
      const code = normalizeText(row.kch).toUpperCase();
      if (code && String(row.sxbj) === "1") codes.add(code);
    }
    return { codes, xh: String(xsxx.XH), xnm, xqm };
  }

  function selectedPlanCourses() {
    const selected = new Map();
    const groups = new Set(document.querySelectorAll(".outer_xkxx_list"));
    for (const list of document.querySelectorAll("ul[id^='right_ul_']")) {
      if (!list.closest(".outer_xkxx_list")) groups.add(list.closest(".panel") || list.parentElement);
    }
    let count = 0;
    for (const group of groups) {
      const heading = normalizeText(group.querySelector("h1,h2,h3,h4,h5,h6,.panel-title")?.textContent);
      const code = heading.match(/^[（(]([\w.-]+)[）)]/)?.[1].toUpperCase();
      const items = group.querySelectorAll("li.list-group-item, ul[id^='right_ul_'] li");
      count += items.length;
      if (!code || !items.length) continue;
      const credits = Number(heading.match(/([\d.]+)\s*学分/)?.[1]);
      const pending = /待筛选|待审核|预选中/.test(group.textContent);
      selected.set(code, { credits, pending });
    }
    const counter = document.querySelector("#outer_xkxx") || document.querySelector(".right_div");
    const total = counter?.textContent.match(/已选\s*(\d+)(?![.\d])/);
    const complete = selected.size === groups.size && (total ? Number(total[1]) === count : count > 0);
    return { selected, complete };
  }

  function planCredits(group, plan, enrollment) {
    const { required, earned, exempt } = group;
    const gap = Math.max(0, required - earned - exempt);
    if (!Number.isFinite(gap)) return null;
    const official = "要求 " + formatCredits(required) + " · 已获 " + formatCredits(earned) + " · 豁免 " + formatCredits(exempt);
    if (!required) return { label: "无最低要求", detail: official + "\n是否计入其他模块以修业认定为准" };
    if (!gap) return { label: "学分缺口 0", detail: official };
    const previous = previousPlanTerm(plan.term);
    let prior = 0;
    let current = 0;
    let pending = 0;
    let uncertain = !plan.term || !plan.previous || !enrollment.complete || plan.failed;
    for (const [code, member] of group.members) {
      if (member.completed) continue;
      const choice = enrollment.selected.get(code);
      const studying = previous && (member.terms.has(previous) || plan.previous?.has(code));
      const chosen = choice || (!enrollment.complete && plan.term && member.terms.has(plan.term));
      if (!studying && !chosen) {
        if (member.undated) uncertain = true;
        continue;
      }
      const credits = member.credits || choice?.credits;
      if (!credits || plan.byCode.get(code)?.size !== 1) {
        uncertain = true;
        continue;
      }
      if (studying) prior += credits;
      else {
        current += credits;
        if (choice?.pending) pending += credits;
      }
    }
    const left = Math.max(0, gap - prior - current);
    const projected = left ? "预计差 " + formatCredits(left) + " 学分" : "预计缺口 0";
    const label = uncertain || (!prior && !current)
      ? "尚差 " + formatCredits(gap) + " 学分" + (uncertain ? "（教务）" : "")
      : projected + (pending ? "*" : "");
    const detail = [official + " · 教务尚差 " + formatCredits(gap) + " 学分",
      "前一学期在修 " + formatCredits(prior) + " · 目标学期已选 " + formatCredits(current)
        + (pending ? "（含待筛选 " + formatCredits(pending) + "）" : ""),
      uncertain ? "记录不完整或归属不唯一，仅展示教务缺口" : "假设上述课程均选上并通过，" + projected];
    return { label, detail: detail.join("\n") };
  }

  function planMark(plan, code, name) {
    if (!code && (plan.loading || plan.failed)) return null;
    const key = code ? normalizeText(code).toUpperCase() : plan.byName.get(planName(name));
    const entries = plan.byCode.get(key);
    if (!entries) return null;
    const notes = [];
    const kinds = new Set();
    for (const item of entries.values()) {
      notes.push(item.text + (item.group.balance ? "\n" + item.group.balance.detail : ""));
      kinds.add(item.kind);
    }
    const first = entries.values().next().value;
    const kind = kinds.size === 1 ? first.kind : "";
    const label = entries.size > 1 ? "多种属性 · " + entries.size + " 项"
      : first.label.replace(/^.+交叉模块$/, "交叉模块");
    const short = entries.size > 1 ? "多" : planAbbreviation(first.label, kind);
    const balance = entries.size === 1 ? first.group.balance?.label : "";
    return { label, short, kind, balance, title: "培养方案 · " + key + "\n" + notes.join("\n") + "\n" + CREDIT_DISCLAIMER };
  }

  function setPlanMark(target, mark, compact) {
    let tag = target.querySelector(":scope > .jcp-plan-label");
    if (!mark) {
      tag?.remove();
      return;
    }
    if (tag?.title === mark.title) return;
    if (!tag) {
      tag = document.createElement("span");
      tag.className = "jcp-plan-label";
      tag.setAttribute("role", "img");
      if (compact) target.prepend(tag);
      else target.appendChild(tag);
    }
    // Generated text keeps the native link text intact for the school's click handler.
    tag.dataset.label = compact ? mark.short : mark.label;
    tag.dataset.kind = mark.kind;
    tag.dataset.balance = compact ? "" : mark.balance || "";
    tag.title = mark.title;
    tag.setAttribute("aria-label", mark.title);
  }

  function planLabelsEnabled() {
    if (!state.settings.planLabels) return false;
    if (isRecommendedTimetable()) return true;
    const tab = currentCourseTypeTab();
    return courseTypeCode(tab) === "01" || normalizeText(tab?.textContent) === "主修课程";
  }

  function syncPlanLabels(courses) {
    const info = document.querySelector(".jcp-plan-info");
    const links = isRecommendedTimetable() ? document.querySelectorAll("#tjkbtable td a") : [];
    if (!planLabelsEnabled() || (!links.length && !courses.length)) {
      removeNodes(document.querySelectorAll(".jcp-plan-label"));
      for (const link of links) delete link.dataset.jcpChoice;
      if (info?.textContent) info.textContent = "";
      return;
    }
    if (!state.plan) {
      state.plan = { byCode: new Map(), byName: new Map(), term: courseSelectionTerm(), loading: true, failed: false };
      void loadPlanLabels(state.plan);
    }
    const plan = state.plan;
    const enrollment = selectedPlanCourses();
    if (!plan.loading) {
      for (const group of plan.groups || []) group.balance = planCredits(group, plan, enrollment);
    }
    let pending = false;
    for (const choice of enrollment.selected.values()) if (choice.pending) pending = true;
    const legend = links.length ? "绿色 ✓ 已选 · 灰蓝未选" : "";
    const status = plan.loading ? "读取培养方案…" : plan.failed ? "培养方案未完整加载，可重新扫描"
      : (legend ? legend + " · " : "") + (pending ? "* 含待筛选 · " : "") + CREDIT_DISCLAIMER;
    if (info) {
      const message = plan.failed && !plan.loading ? status + " · " + CREDIT_DISCLAIMER : status;
      if (info.textContent !== message) info.textContent = message;
    }
    for (const course of courses) {
      setPlanMark(course.kcmc, planMark(plan, course.code, course.courseName), false);
    }
    for (const link of links) {
      const text = normalizeText(link.textContent).normalize("NFKC");
      const name = text.replace(/\(\s*第?\s*\d[^()]*周.*$/, "").trim();
      const code = link.getAttribute("kch") || link.dataset.kch;
      const key = code ? normalizeText(code).toUpperCase() : !plan.loading && !plan.failed && plan.byName.get(planName(name));
      const choice = key && enrollment.selected.get(key);
      const status = choice ? "已选" : key && enrollment.complete ? "未选" : "";
      if (status) link.dataset.jcpChoice = status;
      else delete link.dataset.jcpChoice;
      const mark = planMark(plan, code, name);
      if (mark && status) mark.title += "\n" + status + (choice?.pending ? "（待筛选）" : "");
      setPlanMark(link, mark, true);
    }
  }

  async function loadPlanLabels(plan) {
    try {
      const context = await progressContext();
      const groups = planGroups(context.rows);
      plan.groups = groups;
      const previous = plan.term && previousTimetable(plan.term).then(result => {
        plan.previous = result.codes;
      }).catch(() => { plan.previous = null; });
      const signal = AbortSignal.timeout(30000);
      let next = 0;
      const worker = async () => {
        while (next < groups.length && state.plan === plan && !signal.aborted) {
          const group = groups[next++];
          try {
            const rows = await fetchProgressDetail(context, group.id, signal);
            indexPlanRows(plan, group, rows);
          } catch (_) {
            plan.failed = true;
          }
        }
      };
      await Promise.all([worker(), worker(), previous]);
      if (next < groups.length || !plan.byCode.size) plan.failed = true;
    } catch (_) {
      plan.failed = true;
    } finally {
      plan.loading = false;
      if (state.plan === plan) scheduleScan();
    }
  }

  function academicProgressRows(data) {
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.items)) return data.items;
    return Array.isArray(data?.rows) ? data.rows : [];
  }

  function inProgressCredits(rows, term) {
    const courses = new Map();
    for (const row of rows) {
      if (!row.kch || (String(row.xdzt) !== "1" && !["1", "在修"].includes(stripHtmlText(row.bzxx)))) continue;
      const semester = normalizeText(row.jyxdxqmc).match(/^(?:第)?([123])(?:学期)?$/)?.[1];
      const year = normalizeText(row.jyxdxnmc);
      const credits = Number(row.xf);
      if (!semester || !/^\d{4}-\d{4}$/.test(year) || !Number.isFinite(credits) || credits <= 0) continue;
      const courseTerm = `${year}_${semester}`;
      const existing = courses.get(row.kch);
      if (!existing || courseTerm < existing.term) courses.set(row.kch, { term: courseTerm, credits });
    }
    let inProgress = 0;
    let later = 0;
    for (const course of courses.values()) {
      if (course.term <= term) inProgress += course.credits;
      else later += course.credits;
    }
    return { inProgress, later };
  }

  function stripHtmlText(value) {
    if (!String(value || "").includes("<")) return normalizeText(value);
    const container = document.createElement("div");
    container.innerHTML = String(value || "");
    return normalizeText(container.textContent || "");
  }

  function buildGeneralEducationRecommendation(gap, index) {
    const filters = [];
    const campus = defaultCampusFilter();
    if (campus) filters.push(campus);
    const nature = findFilterDescriptors("kcxzdm_list", (text) => text === "通识核心课程");
    if (nature.length) filters.push(nature[0]);
    filters.push({ index: `category:${gap.category}`, group: "kcgs_list", value: gap.category, label: gap.category });
    const balance = findFilterDescriptors("yl_list", (text) => text === "有");
    if (balance.length) filters.push(balance[0]);
    const campusName = campus && campus.label.indexOf(":") >= 0 ? campus.label.slice(campus.label.indexOf(":") + 1) : "";
    return {
      id: `recommended-${Date.now()}-${index}`,
      label: compactValues([campusName, "通识", gap.category, "有余量"]).join(" · "),
      tabCode: "10",
      tabLabel: "通识课",
      search: "",
      filters,
      inputs: [],
      gap,
    };
  }

  function generalEducationCategoryFilters(category) {
    const exact = findFilterDescriptors("kcgs_list", (text) => text === category);
    return exact.length ? exact : findFilterDescriptors("kcgs_list", (text) => {
      for (const label of text.split(/[／/]/)) {
        if (label.replace(/\s*[(（].*$/, "").trim() === category) return true;
      }
      return false;
    });
  }

  function defaultCampusFilter() {
    const campusNode = document.querySelector("#xqh_id");
    const campusCode = campusNode ? String(campusNode.value || "").trim() : "";
    if (!campusCode) return null;
    const descriptors = findFilterDescriptors("xq_list", (_, node) => node.getAttribute("index") === `xq_list_${campusCode}`);
    return descriptors.length ? descriptors[0] : null;
  }

  function findFilterDescriptors(group, predicate) {
    const out = [];
    const items = findFilterItems(group);
    if (!items) return out;
    const nodes = items.querySelectorAll("li[index]");
    for (let i = 0; i < nodes.length; i += 1) {
      const link = nodes[i].querySelector("a");
      const text = normalizeText(link ? link.textContent : nodes[i].textContent);
      if (!predicate(text, nodes[i])) continue;
      const descriptor = filterDescriptorFromNode(nodes[i]);
      if (descriptor) out.push(descriptor);
    }
    return out;
  }

  function recommendationCardsHtml(recommendations) {
    const html = [];
    for (let i = 0; i < recommendations.length; i += 1) {
      const gap = recommendations[i].gap;
      const created = hasEquivalentPreset(recommendations[i]);
      const covered = gap.inProgress >= gap.missing;
      const creditText = gap.inProgress === undefined
        ? "在修学分暂未核实"
        : `在修 ${formatCredits(gap.inProgress)} · 预计还差 ${formatCredits(Math.max(0, gap.missing - gap.inProgress))} 学分${gap.rosterCredits ? ` · 名单补计 ${formatCredits(gap.rosterCredits)} 学分` : ""}${gap.previousCredits ? `（前一学期 ${formatCredits(gap.previousCredits)}）` : ""}${gap.later ? ` · 后续学期 ${formatCredits(gap.later)} 学分` : ""}`;
      html.push(`
        <div class="jcp-recommendation-card">
          <div class="jcp-preset-main">
            <strong>${escapeHtml(gap.category)}<span class="jcp-credit-gap">已获学分还差 ${escapeHtml(formatCredits(gap.missing))}</span></strong>
            <div class="jcp-preset-summary">${escapeHtml(creditText)}</div>
            <div class="jcp-preset-summary">${escapeHtml(presetSummaryText(recommendations[i]))}</div>
          </div>
          <div class="jcp-preset-actions">
            <button type="button" class="jcp-primary jcp-create-recommendation" data-recommendation-index="${i}" ${created ? "disabled" : ""}>${created ? "已创建" : covered ? "创建备选条件" : "创建条件"}</button>
          </div>
        </div>`);
    }
    return html.join("");
  }

  function formatCredits(value) {
    const number = Number(value || 0);
    return Number.isInteger(number) ? String(number) : number.toFixed(1);
  }

  function setStatus(text) {
    const node = document.querySelector(".jcp-toolbar .jcp-status");
    if (node && node.textContent !== text) node.textContent = text;
  }

  function reportError(message, detail, options = {}) {
    state.errorCount += 1;
    const detailText = detail ? `：${friendlyErrorText(detail)}` : "";
    console.warn(`[交大选课助手+] ${message}${detailText}`);
    if (options.silent) return;
    showNotice(`${message}${detailText}`, "error");
  }

  function showNotice(message, type) {
    clearTimeout(state.noticeTimer);
    removeNodes(document.querySelectorAll(".jcp-notice"));
    const notice = document.createElement("div");
    notice.className = `jcp-notice${type === "error" ? " jcp-notice-error" : ""}`;
    notice.textContent = message;
    document.body.appendChild(notice);
    state.noticeTimer = window.setTimeout(() => notice.remove(), type === "error" ? 6000 : 2800);
  }

  function friendlyErrorText(detail) {
    const text = normalizeText(detail && detail.message ? detail.message : detail);
    if (detail?.code === "CAMPUS_CHAT") return text;
    if (/401|403|unauthorized|forbidden/i.test(text)) return "认证失败，请检查 API Key";
    if (/429|rate.?limit/i.test(text)) return "请求过于频繁，请稍后再试";
    if (/timeout|超时/i.test(text)) return "请求超时，请稍后重试";
    if (/network|网络/i.test(text)) return "网络连接失败";
    if (/请求失败\s*5\d\d/.test(text)) return "服务暂时不可用";
    return text.replace(/请求失败\s*\d+\s*:\s*[\s\S]*/i, "服务请求失败").slice(0, 140);
  }

  function openSettingsPanel() {
    closeSettingsPanel();
    const mask = document.createElement("div");
    mask.className = "jcp-panel-mask";
    const panel = document.createElement("div");
    panel.className = "jcp-panel";
    panel.innerHTML = `
      <div class="jcp-panel-header">
        <h4>交大选课助手+ 设置</h4>
        <button type="button" class="jcp-icon-close jcp-cancel" title="关闭" aria-label="关闭">×</button>
      </div>
      <div class="jcp-panel-body">
        <section class="jcp-section">
          <div class="jcp-section-title"><h5>课程列表</h5></div>
          <div class="jcp-setting-stack">
            <label class="jcp-setting-option">
              <span class="jcp-setting-copy">
                <strong>隐藏冲突课程</strong>
                <small>隐藏与已选课程时间冲突的教学班；冲突未知的课程仍会保留。</small>
              </span>
              <input type="checkbox" class="jcp-hide-conflicts" ${state.settings.hideConflicts ? "checked" : ""}>
            </label>
            <label class="jcp-setting-option">
              <span class="jcp-setting-copy">
                <strong>自动加载更多课程</strong>
                <small>滚动到列表底部时自动触发学校原生的“点此查看更多”。</small>
              </span>
              <input type="checkbox" class="jcp-auto-load-more" ${state.settings.autoLoadMore ? "checked" : ""}>
            </label>
            <label class="jcp-setting-option">
              <span class="jcp-setting-copy">
                <strong>标注培养方案属性</strong>
                <small>显示模块、预计学分缺口和推荐课表选课状态。自动读取修业情况和前一学期课表，仅在当前页面使用。</small>
              </span>
              <input type="checkbox" class="jcp-plan-enabled" ${state.settings.planLabels ? "checked" : ""}>
            </label>
          </div>
        </section>
        <section class="jcp-section">
          <div class="jcp-section-title"><h5>评价数据</h5></div>
          <div class="jcp-field-grid">
            <label>jCourse API Key（可选）
              <input type="password" class="jcp-key-jcourse" placeholder="用于 Bearer 认证访问 jCourse API" value="${escapeAttr(state.settings.jcourseApiKey)}">
            </label>
            <label>总结使用的评价数
              <input type="number" class="jcp-review-limit" min="3" max="20" step="1" value="${state.settings.summaryReviewLimit}">
            </label>
            <p class="jcp-muted jcp-field-help">找课和查看评分会读取社区数据。只有点击「总结评价」才会调用 AI，最多发送上述条数的评价。</p>
          </div>
        </section>
        <section class="jcp-section">
          <div class="jcp-section-title">
            <h5>LLM 来源</h5>
            <button type="button" class="jcp-add-provider">添加来源</button>
          </div>
          <p class="jcp-muted">可选择内置 DeepSeek、交大对话，或添加兼容 OpenAI Chat Completions API 的来源。</p>
          <div class="jcp-provider-list">${providerCardsHtml(state.settings.providers, state.settings.activeProviderId)}</div>
        </section>
        <section class="jcp-section">
          <div class="jcp-section-title">
            <h5>总结维度</h5>
            <div class="jcp-section-actions">
              <button type="button" class="jcp-reset-dims">恢复默认</button>
              <button type="button" class="jcp-add-dim">添加维度</button>
            </div>
          </div>
          <table class="jcp-dim-table">
            <thead>
              <tr><th class="jcp-dim-type-cell">类型</th><th>维度</th><th>备注</th><th class="jcp-dim-action-cell">操作</th></tr>
            </thead>
            <tbody>${dimensionsToTableRowsHtml(state.settings.dimensions)}</tbody>
          </table>
          <p class="jcp-muted">“是否”输出 是/否/未知；“开放”输出 20 字内短语。备注会作为额外要求发送给 LLM。</p>
        </section>
        <section class="jcp-section">
          <div class="jcp-section-title"><h5>本地数据</h5></div>
          <div class="jcp-cache-row">
            <p class="jcp-muted">清除课程匹配、排课、评分、评价和 AI 总结的缓存。筛选条件和设置会保留。</p>
            <button type="button" class="jcp-clear-cache">清除缓存</button>
          </div>
        </section>
      </div>
      <div class="jcp-panel-footer">
        <button type="button" class="jcp-preview-update" title="调试预览，不改变更新提示记录">预览更新指引</button>
        <div class="jcp-actions">
          <button type="button" class="jcp-cancel">取消</button>
          <button type="button" class="jcp-primary jcp-save">保存</button>
        </div>
      </div>
    `;
    document.body.appendChild(mask);
    document.body.appendChild(panel);
    mask.addEventListener("click", closeSettingsPanel);
    panel.querySelector(".jcp-preview-update").addEventListener("click", () => showUpdateGuide(true));
    const cancelButtons = panel.querySelectorAll(".jcp-cancel");
    for (let i = 0; i < cancelButtons.length; i += 1) cancelButtons[i].addEventListener("click", closeSettingsPanel);
    panel.querySelector(".jcp-add-provider").addEventListener("click", () => addProviderCard(panel));
    panel.querySelector(".jcp-add-dim").addEventListener("click", () => addDimensionRow(panel, { type: "yesno", label: "", note: "" }));
    panel.querySelector(".jcp-reset-dims").addEventListener("click", () => {
      panel.querySelector(".jcp-dim-table tbody").innerHTML = dimensionsToTableRowsHtml(cloneDefaultDimensions());
      showNotice("已恢复默认总结维度，保存后生效");
    });
    panel.addEventListener("click", (event) => {
      const target = event.target;
      if (!target || !target.classList) return;
      if (target.classList.contains("jcp-delete-dim")) {
        const row = target.closest("tr");
        if (row) row.remove();
      } else if (target.classList.contains("jcp-delete-provider")) {
        const card = target.closest(".jcp-provider-card");
        if (card) card.remove();
        ensureActiveProviderCard(panel);
      }
    });
    panel.addEventListener("change", (event) => {
      if (event.target && event.target.classList && event.target.classList.contains("jcp-provider-active")) {
        markActiveProviderCard(panel);
      }
    });
    panel.addEventListener("input", (event) => {
      const target = event.target;
      if (!target || !target.classList) return;
      const card = target.closest(".jcp-provider-card");
      if (!card) return;
      if (target.classList.contains("jcp-provider-label")) {
        const title = card.querySelector(".jcp-provider-title");
        if (title) title.textContent = target.value.trim() || "未命名来源";
      }
    });
    panel.querySelector(".jcp-clear-cache").addEventListener("click", () => {
      state.jcourseCache = {};
      state.llmCache = {};
      state.finderRatings = null;
      flushCommunityCache();
      saveJson(LCACHE_KEY, state.llmCache);
      removeNodes(document.querySelectorAll(".jcp-result, .jcp-heading-summary-line"));
      for (const button of document.querySelectorAll(".jcp-review-actions .jcp-primary")) {
        if (!button.disabled) button.textContent = "总结评价";
      }
      showNotice("缓存已清除");
    });
    panel.querySelector(".jcp-save").addEventListener("click", () => {
      const parsed = parseProviderCards(panel);
      if (parsed.error) {
        showNotice(parsed.error, "error");
        return;
      }
      state.settings.providers = parsed.providers;
      state.settings.activeProviderId = parsed.activeProviderId;
      const jcourseKey = panel.querySelector(".jcp-key-jcourse").value.trim();
      if (state.settings.jcourseApiKey !== jcourseKey) {
        state.finderRatings = null;
        state.communityRetryAt = 0;
      }
      state.settings.jcourseApiKey = jcourseKey;
      state.settings.summaryReviewLimit = normalizeReviewLimit(panel.querySelector(".jcp-review-limit").value);
      state.settings.dimensions = parseDimensionSettingsTable(panel);
      if (!state.settings.dimensions.length) state.settings.dimensions = cloneDefaultDimensions();
      state.settings.hideConflicts = panel.querySelector(".jcp-hide-conflicts").checked;
      state.settings.autoLoadMore = panel.querySelector(".jcp-auto-load-more").checked;
      state.settings.planLabels = panel.querySelector(".jcp-plan-enabled").checked;
      if (!state.settings.planLabels) state.plan = null;
      saveSettings();
      closeSettingsPanel();
      ensureAutoLoadMore();
      scheduleScan();
      showNotice("设置已保存");
    });
    markActiveProviderCard(panel);
  }

  function closeSettingsPanel() {
    removeNodes(document.querySelectorAll(".jcp-panel-mask, .jcp-panel"));
  }

  function providerCardsHtml(providers, activeProviderId) {
    const out = [];
    for (let i = 0; i < providers.length; i += 1) out.push(providerCardHtml(providers[i], providers[i].id === activeProviderId));
    return out.join("");
  }

  function providerCardHtml(provider, active) {
    const campusChat = provider.id === CAMPUS_CHAT_PROVIDER.id;
    return `
      <div class="jcp-provider-card${active ? " jcp-active-provider" : ""}" data-provider-id="${escapeAttr(provider.id)}" data-built-in="${provider.builtIn ? "true" : "false"}">
        <div class="jcp-provider-head">
          <input type="radio" class="jcp-provider-active" name="jcp-active-provider" ${active ? "checked" : ""} title="设为当前来源">
          <strong class="jcp-provider-title">${escapeHtml(provider.label)}</strong>
          ${provider.builtIn ? '<span class="jcp-provider-tag">内置</span>' : '<button type="button" class="jcp-delete-provider">删除</button>'}
        </div>
        <div class="jcp-provider-grid">
          <label>名称<input type="text" class="jcp-provider-label" value="${escapeAttr(provider.label)}" ${provider.builtIn ? "readonly" : ""}></label>
          ${campusChat
            ? `<p class="jcp-muted">使用浏览器登录态。<a href="${CAMPUS_CHAT_ORIGIN}/oauth/jaccount/login" target="_blank" rel="noopener noreferrer">通过 jAccount 登录 ↗</a></p>`
            : `<label>API Key<input type="password" class="jcp-provider-key" value="${escapeAttr(provider.key)}" placeholder="sk-..."></label>`}
          <label class="jcp-provider-endpoint">Chat Completions 地址<input type="text" class="jcp-provider-endpoint-input" value="${escapeAttr(provider.endpoint)}" ${provider.builtIn ? "readonly" : ""} placeholder="https://example.com/v1/chat/completions"></label>
          <label class="jcp-provider-model-field">模型<input type="text" class="jcp-provider-model" value="${escapeAttr(provider.model)}" placeholder="${campusChat ? "自动选择可用模型" : "model-id"}"></label>
        </div>
      </div>`;
  }

  function addProviderCard(panel) {
    const id = `custom-${Date.now()}`;
    const provider = { id, label: "自定义来源", endpoint: "", key: "", model: "", builtIn: false };
    panel.querySelector(".jcp-provider-list").insertAdjacentHTML("beforeend", providerCardHtml(provider, false));
    const cards = panel.querySelectorAll(".jcp-provider-card");
    const card = cards[cards.length - 1];
    if (card) card.querySelector(".jcp-provider-label").focus();
  }

  function ensureActiveProviderCard(panel) {
    if (panel.querySelector(".jcp-provider-active:checked")) return;
    const first = panel.querySelector(".jcp-provider-active");
    if (first) first.checked = true;
    markActiveProviderCard(panel);
  }

  function markActiveProviderCard(panel) {
    const cards = panel.querySelectorAll(".jcp-provider-card");
    for (let i = 0; i < cards.length; i += 1) {
      const radio = cards[i].querySelector(".jcp-provider-active");
      cards[i].classList.toggle("jcp-active-provider", Boolean(radio && radio.checked));
    }
  }

  function parseProviderCards(panel) {
    const cards = toArray(panel.querySelectorAll(".jcp-provider-card"));
    const providers = [];
    let activeProviderId = "";
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      const builtIn = card.dataset.builtIn === "true";
      const campusChat = builtIn && card.dataset.providerId === CAMPUS_CHAT_PROVIDER.id;
      const label = normalizeText(card.querySelector(".jcp-provider-label").value);
      const endpoint = normalizeText(card.querySelector(".jcp-provider-endpoint-input").value);
      const model = normalizeText(card.querySelector(".jcp-provider-model").value);
      if (!label) return { error: "LLM 来源名称不能为空" };
      if (!isAllowedEndpoint(endpoint)) return { error: `${label} 的 Chat Completions 地址无效` };
      if (!model && !campusChat) return { error: `${label} 的模型不能为空` };
      let id = normalizeProviderId(card.dataset.providerId || label);
      if (!id || providerIdExists(providers, id)) id = `custom-${Date.now()}-${i}`;
      const provider = {
        id,
        label,
        endpoint: campusChat ? CAMPUS_CHAT_PROVIDER.endpoint : endpoint,
        key: campusChat ? "" : card.querySelector(".jcp-provider-key").value.trim(),
        model,
        builtIn,
      };
      providers.push(provider);
      if (card.querySelector(".jcp-provider-active").checked) activeProviderId = id;
    }
    if (!providers.length) return { error: "至少需要保留一个 LLM 来源" };
    return { providers, activeProviderId: activeProviderId || providers[0].id };
  }

  function isAllowedEndpoint(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" || (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1"));
    } catch (error) {
      return false;
    }
  }

  function mutationHasRelevantNode(mutation) {
    const scope = "#contentBox, .outer_xkxx_list, #outer_xkxx, #tjkbtable, #courseGrid, .tjxk_list, #searchBox, #more, .right_div, #myCourseTableZzxk";
    const target = mutation.target;
    if (mutation.type === "attributes") return Boolean(target.matches("[id^='tab_kklx_'], #nav_tab li"));
    const owned = ".jcp-plan-label, .jcp-toolbar, .jcp-panel, .jcp-preset-quick, .jcp-heading-right, .jcp-heading-rating, .jcp-badge, .jcp-finder-trigger, .jcp-summary-card, .jcp-row-summary-detail, .jcp-row-summary-wrap";
    if (target.nodeType === Node.ELEMENT_NODE && target.closest(owned)) return false;
    const added = toArray(mutation.addedNodes);
    const removed = toArray(mutation.removedNodes);
    for (const node of added.concat(removed)) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.matches(owned)) continue;
        if (node.matches(scope) || node.querySelector(scope)) return true;
      }
      if (target.closest && target.closest(scope)) return true;
    }
    return false;
  }

  function observeDom() {
    if (state.observer) state.observer.disconnect();
    state.observer = new MutationObserver((mutations) => {
      let relevant = false;
      for (let i = 0; i < mutations.length && !relevant; i += 1) {
        relevant = mutationHasRelevantNode(mutations[i]);
      }
      if (relevant) scheduleScan();
    });
    state.observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
    const tabs = document.querySelector("#nav_tab");
    if (tabs) state.observer.observe(tabs, { childList: true, subtree: true, attributeFilter: ["class", "aria-selected"] });
  }

  function findLoadMoreControl() {
    const containers = toArray(document.querySelectorAll("#more, #contentBox, .tjxk_list"));
    for (let i = 0; i < containers.length; i += 1) {
      const controls = containers[i].querySelectorAll("button, a, [role='button'], input[type='button'], input[type='submit']");
      for (let j = 0; j < controls.length; j += 1) {
        const control = controls[j];
        const label = normalizeText(control.value || control.textContent || "");
        if (/^(?:点击|点此)?(?:加载|查看)更多(?:课程)?$/.test(label)) return control;
      }
    }
    return null;
  }

  function isLoadMoreControlReady(control) {
    if (!control || !document.documentElement.contains(control)) return false;
    if (control.disabled || control.getAttribute("aria-disabled") === "true" || control.classList.contains("disabled")) return false;
    const style = window.getComputedStyle(control);
    return style.display !== "none" && style.visibility !== "hidden" && control.getClientRects().length > 0;
  }

  function isNearViewport(control) {
    if (!isLoadMoreControlReady(control)) return false;
    const rect = control.getBoundingClientRect();
    return rect.top <= window.innerHeight && rect.bottom >= 0;
  }

  function observeLoadMoreControl(control) {
    if (!control || state.loadMorePending || state.loadMoreFailedControl === control) return;
    if (state.loadMoreObserver) {
      state.loadMoreObserver.disconnect();
      state.loadMoreObserver.observe(control);
      return;
    }
    if (!state.loadMoreFallbackBound) {
      state.loadMoreFallbackBound = true;
      window.addEventListener("scroll", () => {
        clearTimeout(state.loadMoreFallbackTimer);
        state.loadMoreFallbackTimer = window.setTimeout(() => {
          if (isNearViewport(state.loadMoreControl)) triggerAutoLoadMore(state.loadMoreControl);
        }, 80);
      }, { passive: true });
    }
    if (isNearViewport(control)) triggerAutoLoadMore(control);
  }

  function ensureAutoLoadMoreObserver() {
    if (state.loadMoreObserver || typeof window.IntersectionObserver !== "function") return;
    state.loadMoreObserver = new IntersectionObserver((entries) => {
      for (let i = 0; i < entries.length; i += 1) {
        if (entries[i].isIntersecting && entries[i].target === state.loadMoreControl) {
          triggerAutoLoadMore(entries[i].target);
          break;
        }
      }
    }, { root: null, threshold: 0 });
  }

  function ensureAutoLoadMore() {
    if (isRecommendedTimetable()) return;
    if (!state.settings.autoLoadMore) {
      if (state.loadMoreObserver) state.loadMoreObserver.disconnect();
      state.loadMoreControl = null;
      return;
    }
    ensureAutoLoadMoreObserver();
    const control = findLoadMoreControl();
    if (control === state.loadMoreControl) return;
    if (state.loadMoreObserver) state.loadMoreObserver.disconnect();
    state.loadMoreControl = control;
    if (state.loadMoreFailedControl !== control) state.loadMoreFailedControl = null;
    observeLoadMoreControl(control);
  }

  async function triggerAutoLoadMore(control) {
    if (!state.settings.autoLoadMore || state.loadMorePending || control !== state.loadMoreControl || !isLoadMoreControlReady(control)) return;
    state.loadMorePending = true;
    if (state.loadMoreObserver) state.loadMoreObserver.unobserve(control);
    const beforeCount = candidatePanelNodes().length;
    control.click();
    const loaded = await waitForCondition(() => {
      return candidatePanelNodes().length > beforeCount || !control.isConnected;
    }, LOAD_MORE_WAIT_TIMEOUT_MS);
    state.loadMorePending = false;
    if (!loaded) {
      state.loadMoreFailedControl = control;
      return;
    }
    state.loadMoreFailedControl = null;
    scheduleScan();
    window.requestAnimationFrame(() => {
      ensureAutoLoadMore();
      observeLoadMoreControl(state.loadMoreControl);
    });
  }

  function scheduleScan() {
    clearTimeout(state.scanTimer);
    state.scanTimer = window.setTimeout(scanNow, SCAN_DEBOUNCE_MS);
  }

  function scanNow() {
    if (!ensureToolbar()) return;
    if (!state.updateChecked && document.querySelector("#searchBox, #contentBox, #courseGrid, #tjkbtable, .tjxk_list") && !document.querySelector(".jcp-panel")) {
      state.updateChecked = true;
      showUpdateGuide();
    }
    const recommended = isRecommendedTimetable();
    if (!recommended) {
      ensureAutoLoadMore();
      ensureTimetableFinder();
      state.selectedCourses = collectSelectedCourses();
      state.selectedSlots = collectSelectedSlotsFromCourses(state.selectedCourses);
    }
    const courses = collectCandidatePanels();
    syncPlanLabels(courses);
    let rowCount = 0;
    let conflictRows = 0;
    let pendingRows = 0;
    let selectedRows = 0;
    for (let i = 0; i < courses.length; i += 1) {
      const course = courses[i];
      rowCount += course.rows.length;
      ensureSummaryButton(course);
      if (recommended) continue;
      const result = applyConflictState(course);
      conflictRows += result.conflicts;
      pendingRows += result.pending;
      selectedRows += result.selected;
    }

    if (!courses.length) {
      if (recommended) setStatus("点击课表中的课程查看教学班");
      else setStatus("等待课程列表");
      if (!state.zeroDomReported) {
        state.zeroDomReported = true;
        console.debug("[交大选课助手+] 暂未找到候选课程列表", location.pathname);
      }
      return;
    }
    state.zeroDomReported = false;
    setStatus(recommended ? `${courses.length} 门课程 · ${rowCount} 个教学班`
      : `已选时间 ${state.selectedSlots.length} 段，候选 ${courses.length} 门/${rowCount} 班，已选 ${selectedRows} 班，冲突 ${conflictRows} 班，待确认 ${pendingRows} 班`);
  }

  function candidatePanelNodes() {
    if (isRecommendedTimetable()) return document.querySelectorAll("#courseGrid .panel.panel-info");
    const scoped = document.querySelectorAll("#contentBox .panel.panel-info, .tjxk_list .panel.panel-info");
    if (scoped.length) return scoped;
    const panels = [];
    for (const panel of document.querySelectorAll(".panel.panel-info")) {
      if (panel.querySelector(".kcmc")) panels.push(panel);
    }
    return panels;
  }

  function collectCandidatePanels() {
    const panels = candidatePanelNodes();
    const courses = [];
    for (let i = 0; i < panels.length; i += 1) {
      const course = parseCoursePanel(panels[i]);
      if (course) courses.push(course);
    }
    return courses;
  }

  function parseCoursePanel(panel) {
    if (!panel || typeof panel.querySelector !== "function") return null;
    const heading = panel.querySelector(".panel-heading.kc_head") || panel.querySelector(".panel-heading");
    const nameNode = panel.querySelector(".kcmc a");
    const kcmc = panel.querySelector(".kcmc") || (isRecommendedTimetable() ? heading?.querySelector(".panel-title") : null);
    const headingText = normalizeText(kcmc ? kcmc.textContent : heading ? heading.textContent : "");
    const codeMatch = headingText.match(/[（(]([A-Za-z0-9._-]+)[）)]/);
    const code = codeMatch ? codeMatch[1] : "";
    const courseName = nameNode ? normalizeText(nameNode.textContent) : headingText.replace(/^\([^)]+\)/, "").replace(/\s+-\s+.*$/, "").trim();
    const recommended = isRecommendedTimetable();
    const rowNodes = toArray(panel.querySelectorAll(recommended ? "tbody tr" : "tr.body_tr"));
    const rows = [];
    for (let j = 0; j < rowNodes.length; j += 1) {
      const row = rowNodes[j];
      const teachingClass = recommended ? row.querySelector(".jxbmc") : null;
      if (recommended && !teachingClass) continue;
      const teacher = normalizeText(textOf(row.querySelector(".jsxm")) || textOf(row.querySelector(".jsxmzc"))
        || textOf(teachingClass?.nextElementSibling?.querySelector("a")));
      const department = normalizeText(textOf(row.querySelector(".kkxymc")));
      const timeText = getMultilineText(row.querySelector(".sksj"));
      let schedule = state.rowSchedules.get(row);
      if (!schedule || schedule.timeText !== timeText) {
        schedule = { timeText, slots: parseScheduleText(timeText) };
        state.rowSchedules.set(row, schedule);
      }
      rows.push({ row, teacher, department, ...schedule });
    }
    const course = { panel, heading, nameNode, kcmc, code, courseName, rows, recommended, department: firstDepartment(rows), multiTeacher: hasMultipleTeachers(rows) };
    return course.panel && course.heading && course.kcmc && course.courseName ? course : null;
  }

  function collectSelectedSlots() {
    return collectSelectedSlotsFromCourses(collectSelectedCourses());
  }

  function collectSelectedSlotsFromCourses(selectedCourses) {
    const slots = [];
    for (let i = 0; i < selectedCourses.length; i += 1) {
      const parsed = selectedCourses[i].slots || [];
      for (let j = 0; j < parsed.length; j += 1) slots.push(parsed[j]);
    }
    return slots;
  }

  function collectSelectedCourses() {
    const selected = [];
    const items = toArray(document.querySelectorAll(".right_div .outer_xkxx_list li.list-group-item, .outer_xkxx_list li.list-group-item"));
    for (let i = 0; i < items.length; i += 1) {
      const text = getMultilineText(items[i]);
      selected.push({
        node: items[i],
        text,
        label: selectedCourseLabel(items[i], text),
        normalizedText: normalizeText(text).toUpperCase(),
        slots: parseScheduleText(getMultilineText(items[i].querySelector("p.time, .time")) || text),
      });
    }
    return selected;
  }

  function courseSelectionTerm() {
    const label = document.querySelector("#sysj")?.parentElement?.textContent || "";
    const pattern = /(\d{4}-\d{4})\s*学年\s*(?:第\s*)?([123])\s*学期/;
    const termText = label.match(pattern) || (isRecommendedTimetable() && document.body.innerText.match(pattern));
    return termText ? termText[1] + "_" + termText[2] : "";
  }

  function ensureTimetableFinder() {
    const cells = document.querySelectorAll("#myCourseTableZzxk #xskbtable td[id^='td_']");
    for (const cell of cells) {
      const match = /^td_([1-7])-(\d{1,2})$/.exec(cell.id);
      if (!match || cell.querySelector(".jcp-finder-trigger")) continue;
      const weekday = Number(match[1]);
      const period = Number(match[2]);
      const title = `星期${"一二三四五六日"[weekday - 1]}第 ${period} 节`;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "jcp-finder-trigger";
      button.title = "找通识/公选课";
      button.setAttribute("aria-label", `${title}，找通识/公选课`);
      button.innerHTML = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="8.5" cy="8.5" r="4.5"/><path d="m12 12 4 4"/></svg>';
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        openTimetableFinder(button, title, weekday, period);
      });
      cell.classList.add("jcp-finder-cell");
      cell.appendChild(button);
    }
  }

  async function openTimetableFinder(trigger, title, weekday, period) {
    closeSettingsPanel();
    const mask = document.createElement("div");
    mask.className = "jcp-panel-mask";
    const panel = document.createElement("section");
    panel.className = "jcp-panel jcp-finder-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-labelledby", "jcp-finder-heading");
    panel.innerHTML = `
      <div class="jcp-panel-header">
        <h4 id="jcp-finder-heading">找通识/公选课 · ${escapeHtml(title)}</h4>
        <button type="button" class="jcp-icon-close" aria-label="关闭">×</button>
      </div>
      <div class="jcp-panel-body">
        <p class="jcp-muted jcp-finder-status" role="status">正在读取排课…</p>
        <div class="jcp-finder-results"></div>
      </div>`;
    const close = () => {
      closeSettingsPanel();
      trigger.focus({ preventScroll: true });
    };
    for (const element of [mask, panel]) {
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "touchstart", "touchend", "click"]) {
        element.addEventListener(type, (event) => event.stopPropagation());
      }
    }
    mask.addEventListener("click", close);
    const closeButton = panel.querySelector(".jcp-icon-close");
    closeButton.addEventListener("click", close);
    panel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
    document.body.append(mask, panel);
    closeButton.focus();
    const status = panel.querySelector(".jcp-finder-status");
    const results = panel.querySelector(".jcp-finder-results");
    const term = courseSelectionTerm();
    if (!term) {
      status.textContent = "无法识别当前选课学期。";
      return;
    }
    let classes;
    try {
      classes = await loadFinderClasses(term);
    } catch (error) {
      status.textContent = `暂时无法读取 ${term.replace("_", " 第")} 学期排课 · ${friendlyErrorText(error)}`;
      return;
    }
    if (!panel.isConnected) return;
    const selectedSlots = collectSelectedSlotsFromCourses(collectSelectedCourses());
    const matches = [];
    for (const course of classes) {
      for (const slot of course.slots) {
        if (slot.weekday !== weekday || slot.start > period || slot.end < period) continue;
        matches.push({ ...course, conflict: hasConflict(course.slots, selectedSlots) });
        break;
      }
    }
    if (!matches.length) {
      status.textContent = `这个时段没有通识或公选排课（${term.replace("_", " 第")} 学期，共 ${classes.length} 个教学班）。`;
      return;
    }
    for (let i = 0; i < matches.length; i += 1) matches[i].rowIndex = i;
    let navigating = false;
    const render = (ratings, message) => {
      const focusedRow = document.activeElement?.closest("[data-finder-row]")?.dataset.finderRow;
      const focusedAction = document.activeElement?.matches(".jcp-community-link") ? "a" : "button";
      const ranked = [];
      for (const course of matches) ranked.push({ ...course, rating: ratings?.[course.code] });
      ranked.sort(compareFinderCourses);
      status.textContent = `${ranked.length} 个教学班 · ${message}`;
      const rows = [];
      for (const course of ranked) {
        const times = [];
        for (const time of course.times) times.push(escapeHtml(time));
        rows.push(`
            <tr data-finder-row="${course.rowIndex}" data-course-code="${escapeHtml(course.code)}">
              <td><strong>${escapeHtml(course.name)}</strong><small>${escapeHtml(course.code)} · ${escapeHtml(course.category)}</small></td>
              <td>${escapeHtml(course.teacher || "—")}<small>${escapeHtml(course.campus)}</small></td>
              <td>${times.join("<br>")}</td>
              <td data-rating-code="${escapeHtml(course.code)}">${ratingHtml(course.rating)}</td>
              <td class="jcp-finder-schedule ${course.conflict ? "jcp-finder-conflict" : ""}">${course.conflict ? "有冲突" : "未发现冲突"}</td>
              <td><span class="jcp-finder-actions">
                <button type="button" class="jcp-summary-btn" data-index="${rows.length}"${navigating ? " disabled" : ""}>去选课</button>
                <a class="jcp-community-link" href="${escapeHtml(communitySearchUrl(course.code, course.name))}" target="_blank" rel="noopener noreferrer">选课社区</a>
              </span></td>
            </tr>`);
      }
      results.innerHTML = `
        <table class="table table-striped jcp-finder-table">
          <thead><tr><th scope="col">课程</th><th scope="col">教师 / 校区</th><th scope="col">上课时间</th><th scope="col">社区均分</th><th scope="col" class="jcp-finder-schedule">课表</th><th scope="col">操作</th></tr></thead>
          <tbody>${rows.join("")}</tbody>
        </table>`;
      if (focusedRow) results.querySelector(`[data-finder-row="${focusedRow}"] ${focusedAction}`)?.focus({ preventScroll: true });
      results.onclick = async (event) => {
        const button = event.target.closest("button[data-index]");
        if (!button) return;
        const course = ranked[Number(button.dataset.index)];
        if (!course || navigating || state.applyingPreset) return;
        navigating = true;
        button.disabled = true;
        try {
          await applyPreset({ label: course.name, tabCode: course.tabCode, search: course.code, filters: [], inputs: [], courseSearch: true });
        } finally {
          navigating = false;
          for (const action of results.querySelectorAll("button[data-index]")) action.disabled = false;
        }
      };
    };
    const cached = state.jcourseCache[FINDER_RATINGS_CACHE_KEY]?.value;
    render(cached?.ratings, cached ? "无冲突优先，组内按缓存均分降序" : "正在读取社区评分…");
    let bulk;
    try {
      bulk = await loadFinderRatings();
    } catch (error) {
      if (!panel.isConnected) return;
      const auth = error.status === 401 || error.status === 403;
      const message = auth
        ? (state.settings.jcourseApiKey ? "社区 API Key 未通过认证，请检查设置" : "社区评分需要认证，可在设置中填写选课社区 API Key")
        : error.code === "REQUEST_TIMEOUT" ? "读取社区评分超时" : "社区评分暂不可用";
      status.textContent = `${matches.length} 个教学班 · ${message}${cached ? " · 使用缓存评分" : ""}`;
      if (auth) return;
    }
    if (!panel.isConnected) return;
    const ratings = Object.assign(Object.create(null), bulk?.ratings || cached?.ratings);
    const coursesByCode = new Map();
    for (const course of matches) if (!coursesByCode.has(course.code)) coursesByCode.set(course.code, course);
    const codes = [...coursesByCode.keys()];
    let next = 0;
    let unavailable = !bulk;
    const trends = [];
    if (bulk && bulk !== cached) render(ratings, "正在补查社区评分…");
    else status.textContent = matches.length + " 个教学班 · 正在补查社区评分…";
    const checkRatings = async () => {
      while (panel.isConnected && next < codes.length) {
        const code = codes[next++];
        try {
          const course = coursesByCode.get(code);
          const { sources, partial } = await searchJCourseSources({ code, courseName: course.name }, "", "");
          if (partial) {
            unavailable = true;
            if (ratings[code]) continue;
          }
          if (!panel.isConnected) return;
          const rating = ratingStats(sources);
          if (!rating.count) continue;
          rating.aliases = aliasCodesText(course, sources);
          ratings[code] = rating;
          updateFinderRating(results, code, rating);
          if (rating.count >= RECENT_RATING_MIN_COUNT * 2) trends.push({ code, sources, rating });
        } catch (error) {
          if (!ratings[code]) unavailable = true;
        }
      }
    };
    await Promise.all([checkRatings(), checkRatings()]);
    if (!panel.isConnected) return;
    render(ratings, unavailable ? "部分社区评分暂不可用 · 无冲突优先" : "无冲突优先，组内按均分降序");
    for (const { code, sources, rating } of trends) {
      if (!panel.isConnected) break;
      const warning = await loadRecentRatingWarning(sources, rating).catch(() => null);
      if (warning) updateFinderRating(results, code, { ...rating, warning });
    }
  }

  function updateFinderRating(results, code, rating) {
    for (const cell of results.querySelectorAll(`td[data-rating-code="${CSS.escape(code)}"]`)) cell.innerHTML = ratingHtml(rating);
  }

  function ratingHtml(rating) {
    if (!rating?.count) return "—";
    const aliases = rating.aliases ? `<small title="${escapeHtml(rating.aliases)}">含同名课号</small>` : "";
    const sample = rating.count < MIN_RATING_SAMPLE ? '<span class="jcp-score-sample" title="评分少于 5 条，均分仅供参考">样本少</span>' : "";
    return `<span class="jcp-score"><strong>${rating.avg.toFixed(1)}</strong><span class="jcp-score-count" aria-label="${rating.count} 条点评" title="${rating.count} 条点评">${REVIEWERS_ICON}${rating.count}</span>${sample}</span>${aliases}${ratingWarningHtml(rating.warning)}`;
  }

  function ratingWarningHtml(warning) {
    if (!warning) return "";
    const direction = warning.avg < warning.overall ? "偏低" : "偏高";
    return `<span class="jcp-score-warning" title="近一年均分 ${warning.avg.toFixed(1)}，整体均分 ${warning.overall.toFixed(1)}，近期 ${warning.count} 条评分">⚠ 近期${direction} ${warning.avg.toFixed(1)} · ${warning.count} 条</span>`;
  }

  function compareFinderCourses(left, right) {
    const leftAverage = left.rating ? Number(left.rating.avg.toFixed(1)) : -1;
    const rightAverage = right.rating ? Number(right.rating.avg.toFixed(1)) : -1;
    return Number(left.conflict) - Number(right.conflict)
      || rightAverage - leftAverage
      || (right.rating?.count ?? 0) - (left.rating?.count ?? 0)
      || left.name.localeCompare(right.name, "zh-CN");
  }

  async function loadFinderClasses(term) {
    const key = `finder-classes-v2:${term}`;
    const entry = state.jcourseCache[key];
    if (entry && Date.now() - entry.time < 86400000) return entry.value;
    try {
      const data = await requestJson(`${COURSE_PLUS_DATA}/lessonData_${term}.json`, { anonymous: true, timeout: 12000 });
      if (!Array.isArray(data)) throw new Error("课表数据格式已变更");
      const classes = normalizeFinderClasses(data);
      setCache(state.jcourseCache, key, classes);
      scheduleCommunityCacheWrite();
      return classes;
    } catch (error) {
      if (entry) return entry.value;
      throw error;
    }
  }

  function normalizeFinderClasses(rows) {
    const classes = new Map();
    for (const row of rows) {
      const category = normalizeText(row.kcxzmc);
      let tabCode;
      if (/(?:公共选修|公选)/.test(category)) tabCode = "11";
      if (/通识/.test(category)) tabCode = "10";
      const classId = row.jxb_id || row.jxbmc;
      if (!tabCode || !row.kch || !row.kcmc || !classId) continue;
      let timeText = normalizeScheduleText(row.sksj);
      const slots = parseScheduleText(timeText);
      const day = Number(row.xqj);
      if (!slots.length && day >= 1 && day <= 7 && (row.cdskjc || row.skjc)) {
        const periods = row.cdskjc || row.skjc;
        timeText = `星期${"一二三四五六日"[day - 1]}${periods}{${row.cdqsjsz || row.qsjsz || "1-16周"}}`;
        slots.push(...parseScheduleText(timeText));
      }
      if (!slots.length) continue;
      const course = classes.get(classId) || {
        tabCode, category, code: row.kch, name: row.kcmc, campus: row.xqmc,
        teacher: row.jsxx || row.zjs, slots: [], times: [],
      };
      for (const slot of slots) {
        if (!slotExists(course.slots, slot)) course.slots.push(slot);
      }
      for (const part of timeText.split(/[;\n]/)) {
        const time = part.trim();
        if (time && !course.times.includes(time)) course.times.push(time);
      }
      classes.set(classId, course);
    }
    return [...classes.values()];
  }

  function loadFinderRatings() {
    const entry = state.jcourseCache[FINDER_RATINGS_CACHE_KEY];
    if (entry && Date.now() - entry.time < (entry.value.complete ? 86400000 : 300000)) return Promise.resolve(entry.value);
    if (!state.finderRatings || (state.finderRatings.finished && Date.now() - state.finderRatings.finished > 60000)) {
      const request = { finished: 0 };
      request.result = fetchFinderRatings().finally(() => { request.finished = Date.now(); });
      state.finderRatings = request;
    }
    return state.finderRatings.result;
  }

  async function fetchFinderRatings() {
    const options = { timeout: COMMUNITY_TIMEOUT_MS };
    const filters = await requestJCourseJson(`${COURSE_API_BASE}/course/filter`, options);
    const query = new URLSearchParams({ order_by: "rating_score", page_size: "100" });
    for (const category of filters.categories || []) {
      const name = typeof category === "string" ? category : category.name;
      if (isFinderRatingCategory(name)) query.append("categories", name);
    }
    if (!query.has("categories")) throw new Error("未找到社区课程类别");
    const ratings = Object.create(null);
    const started = Date.now();
    let seen = 0;
    let complete = false;
    for (let page = 1; page <= 12 && Date.now() - started < COMMUNITY_TIMEOUT_MS; page += 1) {
      query.set("page", String(page));
      let data;
      try {
        data = await requestJCourseJson(`${COURSE_API_BASE}/course/?${query}`, options);
      } catch (error) {
        if (!seen) throw error;
        break;
      }
      if (!Array.isArray(data.items)) throw new Error("社区评分数据格式已变更");
      let hasRatings = false;
      for (const item of data.items) {
        const { avg, count } = item.rating || {};
        if (count > 0) hasRatings = true;
        if (!item.code || !Number.isFinite(avg) || !(count > 0)) continue;
        const rating = ratings[item.code] || { avg: 0, count: 0 };
        const total = rating.count + count;
        rating.avg = (rating.avg * rating.count + avg * count) / total;
        rating.count = total;
        ratings[item.code] = rating;
      }
      seen += data.items.length;
      if (!hasRatings || seen >= data.total) {
        complete = true;
        break;
      }
    }
    const result = { ratings, complete };
    setCache(state.jcourseCache, FINDER_RATINGS_CACHE_KEY, result);
    scheduleCommunityCacheWrite();
    return result;
  }

  function isFinderRatingCategory(name) {
    const category = String(name || "").split(/[（(]/)[0].trim();
    return /^(?:通选|通识.*|公选.*|公共选修.*|人文学科|人文社科|工程科学与技术|社会科学|科学文化|自然科学|艺术修养)$/.test(category);
  }

  function selectedCourseLabel(node, fallback) {
    const group = node && node.closest ? node.closest(".outer_xkxx_list") : null;
    const heading = group ? group.querySelector("h1, h2, h3, h4, h5, h6, .panel-title") : null;
    const source = normalizeText(heading ? heading.textContent : fallback);
    const match = source.match(/\(([A-Za-z0-9._-]+)\)\s*(.*?)(?:\s+-\s+\d+(?:\.\d+)?\s*学分|$)/);
    if (match) return `${match[1]} ${match[2]}`.trim().slice(0, 80);
    return source.split("\n")[0].slice(0, 80) || "未命名课程";
  }

  function hasConflict(slots, selectedSlots) {
    for (let i = 0; i < slots.length; i += 1) {
      for (let j = 0; j < selectedSlots.length; j += 1) {
        if (schedulesConflict(slots[i], selectedSlots[j])) return true;
      }
    }
    return false;
  }

  function findConflictMatches(slots, selectedCourses) {
    const matches = [];
    for (let i = 0; i < selectedCourses.length; i += 1) {
      const selected = selectedCourses[i];
      if (hasConflict(slots, selected.slots || [])) matches.push(selected);
    }
    return matches;
  }

  function mergeConflictMatches(target, matches) {
    for (let i = 0; i < matches.length; i += 1) {
      let exists = false;
      for (let j = 0; j < target.length; j += 1) {
        if (target[j].node === matches[i].node) exists = true;
      }
      if (!exists) target.push(matches[i]);
    }
  }

  function applyConflictState(course) {
    let conflicts = 0;
    let pending = 0;
    let allRowsAreConflict = course.rows.length > 0;
    let anyRowConflict = false;
    let selectedRows = 0;
    const courseConflictMatches = [];

    for (let i = 0; i < course.rows.length; i += 1) {
      const entry = course.rows[i];
      const rowSelected = isSelectedCourseRow(course, entry);
      const rowConflictMatches = !rowSelected && entry.slots.length > 0 ? findConflictMatches(entry.slots, state.selectedCourses) : [];
      const rowConflict = rowConflictMatches.length > 0;
      const rowPending = !entry.timeText || entry.slots.length === 0;
      entry.row.classList.toggle("jcp-row-selected", rowSelected);
      entry.row.classList.toggle("jcp-row-conflict", rowConflict);
      entry.row.classList.toggle("jcp-hidden-conflict", rowConflict && state.settings.hideConflicts);
      const detailRow = entry.row.nextElementSibling;
      if (detailRow && detailRow.classList && detailRow.classList.contains("jcp-row-summary-detail")) {
        detailRow.classList.toggle("jcp-hidden-conflict", rowConflict && state.settings.hideConflicts);
      }
      if (!rowSelected && !rowConflict) removeOwned(entry.row, ".jcp-row-status");
      if (rowSelected) {
        selectedRows += 1;
        addRowStatus(entry.row, "已选", "jcp-selected-tag");
      } else if (rowConflict) {
        conflicts += 1;
        anyRowConflict = true;
        mergeConflictMatches(courseConflictMatches, rowConflictMatches);
        addConflictStatus(entry.row.querySelector(".an") || entry.row.lastElementChild || entry.row, `冲突 ${rowConflictMatches.length} 门`, rowConflictMatches, "jcp-row-status");
      } else if (rowPending) {
        pending += 1;
      }
      if (!rowConflict) allRowsAreConflict = false;
    }

    course.panel.classList.toggle("jcp-course-conflict", anyRowConflict);
    course.panel.classList.toggle("jcp-hidden-conflict", allRowsAreConflict && selectedRows === 0 && state.settings.hideConflicts);
    updateHeadingConflictStatus(course, conflicts, pending, selectedRows, courseConflictMatches);

    return { conflicts, pending, selected: selectedRows };
  }

  function hasDropButton(entry) {
    for (const button of entry.row.querySelectorAll(".an button")) {
      if (normalizeText(button.textContent).replace(/\s/g, "") === "退选") return true;
    }
    return false;
  }

  function isSelectedCourseRow(course, entry) {
    if (!course || !entry) return false;
    if (hasDropButton(entry)) return true;
    const code = normalizeText(course.code).toUpperCase();
    const name = normalizeText(course.courseName);
    for (let i = 0; i < state.selectedCourses.length; i += 1) {
      const selected = state.selectedCourses[i];
      const label = selected.label || "";
      const hasCourseIdentity = (code && (label.split(" ", 1)[0].toUpperCase() === code || selected.normalizedText.includes(code)))
        || (name && (label === name || (!code && label.endsWith(" " + name)) || selected.text.includes(name)));
      if (!hasCourseIdentity) continue;
      const selectedTeacherText = normalizeTeacherName(selected.text);
      const matchesSection = (candidate) => {
        const teacher = normalizeTeacherName(candidate.teacher);
        if (teacher && selectedTeacherText && !selectedTeacherText.includes(teacher) && !teacher.includes(selectedTeacherText)) return false;
        if (!hasMultipleTeachingClasses(course)) {
          return !candidate.slots.length || !selected.slots.length || hasConflict(candidate.slots, selected.slots);
        }
        return candidate.slots.length > 0 && candidate.slots.length === selected.slots.length
          && candidate.slots.every(slot => slotExists(selected.slots, slot));
      };
      if (!matchesSection(entry)) continue;
      if (!hasMultipleTeachingClasses(course)) return true;
      // A sidebar entry must identify one section, and a native drop action takes precedence.
      let ambiguous = false;
      for (const other of course.rows) {
        if (other === entry) continue;
        if (hasDropButton(other) || matchesSection(other)) {
          ambiguous = true;
          break;
        }
      }
      if (!ambiguous) return true;
    }
    return false;
  }

  function updateHeadingConflictStatus(course, conflicts, pending, selectedRows, conflictMatches) {
    const info = ensureHeadingRight(course);
    if (!info) return;
    const total = course.rows.length;
    let text = "不冲突";
    let className = "jcp-ok-tag";
    if (selectedRows > 0) {
      text = selectedRows === total ? "已选" : `已选 ${selectedRows} 班`;
      className = "jcp-selected-tag";
    } else if (conflicts > 0 && total > 0 && conflicts === total) {
      text = "全部冲突";
      className = "jcp-conflict-tag";
    } else if (conflicts > 0) {
      text = "部分冲突";
      className = "jcp-conflict-tag";
    } else if (pending > 0) {
      text = "冲突未知";
      className = "jcp-warning";
    }
    if (conflicts > 0 && conflictMatches && conflictMatches.length) {
      addConflictStatus(info, `${text} · ${conflictMatches.length}门`, conflictMatches, "jcp-heading-status");
    } else {
      setPlainStatus(info, text, className, "jcp-heading-status");
    }
    normalizeHeadingRatingPosition(course);
  }

  function ensureSummaryButton(course) {
    const info = ensureHeadingRight(course);
    if (!info) return;
    if (hasMultipleTeachingClasses(course)) {
      removeOwned(info, ".jcp-review-actions, .jcp-community-link");
      removeOwned(course.heading, ".jcp-heading-summary-line");
      ensureRowSummaryButtons(course);
      return;
    }
    removeOwned(course.panel, ".jcp-row-summary-wrap");
    ensureCommunityLink(course, info);
    ensureReviewActions(course, null, info);
  }

  function ensureReviewActions(course, entry, container) {
    if (container.querySelector(".jcp-review-actions")) return;
    const actions = document.createElement("span");
    actions.className = "jcp-review-actions";
    ensureRatingButton(course, entry, actions);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "jcp-summary-btn jcp-primary";
    button.textContent = "总结评价";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const row = entry || course.rows[0] || null;
      const card = entry
        ? entry.row.nextElementSibling?.querySelector(".jcp-row-summary-card")
        : course.panel.querySelector(".jcp-summary-card");
      if (card?.hidden) {
        card.hidden = false;
        const detail = card.closest(".jcp-row-summary-detail");
        if (detail) detail.hidden = false;
        if (card.querySelector(".jcp-summary-grid")) {
          button.textContent = "重新总结";
          return;
        }
      }
      runCourseSummary(course, row, button);
    });
    actions.appendChild(button);
    container.appendChild(actions);
  }

  function hasMultipleTeachingClasses(course) {
    return Boolean(course && course.rows && course.rows.length > 1);
  }

  function ensureHeadingRight(course) {
    if (!course.heading) return null;
    let info = course.heading.querySelector(".jcp-heading-right");
    if (!info) {
      info = document.createElement("span");
      info.className = "jcp-heading-right";
      course.heading.setAttribute("data-jcp-course-heading", "");
      course.heading.appendChild(info);
    }
    return info;
  }

  function ensureRowSummaryButtons(course) {
    for (let i = 0; i < course.rows.length; i += 1) {
      const entry = course.rows[i];
      const target = entry.row.querySelector(".an") || entry.row.lastElementChild || entry.row;
      target.classList.add("jcp-action-cell");
      const current = target.querySelector(".jcp-row-summary-wrap");
      if (current) {
        ensureCommunityLink(course, current, entry);
        continue;
      }
      const wrap = document.createElement("span");
      wrap.className = "jcp-row-summary-wrap";
      ensureCommunityLink(course, wrap, entry);
      ensureReviewActions(course, entry, wrap);
      target.appendChild(wrap);
    }
  }

  function ensureRatingButton(course, entry, container) {
    if (container.querySelector(".jcp-score-button")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "jcp-summary-btn jcp-score-button";
    button.setAttribute("aria-live", "polite");
    button.textContent = "查看评分";
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      button.disabled = true;
      button.textContent = "读取评分…";
      try {
        const { course: fresh, rowEntry } = await prepareExpandedCourse(course, entry, true);
        if (hasMultipleTeachingClasses(fresh) && !rowEntry) {
          scheduleScan();
          return;
        }
        const teacher = rowEntry?.teacher || firstTeacher(fresh.rows);
        if (!teacher) throw new Error("缺少具体老师信息，请展开教学班后重试");
        const { sources, partial } = await searchJCourseSources(fresh, teacher, rowEntry?.department || fresh.department);
        const rating = ratingStats(sources);
        updateCommunityLink(container.closest(".jcp-heading-right, .jcp-row-summary-wrap"), partial ? null : sources);
        const aliases = aliasCodesText(fresh, sources);
        button.title = partial ? "仅获取到部分社区数据，点击重试" : aliases ? "含同名课号 " + aliases : "";
        button.innerHTML = rating.count ? ratingHtml(rating) : "暂无评分";
        const content = button.innerHTML;
        void loadRecentRatingWarning(sources, rating).then((warning) => {
          if (warning && button.isConnected && button.innerHTML === content) button.innerHTML = ratingHtml({ ...rating, warning });
        }).catch(() => {});
      } catch (error) {
        button.textContent = "重试评分";
        button.title = friendlyErrorText(error);
      } finally {
        button.disabled = false;
      }
    });
    container.appendChild(button);
  }

  function ensureCommunityLink(course, info, entry = course.rows[0]) {
    const searchUrl = communitySearchUrl(course.code, course.courseName, entry?.teacher);
    const existing = info.querySelector(".jcp-community-link");
    if (existing?.dataset.searchUrl === searchUrl) return;
    const link = existing || document.createElement("a");
    link.className = "jcp-community-link";
    link.href = searchUrl;
    link.dataset.searchUrl = link.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "选课社区";
    if (!existing) {
      link.addEventListener("click", (event) => event.stopPropagation());
      info.appendChild(link);
    }
    const teacher = entry?.teacher || firstTeacher(course.rows);
    const department = entry?.department || course.department;
    updateCommunityLink(info, getCache(state.jcourseCache, jcourseSourcesKey(course, teacher, department))?.sources);
  }

  function updateCommunityLink(container, sources) {
    const link = container?.querySelector(".jcp-community-link");
    if (!link) return;
    link.href = sources?.length === 1
      ? `https://course.sjtu.plus/course/${encodeURIComponent(sources[0].course.id)}`
      : link.dataset.searchUrl;
  }

  function communitySearchUrl(code, name, teacher) {
    const normalizedTeacher = normalizeTeacherName(teacher);
    const teacherName = normalizedTeacher && !normalizedTeacher.includes(",") ? normalizedTeacher : "";
    const query = name ? [name, teacherName].join(" ").trim() : code;
    return `https://course.sjtu.plus/course?q=${encodeURIComponent(query)}`;
  }

  async function runCourseSummary(course, rowEntry, button) {
    button.disabled = true;
    button.textContent = "总结中…";
    let result = ensureSummaryResult(course, rowEntry);
    let loadingReviews = false;
    const initialTeacher = rowEntry && rowEntry.teacher ? rowEntry.teacher : firstTeacher(course.rows);
    renderSummaryState(result, { teacher: initialTeacher, status: "正在准备评价…", loading: true });
    try {
      const prepared = await prepareExpandedCourse(course, rowEntry, true);
      course = prepared.course;
      rowEntry = prepared.rowEntry;
      if (hasMultipleTeachingClasses(course) && !rowEntry) {
        renderSummaryState(result, { status: "请选择具体教学班后再总结" });
        scheduleScan();
        return;
      }
      result = ensureSummaryResult(course, rowEntry) || result;
      const teacher = rowEntry && rowEntry.teacher ? rowEntry.teacher : firstTeacher(course.rows);
      const department = rowEntry && rowEntry.department ? rowEntry.department : course.department;
      renderSummaryState(result, { teacher, status: "正在读取选课社区评价…", loading: true });
      if (!teacher) throw new Error("缺少具体老师信息，无法进行评价总结");
      loadingReviews = true;
      const sourceResult = await searchJCourseSources(course, teacher, department);
      if (!sourceResult.sources.length) throw new Error(`未匹配到选课社区评价：${course.code} ${course.courseName}`);
      const sources = sourceResult.sources;
      updateCommunityLink(button.closest(".jcp-heading-right, .jcp-row-summary-wrap"), sourceResult.partial ? null : sources);
      if (!hasMultipleTeachingClasses(course)) updateHeadingRating(course, sources);
      const sourceText = aliasCodesText(course, sources);
      const teacherText = matchedTeacherSourcesText(sources);
      const loadingMeta = summaryMetaHtml(course, sources, sourceText, teacherText, false);
      renderSummaryState(result, { teacher, status: "正在读取选课社区评价…", loading: true, metaHtml: loadingMeta });
      const reviews = await fetchReviewsForSources(sources);
      loadingReviews = false;
      if (!reviews.length) {
        renderSummaryState(result, { teacher, status: "暂无评价可总结", metaHtml: loadingMeta });
        return;
      }
      const stale = isPossiblyStale(reviews);
      const provider = activeProvider();
      if (!provider) throw new Error("未选择 LLM 来源");
      if (!provider.key && provider.id !== CAMPUS_CHAT_PROVIDER.id) throw new Error(`${provider.label} API Key 未配置`);
      renderSummaryState(result, { teacher, status: "正在生成总结…", loading: true, metaHtml: loadingMeta });
      const summarizingSince = Date.now();
      const summary = await summarizeReviews(provider, sources, reviews, (stage) => {
        const status = stage === "reasoning" ? "交大对话正在推理…" : "正在接收总结…";
        renderSummaryState(result, { teacher, status, loading: true, metaHtml: loadingMeta });
      });
      await waitUntilElapsed(summarizingSince, 100);
      renderSummaryState(result, {
        teacher,
        summary,
        metaHtml: summaryMetaHtml(course, sources, sourceText, teacherText, stale),
      });
      void loadRecentRatingWarning(sources, ratingStats(sources)).catch(() => null).then((warning) => {
        if (warning && result?.isConnected && result.querySelector(".jcp-summary-grid")) {
          result.querySelector(".jcp-summary-meta").insertAdjacentHTML("beforeend", ratingWarningHtml(warning));
        }
      });
    } catch (error) {
      const message = loadingReviews && error.code === "REQUEST_TIMEOUT"
        ? "读取选课社区评价超时，请稍后重试"
        : friendlyErrorText(error);
      result = ensureSummaryResult(course, rowEntry) || result;
      renderSummaryState(result, { teacher: rowEntry && rowEntry.teacher ? rowEntry.teacher : initialTeacher, status: message, error: true });
      reportError(`课程总结失败：${course.code} ${course.courseName}`, error);
    } finally {
      button.disabled = false;
      button.textContent = result?.hidden && result.querySelector(".jcp-summary-grid") ? "查看总结" : "重新总结";
    }
  }

  async function prepareExpandedCourse(course, rowEntry, requireTeacher) {
    expandCoursePanel(course);
    let freshCourse = parseCoursePanel(course.panel) || course;
    let freshRow = resolveFreshRow(freshCourse, rowEntry);
    if (courseHasLoadedRows(freshCourse, freshRow, requireTeacher)) {
      return { course: freshCourse, rowEntry: freshRow };
    }
    const start = Date.now();
    while (Date.now() - start < EXPAND_WAIT_TIMEOUT_MS) {
      await delay(EXPAND_WAIT_INTERVAL_MS);
      freshCourse = parseCoursePanel(course.panel) || freshCourse;
      freshRow = resolveFreshRow(freshCourse, rowEntry);
      if (courseHasLoadedRows(freshCourse, freshRow, requireTeacher)) {
        return { course: freshCourse, rowEntry: freshRow };
      }
    }
    return { course: freshCourse, rowEntry: freshRow };
  }

  function courseHasLoadedRows(course, rowEntry, requireTeacher) {
    if (!course || !course.rows || !course.rows.length) return false;
    if (!requireTeacher) return true;
    if (rowEntry && rowEntry.teacher) return true;
    return Boolean(firstTeacher(course.rows));
  }

  function resolveFreshRow(course, rowEntry) {
    if (!course || !course.rows || !course.rows.length) return null;
    if (rowEntry && rowEntry.row) {
      for (let i = 0; i < course.rows.length; i += 1) {
        if (course.rows[i].row === rowEntry.row) return course.rows[i];
      }
      const oldId = rowEntry.row.getAttribute ? rowEntry.row.getAttribute("id") : "";
      if (oldId) {
        for (let i = 0; i < course.rows.length; i += 1) {
          const newId = course.rows[i].row && course.rows[i].row.getAttribute ? course.rows[i].row.getAttribute("id") : "";
          if (newId === oldId) return course.rows[i];
        }
      }
    }
    if (course.rows.length === 1) return course.rows[0];
    return null;
  }

  function delay(ms) {
    return new Promise((resolve) => {
      window.setTimeout(resolve, ms);
    });
  }

  function waitUntilElapsed(startTime, minMs) {
    const remaining = minMs - (Date.now() - startTime);
    return remaining > 0 ? delay(remaining) : Promise.resolve();
  }

  function ensureSummaryResult(course, rowEntry) {
    if (rowEntry && rowEntry.row) {
      if (course && course.heading) removeOwned(course.heading, ".jcp-heading-summary-line");
      let detailRow = rowEntry.row.nextElementSibling;
      if (!detailRow || !detailRow.classList.contains("jcp-row-summary-detail")) {
        detailRow = document.createElement("tr");
        detailRow.className = "jcp-row-summary-detail jcp-result";
        const cell = document.createElement("td");
        cell.colSpan = Math.max(1, rowEntry.row.cells ? rowEntry.row.cells.length : 1);
        detailRow.appendChild(cell);
        rowEntry.row.insertAdjacentElement("afterend", detailRow);
      }
      return ensureSummaryCard(detailRow.querySelector("td"), "jcp-row-summary-card");
    }
    if (!course || !course.heading) return null;
    return ensureSummaryCard(course.heading, "jcp-heading-summary-line");
  }

  function ensureSummaryCard(container, className) {
    if (!container) return null;
    let card = null;
    const children = container.children || [];
    for (let i = 0; i < children.length; i += 1) {
      if (children[i].classList && children[i].classList.contains(className)) {
        card = children[i];
        break;
      }
    }
    if (!card) {
      card = document.createElement("div");
      card.className = `${className} jcp-summary-card`;
      card.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!event.target.closest(".jcp-summary-dismiss")) return;
        const detail = card.closest(".jcp-row-summary-detail");
        const owner = detail?.previousElementSibling || card.closest(".panel");
        const button = owner?.querySelector(".jcp-review-actions .jcp-primary");
        card.hidden = true;
        if (detail) detail.hidden = true;
        if (button && !button.disabled) {
          button.textContent = card.querySelector(".jcp-summary-grid") ? "查看总结" : "重新总结";
          button.focus({ preventScroll: true });
        }
      });
      card.innerHTML = '<div class="jcp-summary-card-head"></div><div class="jcp-summary-card-body"></div><div class="jcp-summary-meta"></div>';
      container.appendChild(card);
    }
    return card;
  }

  function renderSummaryState(card, options) {
    if (!card) return;
    const head = card.querySelector(".jcp-summary-card-head");
    const body = card.querySelector(".jcp-summary-card-body");
    const meta = card.querySelector(".jcp-summary-meta");
    const teacher = options && options.teacher ? `<span class="jcp-summary-context">${escapeHtml(options.teacher)}</span>` : "";
    if (head) head.innerHTML = `<strong>评价总结</strong>${teacher}<button type="button" class="jcp-summary-dismiss" aria-label="收起评价总结" title="收起评价总结">×</button>`;
    if (body) {
      if (options && options.summary) {
        body.innerHTML = summaryGridHtml(options.summary);
      } else {
        const spinner = options && options.loading ? '<span class="jcp-summary-loading-dots" aria-hidden="true"><span></span><span></span><span></span></span>' : "";
        const errorClass = options && options.error ? " jcp-summary-error" : "";
        body.innerHTML = `<div class="jcp-summary-state${errorClass}">${spinner}<span>${escapeHtml(options && options.status ? options.status : "")}</span></div>`;
      }
    }
    if (meta) {
      meta.innerHTML = options && options.metaHtml ? options.metaHtml : "";
    }
  }

  function summaryGridHtml(summary) {
    const items = String(summary || "").split(" | ");
    const html = [];
    for (let i = 0; i < items.length; i += 1) {
      const separator = items[i].indexOf(":");
      if (separator < 0) {
        html.push(`<div class="jcp-summary-item"><span class="jcp-summary-item-value">${escapeHtml(items[i])}</span></div>`);
        continue;
      }
      const label = items[i].slice(0, separator);
      const value = items[i].slice(separator + 1);
      html.push(`<div class="jcp-summary-item"><span class="jcp-summary-item-label">${escapeHtml(label)}</span><span class="jcp-summary-item-value">${escapeHtml(value)}</span></div>`);
    }
    return `<div class="jcp-summary-grid">${html.join("")}</div>`;
  }

  function summaryMetaHtml(course, sources, sourceText, teacherText, stale) {
    const extras = [];
    if (hasMultipleTeachingClasses(course)) extras.push(metaChipHtml("评分", formatSourcesRating(sources), "jcp-rating"));
    const { count } = ratingStats(sources);
    if (count > 0 && count < MIN_RATING_SAMPLE) extras.push(metaChipHtml("", `仅 ${count} 条评分`, "jcp-warning"));
    if (sourceText) extras.push(metaChipHtml("同名课号", sourceText, "jcp-warning"));
    if (teacherText) extras.push(metaChipHtml("教师", teacherText, "jcp-warning"));
    if (stale) extras.push(metaChipHtml("", "评价可能过时", "jcp-warning"));
    return extras.join("");
  }

  function metaChipHtml(label, value, className) {
    const safeValue = escapeHtml(value);
    const labelHtml = label ? `<span class="jcp-chip-label">${escapeHtml(label)}:</span>` : "";
    return `<span class="jcp-badge ${className || ""}">${labelHtml}${safeValue}</span>`;
  }

  function expandCoursePanel(course) {
    if (!course || !course.panel) return;
    if (expandSjtuCoursePanel(course)) return;
    const collapse = findCourseCollapse(course);
    if (!collapse || isCollapseOpen(collapse)) return;
    const toggles = findCourseCollapseToggles(course, collapse);
    if (toggles.length) {
      try {
        clickElement(toggles[0]);
      } catch (error) {
        dispatchMouseClick(toggles[0]);
      }
    }
    window.setTimeout(() => {
      if (!isCollapseOpen(collapse)) forceOpenCollapse(collapse, toggles);
    }, 80);
  }

  function expandSjtuCoursePanel(course) {
    const body = course.panel.querySelector(".panel-body.table-responsive, .panel-body");
    const heading = course.panel.querySelector(".panel-heading.kc_head") || course.heading;
    if (!body || !heading || !isElementHidden(body)) return false;
    clickElement(heading);
    window.setTimeout(() => {
      if (isElementHidden(body)) body.style.display = "";
    }, 120);
    return true;
  }

  function isElementHidden(element) {
    if (!element) return false;
    if (element.style && element.style.display === "none") return true;
    const computed = window.getComputedStyle ? window.getComputedStyle(element) : null;
    return Boolean(computed && computed.display === "none");
  }

  function findCourseCollapse(course) {
    const direct = course.panel.querySelector(".panel-collapse.collapse, .collapse");
    if (direct) return direct;
    const toggles = findCourseCollapseToggles(course, null);
    for (let i = 0; i < toggles.length; i += 1) {
      const target = collapseTargetFromToggle(toggles[i]);
      if (target) return target;
    }
    return null;
  }

  function findCourseCollapseToggles(course, collapse) {
    const nodes = [];
    const roots = [];
    if (course.heading) roots.push(course.heading);
    if (course.panel) roots.push(course.panel);
    for (let r = 0; r < roots.length; r += 1) {
      const found = toArray(roots[r].querySelectorAll("[data-toggle='collapse'], [data-target], a[href^='#']"));
      for (let i = 0; i < found.length; i += 1) {
        const target = collapseTargetFromToggle(found[i]);
        const matchesTarget = !collapse || target === collapse;
        if (matchesTarget && nodes.indexOf(found[i]) === -1) nodes.push(found[i]);
      }
    }
    return nodes;
  }

  function collapseTargetFromToggle(toggle) {
    if (!toggle || !toggle.getAttribute) return null;
    const selector = toggle.getAttribute("data-target") || toggle.getAttribute("href") || "";
    if (!selector || selector.charAt(0) !== "#") return null;
    const id = selector.slice(1);
    if (!id) return null;
    return document.getElementById(id);
  }

  function isCollapseOpen(collapse) {
    if (!collapse || !collapse.classList) return true;
    return collapse.classList.contains("in") || collapse.classList.contains("show") || collapse.getAttribute("aria-expanded") === "true";
  }

  function forceOpenCollapse(collapse, toggles) {
    if (collapse && collapse.classList) {
      collapse.classList.add("in");
      collapse.classList.add("show");
      collapse.style.height = "auto";
      collapse.setAttribute("aria-expanded", "true");
    }
    for (let i = 0; i < toggles.length; i += 1) {
      toggles[i].setAttribute("aria-expanded", "true");
      if (toggles[i].classList) toggles[i].classList.remove("collapsed");
    }
  }

  function dispatchMouseClick(element) {
    if (!element || !element.dispatchEvent) return;
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, view: window });
    element.dispatchEvent(event);
  }

  function clickElement(element) {
    if (!element) return;
    if (typeof element.click === "function") {
      element.click();
    } else {
      dispatchMouseClick(element);
    }
  }

  function updateHeadingRating(course, sources) {
    if (!course || !course.heading) return;
    removeOwned(course.panel || course.heading, ".jcp-heading-rating");
    const target = findRatingAnchor(course);
    if (!target) return;
    const tag = document.createElement("span");
    tag.className = "jcp-heading-rating jcp-title-rating";
    tag.title = formatRatingTooltip(sources);
    tag.textContent = formatHeadingRating(sources);
    insertRatingAfterAnchor(target, tag);
    normalizeHeadingRatingPosition(course);
  }

  function findRatingAnchor(course) {
    return findNativeStatusNode(course) || (course.recommended ? course.kcmc : null);
  }

  function normalizeHeadingRatingPosition(course) {
    if (!course || !course.heading) return;
    const rating = course.heading.querySelector(".jcp-heading-rating");
    const target = findRatingAnchor(course);
    if (!rating || !target) return;
    const next = target.nextSibling;
    if (next === rating) return;
    insertRatingAfterAnchor(target, rating);
  }

  function insertRatingAfterAnchor(target, rating) {
    if (!target || !rating) return;
    if (target.nodeType === 3 && target.parentNode) {
      target.parentNode.insertBefore(rating, target.nextSibling);
    } else if (target.parentNode) {
      target.parentNode.insertBefore(rating, target.nextSibling);
    }
  }

  function findNativeStatusNode(course) {
    if (!course || !course.heading) return null;
    const statusById = course.heading.querySelector("[id^='zt_txt_']");
    if (statusById && !closestPluginNode(statusById)) return statusById;
    const nodes = toArray(course.heading.querySelectorAll("span, b, strong, em, i, small, label, div"));
    let fallback = null;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node || !node.classList) continue;
      if (node.classList.contains("jcp-heading-right") || node.classList.contains("jcp-heading-summary-line")) continue;
      if (closestPluginNode(node)) continue;
      const text = normalizeText(node.textContent);
      if (text.indexOf("状态") < 0) continue;
      if (!fallback || text.length < normalizeText(fallback.textContent).length) fallback = node;
    }
    if (fallback) return fallback;
    const walker = document.createTreeWalker(course.heading, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (!node || !node.parentNode || closestPluginNode(node.parentNode)) return NodeFilter.FILTER_REJECT;
        return normalizeText(node.nodeValue).indexOf("状态") >= 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });
    return walker.nextNode();
  }

  function closestPluginNode(node) {
    let current = node;
    while (current && current !== document.body) {
      if (current.classList) {
        for (let i = 0; i < current.classList.length; i += 1) {
          if (String(current.classList[i]).indexOf("jcp-") === 0) return current;
        }
      }
      current = current.parentNode;
    }
    return null;
  }

  function activeProvider() {
    const providers = state.settings.providers || [];
    for (let i = 0; i < providers.length; i += 1) {
      if (providers[i].id === state.settings.activeProviderId) return providers[i];
    }
    return providers.length ? providers[0] : null;
  }

  function firstTeacher(rows) {
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i].teacher) return rows[i].teacher;
    }
    return "";
  }

  function firstDepartment(rows) {
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i].department) return rows[i].department;
    }
    return "";
  }

  function hasMultipleTeachers(rows) {
    const seen = [];
    for (let i = 0; i < rows.length; i += 1) {
      const teacher = normalizeTeacherName(rows[i].teacher);
      if (!teacher) continue;
      if (seen.indexOf(teacher) === -1) seen.push(teacher);
      if (seen.length > 1) return true;
    }
    return false;
  }

  function normalizeTeacherName(text) {
    return normalizeText(text)
      .replace(/[（(].*?[）)]/g, "")
      .replace(/\s+/g, "")
      .replace(/[、,，;；]+/g, ",")
      .replace(/^,|,$/g, "");
  }

  function isPossiblyStale(reviews) {
    const now = Date.now();
    const twoYearsMs = 1000 * 60 * 60 * 24 * 365 * 2;
    let oldCount = 0;
    const limit = Math.min(5, reviews.length);
    for (let i = 0; i < limit; i += 1) {
      const review = reviews[i].review || reviews[i];
      const rawDate = review.created_at || review.updated_at || "";
      const time = Date.parse(rawDate);
      if (Number.isFinite(time) && now - time > twoYearsMs) oldCount += 1;
    }
    return oldCount >= 2;
  }

  function jcourseSourcesKey(course, teacher, department) {
    const normalizedTeacher = normalizeTeacherName(teacher);
    return stableKey(["sources-v5", course.code, course.courseName, normalizedTeacher, department, state.settings.jcourseApiKey ? "key" : "session"]);
  }

  async function searchJCourseSources(course, teacher, department) {
    const cacheKey = jcourseSourcesKey(course, teacher, department);
    const cached = getCache(state.jcourseCache, cacheKey);
    if (cached !== undefined) return cached;
    const queries = uniqueStrings(compactValues([normalizeText(course.courseName), normalizeText(course.code)]));
    const candidates = [];
    let error;
    const requests = [];
    for (const query of queries) requests.push(fetchJCourseMatches(query));
    const responses = await Promise.allSettled(requests);
    for (const response of responses) {
      if (response.status === "rejected") { error = response.reason; continue; }
      for (const item of response.value) {
        if (!sourceExists(candidates, item.id)) candidates.push({ course: item });
      }
    }
    if (error && !teacher && !department) {
      let exact = false;
      for (const { course: item } of candidates) {
        if (course.code && normalizeText(item.code).toUpperCase() === normalizeText(course.code).toUpperCase()) exact = true;
      }
      if (!exact) throw error;
    }
    const found = pickJCourseMatches(candidates, course, teacher, department);
    if (error && !found.length) throw error;
    const value = { sources: found };
    if (error) return { ...value, partial: true };
    setCache(state.jcourseCache, cacheKey, value);
    scheduleCommunityCacheWrite();
    return value;
  }

  async function fetchJCourseMatches(query) {
    const key = stableKey(["course-query-v2", query, state.settings.jcourseApiKey ? "key" : "session"]);
    const cached = getCache(state.jcourseCache, key);
    if (cached !== undefined) return cached;
    const items = [];
    for (let page = 1; page <= 5; page += 1) {
      const data = await requestJCourseJson(`${COURSE_API_BASE}/course/?q=${encodeURIComponent(query)}&page=${page}&page_size=20`);
      if (!Array.isArray(data.items)) throw new Error("社区评分数据格式已变更");
      for (const { id, code, name, department, main_teacher, rating } of data.items) {
        if (id != null) items.push({ id, code, name, department, main_teacher: { name: main_teacher?.name }, rating });
      }
      if (data.items.length < 20 || page * 20 >= data.total) break;
    }
    setCache(state.jcourseCache, key, items);
    scheduleCommunityCacheWrite();
    return items;
  }

  async function loadRecentRatingWarning(sources, overall) {
    if (overall.count < RECENT_RATING_MIN_COUNT * 2) return null;
    const ids = [];
    for (const { course } of sources) ids.push(course.id);
    const key = stableKey(["recent-rating-v1", ...ids.sort(), overall.avg, overall.count, state.settings.jcourseApiKey ? "key" : "session"]);
    const entry = state.jcourseCache[key];
    if (entry && Date.now() - entry.time < 86400000) return entry.value;
    const cutoff = Date.now() - RECENT_RATING_DAYS * 86400000;
    const scores = [];
    for (const { course } of sources) {
      if (!Number(course.rating?.count)) continue;
      let seen = 0;
      let lastTimestamp = Infinity;
      for (let page = 1; page <= 4; page += 1) {
        const data = await requestJCourseJson(`${COURSE_API_BASE}/course/${encodeURIComponent(course.id)}/review?order_by=created_at&page=${page}&page_size=20`, { timeout: 6000 });
        if (!Array.isArray(data.items)) return null;
        for (const item of data.items) {
          const review = item.review || item;
          const timestamp = Date.parse(review.created_at);
          if (!Number.isFinite(timestamp) || timestamp > lastTimestamp) return null;
          lastTimestamp = timestamp;
          const score = Number(review.rating);
          if (timestamp >= cutoff && score >= 1 && score <= 5) scores.push(score);
        }
        seen += data.items.length;
        if (lastTimestamp < cutoff || seen >= (data.total ?? course.rating.count)) break;
        if (!data.items.length || page === 4) return null;
      }
    }
    const warning = recentRatingDifference(scores, overall);
    setCache(state.jcourseCache, key, warning);
    scheduleCommunityCacheWrite();
    return warning;
  }

  function recentRatingDifference(scores, overall) {
    const count = scores.length;
    if (count < RECENT_RATING_MIN_COUNT || overall.count - count < RECENT_RATING_MIN_COUNT) return null;
    let sum = 0;
    for (const score of scores) sum += score;
    const avg = sum / count;
    let squaredError = 0;
    for (const score of scores) squaredError += (score - avg) ** 2;
    const uncertainty = 2.4 * Math.sqrt(squaredError / (count * (count - 1)));
    const gap = Math.abs(avg - overall.avg);
    if (gap < 1 || gap - uncertainty < 0.5) return null;
    return { avg, overall: overall.avg, count };
  }

  function normalizedCourseTitle(value) {
    return normalizeText(value).normalize("NFKC").toLowerCase().replace(/[\s()【】「」《》“”‘’·:、,。]+/gu, "");
  }

  function pickJCourseMatches(candidates, course, teacher, department) {
    const code = normalizeText(course.code).toUpperCase();
    const title = normalizedCourseTitle(course.courseName);
    const normalized = normalizeTeacherName(teacher);
    if (teacher && !normalized) return [];
    const teachers = normalized ? normalized.split(",") : [];
    const departments = new Set();
    const titleUnits = new Set();
    for (const { course: item } of candidates) {
      const unit = normalizeDepartment(item.department);
      if (!unit) continue;
      if (code && normalizeText(item.code).toUpperCase() === code) departments.add(unit);
      if (title && normalizedCourseTitle(item.name) === title) titleUnits.add(unit);
    }
    if (department) {
      departments.clear();
      departments.add(department);
    }
    const found = [];
    for (const { course: item } of candidates) {
      const exactCode = code && normalizeText(item.code).toUpperCase() === code;
      const sameTitle = title && normalizedCourseTitle(item.name) === title;
      let sameTeacher = false;
      if (teachers.length) {
        for (const name of normalizeTeacherName(item.main_teacher?.name).split(",")) {
          if (teachers.includes(name)) sameTeacher = true;
        }
      }
      if (teachers.length && !sameTeacher) continue;
      if (!exactCode) {
        if (!sameTitle) continue;
        if (!sameTeacher && !departments.size && titleUnits.size > 1) continue;
        if (departments.size && item.department) {
          let matched = false;
          for (const unit of departments) if (departmentMatches(item, unit)) matched = true;
          if (!matched) continue;
        }
      }
      found.push({ course: item, score: (exactCode ? 2 : 0) + (sameTitle ? 1 : 0) });
    }
    return found.sort((a, b) => b.score - a.score || Number(b.course.rating?.count || 0) - Number(a.course.rating?.count || 0));
  }

  function aliasCodesText(localCourse, sources) {
    const code = normalizeText(localCourse.code).toUpperCase();
    if (!code) return "";
    const aliases = new Set();
    for (const { course } of sources) {
      const alias = normalizeText(course.code).toUpperCase();
      if (alias && alias !== code) aliases.add(alias);
    }
    return [...aliases].join(", ");
  }

  function matchedTeacherSourcesText(sources) {
    const teachers = [];
    for (let i = 0; i < sources.length; i += 1) {
      const teacher = normalizeText(sources[i].course && sources[i].course.main_teacher && sources[i].course.main_teacher.name ? sources[i].course.main_teacher.name : "");
      if (teacher && teachers.indexOf(teacher) === -1) teachers.push(teacher);
    }
    return teachers.join(",");
  }

  function formatSourcesRating(sources) {
    if (!sources.length) return "暂无评分";
    if (sources.length === 1) return formatRating(sources[0].course.rating);
    const stats = ratingStats(sources);
    if (!stats.count) return `${sources.length} 个评价来源，暂无评分`;
    return `均分 ${stats.avg.toFixed(1)} (${stats.count}人/${stats.sourceCount}源)`;
  }

  function formatHeadingRating(sources) {
    const stats = ratingStats(sources);
    if (!stats.count) return "暂无评分";
    return `均分 ${stats.avg.toFixed(1)}${stats.count < MIN_RATING_SAMPLE ? " · 样本少" : ""}`;
  }

  function formatRatingTooltip(sources) {
    const stats = ratingStats(sources);
    if (!stats.count) return `评分人数：0；来源数：${stats.sourceCount}`;
    return `评分人数：${stats.count}；来源数：${stats.sourceCount}`;
  }

  function ratingStats(sources) {
    const stats = { count: 0, weightedAvg: 0, avg: 0, sourceCount: sources ? sources.length : 0 };
    if (!sources || !sources.length) return stats;
    let totalCount = 0;
    let weightedAvg = 0;
    for (let i = 0; i < sources.length; i += 1) {
      const rating = sources[i].course.rating || {};
      const count = Number(rating.count || 0);
      const avg = Number(rating.avg || 0);
      if (count > 0 && Number.isFinite(avg)) {
        totalCount += count;
        weightedAvg += avg * count;
      }
    }
    stats.count = totalCount;
    stats.weightedAvg = weightedAvg;
    stats.avg = totalCount ? weightedAvg / totalCount : 0;
    return stats;
  }

  function departmentMatches(item, department) {
    const local = normalizeDepartment(department);
    const remote = normalizeDepartment(item && item.department ? item.department : "");
    if (!local) return true;
    if (!remote) return false;
    return local === remote || local.indexOf(remote) >= 0 || remote.indexOf(local) >= 0;
  }

  function normalizeDepartment(text) {
    return normalizeText(text).replace(/\s+/g, "");
  }

  function sourceExists(sources, id) {
    for (let i = 0; i < sources.length; i += 1) {
      if (sources[i].course && sources[i].course.id === id) return true;
    }
    return false;
  }

  async function fetchReviewsForSources(sources) {
    const all = [];
    for (let i = 0; i < sources.length; i += 1) {
      const reviews = await fetchReviews(sources[i].course.id);
      for (let j = 0; j < reviews.length; j += 1) {
        all.push({ source: sources[i].course, review: reviews[j] });
      }
    }
    all.sort((a, b) => {
      const at = Date.parse((a.review && (a.review.created_at || a.review.updated_at)) || "") || 0;
      const bt = Date.parse((b.review && (b.review.created_at || b.review.updated_at)) || "") || 0;
      return bt - at;
    });
    return all;
  }

  async function fetchReviews(courseId) {
    const pageSize = normalizeReviewLimit(state.settings.summaryReviewLimit);
    const cacheKey = stableKey(["topReviews-v3", courseId, pageSize, state.settings.jcourseApiKey ? "key" : "session"]);
    const cached = getCache(state.jcourseCache, cacheKey);
    if (cached !== undefined) return cached;
    const data = await requestJCourseJson(`${COURSE_API_BASE}/course/${encodeURIComponent(courseId)}/review?order_by=like_count&page=1&page_size=${pageSize}`);
    const reviews = Array.isArray(data.items) ? data.items : [];
    setCache(state.jcourseCache, cacheKey, reviews);
    scheduleCommunityCacheWrite();
    return reviews;
  }

  async function summarizeReviews(provider, sources, reviews, onProgress) {
    const dimensions = state.settings.dimensions;
    const campusChat = provider.id === CAMPUS_CHAT_PROVIDER.id;
    let model = provider.model || (campusChat ? state.campusChatModel : "");
    if (campusChat && !model) {
      const config = await requestCampusChat(`${CAMPUS_CHAT_ORIGIN}/api/config`);
      if (!Object.hasOwn(config, "default_models")) throw campusChatError("请先在同一浏览器打开交大对话并完成 jAccount 登录");
      const models = await requestCampusChat(`${CAMPUS_CHAT_ORIGIN}/api/models`);
      const available = new Set();
      for (const entry of Array.isArray(models.data) ? models.data : []) {
        if (entry.id && entry.owned_by !== "arena") available.add(entry.id);
      }
      if (available.has("auto")) model = "auto";
      else {
        for (const id of String(config.default_models || "").split(",")) {
          if (!available.has(id.trim())) continue;
          model = id.trim();
          break;
        }
        if (!model) model = available.values().next().value;
      }
      if (!model) throw campusChatError("交大对话没有可用模型，可在设置中填写模型 ID");
      state.campusChatModel = model;
    }
    const reviewLimit = normalizeReviewLimit(state.settings.summaryReviewLimit);
    const cacheKey = stableKey(["summary", provider.id, provider.endpoint, sourcesFingerprint(sources), latestReviewFingerprint(reviews), dimensionsKey(dimensions), model, reviewLimit]);
    const cached = getCache(state.llmCache, cacheKey);
    if (cached !== undefined) return cached;

    const reviewLines = [];
    const usedReviewCount = Math.min(reviewLimit, reviews.length);
    for (let index = 0; index < usedReviewCount; index += 1) {
      const review = reviews[index];
      const wrapped = review.review || review;
      const source = review.source || {};
      const likes = wrapped.vote && typeof wrapped.vote.like_count === "number" ? `赞同:${wrapped.vote.like_count}` : "";
      reviewLines.push(`${index + 1}. 来源:${source.code || ""} ${source.name || ""} 教师:${source.main_teacher && source.main_teacher.name ? source.main_teacher.name : "未知"} 评分:${wrapped.rating || "未知"} 学期:${wrapped.semester || "未知"} 时间:${wrapped.created_at || wrapped.updated_at || "未知"} ${likes}\n${String(wrapped.content || "").slice(0, 900)}`);
    }
    const reviewText = reviewLines.join("\n\n");

    const prompt = [
      `评价来源数：${sources.length}`,
      "仅依据给出的评价，直接输出简短 JSON。证据不足就写未知。",
      `维度要求：${dimensionPromptText(dimensions)}`,
      "返回严格 JSON，key 使用维度名。",
      "“是否”维度的值必须以“是”、“否”或“未知”开头，可以追加一组中文括号作简短解释，例如“是（线下签到）”。",
      "各维度备注中的解释或判断依据如果需要体现在答案中，必须写入该维度值的中文括号内，不要另起字段。",
      "“开放”维度的值必须是中文短语，不得超过 20 个字；证据不足时写“未知”。",
      "",
      reviewText,
    ].join("\n");

    const headers = { "Content-Type": "application/json" };
    if (!campusChat) headers.Authorization = `Bearer ${provider.key}`;
    const request = campusChat ? requestCampusChat : requestJson;
    const response = await request(provider.endpoint, {
      method: "POST",
      headers,
      onProgress,
      data: {
        model,
        stream: campusChat,
        temperature: 0.2,
        messages: [
          { role: "system", content: "你是交大选课助手+。只输出符合要求的 JSON，不要输出 Markdown。" },
          { role: "user", content: prompt },
        ],
      },
    });
    const content = response && response.choices && response.choices[0] && response.choices[0].message ? response.choices[0].message.content : "";
    if (typeof content !== "string" || !content.trim()) throw new Error("模型未返回总结，请稍后重试或切换模型");
    const summary = formatSummary(content, dimensions);
    setCache(state.llmCache, cacheKey, summary);
    saveJson(LCACHE_KEY, state.llmCache);
    return summary;
  }

  async function requestCampusChat(url, options = {}) {
    if (new URL(url).origin !== CAMPUS_CHAT_ORIGIN) throw new Error("交大对话地址无效");
    const generating = options.method === "POST";
    let receivedHeaders = false;
    let stage = "";
    let idleTimer;
    let timedOut = "";
    const controller = new AbortController();
    const abort = (reason) => {
      if (controller.signal.aborted) return;
      timedOut = reason;
      controller.abort();
    };
    const totalTimer = setTimeout(() => abort("total"), generating ? CAMPUS_CHAT_MAX_GENERATION_MS : 15000);
    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => abort("idle"), CAMPUS_CHAT_STREAM_IDLE_MS);
    };
    if (generating) resetIdle();
    try {
      const response = await fetch(url, {
        method: options.method || "GET",
        headers: options.headers,
        body: options.data ? JSON.stringify(options.data) : undefined,
        credentials: "include",
        redirect: "error",
        signal: controller.signal,
      });
      receivedHeaders = true;
      if (!response.ok) throw Object.assign(new Error("交大对话请求失败"), { status: response.status });
      if (generating) resetIdle();
      const body = generating && response.headers.get("content-type")?.includes("text/event-stream")
        ? await readCompletionResponse(response.body, (nextStage) => {
          resetIdle();
          if (!nextStage || nextStage === stage || stage === "answer") return;
          stage = nextStage;
          options.onProgress?.(stage);
        })
        : await response.json();
      if (body.error) throw new Error("交大对话返回生成错误");
      return body;
    } catch (error) {
      if (error.status === 401 || (!generating && error.name === "SyntaxError")) {
        state.campusChatModel = "";
        throw campusChatError("请先在同一浏览器打开交大对话并完成 jAccount 登录");
      }
      if (error.status === 403) throw campusChatError("交大对话拒绝访问，请检查网页登录状态和模型权限");
      if (error.status === 429) throw campusChatError("交大对话请求过于频繁，请稍后重试");
      if (error.status === 408 || error.status === 504) throw campusChatError(`交大对话服务返回超时（HTTP ${error.status}）`);
      if (error.name === "TimeoutError" || error.name === "AbortError") {
        if (!generating) throw campusChatError("读取交大对话登录状态或模型超时，请稍后重试");
        if (!receivedHeaders) throw campusChatError("交大对话接口 45 秒内未响应");
        if (timedOut === "total") throw campusChatError(stage === "answer" ? "交大对话的总结输出超过 4 分钟" : "交大对话在 4 分钟内未给出总结正文");
        throw campusChatError(stage === "reasoning" ? "交大对话推理过程中 45 秒无输出" : "交大对话连接后 45 秒无新数据");
      }
      if (generating && (error.status === 400 || error.status === 404)) {
        state.campusChatModel = "";
        throw campusChatError("交大对话无法使用当前模型，请在设置中检查模型 ID");
      }
      throw campusChatError(generating ? "交大对话暂时无法生成总结，请检查网页端是否可用" : "无法连接交大对话，请检查网页端是否可用");
    } finally {
      clearTimeout(totalTimer);
      clearTimeout(idleTimer);
    }
  }

  function campusChatError(message) {
    return Object.assign(new Error(message), { code: "CAMPUS_CHAT" });
  }

  function latestReviewFingerprint(reviews) {
    const parts = [];
    const limit = Math.min(5, reviews.length);
    for (let i = 0; i < limit; i += 1) {
      const review = reviews[i].review || reviews[i];
      const source = reviews[i].source || {};
      parts.push(`${source.id || ""}:${review.id || ""}:${review.updated_at || review.created_at || ""}`);
    }
    return parts.join(",");
  }

  function sourcesFingerprint(sources) {
    const parts = [];
    for (let i = 0; i < sources.length; i += 1) {
      parts.push(`${sources[i].course.id || ""}:${sources[i].course.code || ""}`);
    }
    return parts.join(",");
  }

  function dimensionsKey(dimensions) {
    const parts = [];
    for (let i = 0; i < dimensions.length; i += 1) {
      parts.push(`${dimensions[i].type}|${dimensions[i].label}|${dimensions[i].note || ""}`);
    }
    return parts.join(";");
  }

  function dimensionPromptText(dimensions) {
    const parts = [];
    for (let i = 0; i < dimensions.length; i += 1) {
      const typeText = dimensions[i].type === "open" ? "开放" : "是否";
      const note = dimensions[i].note ? `|备注：${dimensions[i].note}；备注相关解释必须放在该维度值的括号中` : "";
      parts.push(`${typeText}|${dimensions[i].label}${note}`);
    }
    return parts.join("；");
  }

  function requestJson(url, options = {}) {
    const method = options.method || "GET";
    const requestKey = `${method} ${url} ${options.anonymous ? "anonymous" : "session"}`;
    if (method === "GET" && state.activeRequests.has(requestKey)) return state.activeRequests.get(requestKey);
    const promise = new Promise((resolve, reject) => {
      const timeout = options.timeout || 30000;
      let request;
      const finish = (body) => {
        clearTimeout(timer);
        resolve(body);
      };
      const fail = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      const timeoutError = () => Object.assign(new Error("网络请求超时"), { code: "REQUEST_TIMEOUT" });
      // Fetch-backed Tampermonkey requests do not honor the native timeout on Chrome.
      const timer = setTimeout(() => {
        fail(timeoutError());
        request?.abort?.();
      }, timeout);
      request = GM_xmlhttpRequest({
        method,
        url,
        headers: options.headers || { "Content-Type": "application/json" },
        data: options.data ? JSON.stringify(options.data) : undefined,
        timeout,
        anonymous: options.anonymous === true,
        redirect: options.redirect,
        onload: (response) => {
          if (response.status < 200 || response.status >= 300) {
            const error = new Error(`请求失败 ${response.status}`);
            error.status = response.status;
            fail(error);
            return;
          }
          try {
            finish(JSON.parse(response.responseText || "{}"));
          } catch (error) {
            fail(Object.assign(new Error("响应不是 JSON"), { code: "INVALID_JSON" }));
          }
        },
        onerror: () => fail(new Error("网络请求失败")),
        ontimeout: () => fail(timeoutError()),
        onabort: () => fail(new Error("网络请求已取消")),
      });
    }).finally(() => state.activeRequests.delete(requestKey));
    if (method === "GET") state.activeRequests.set(requestKey, promise);
    return promise;
  }

  async function readCompletionResponse(stream, onActivity) {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (value?.length) onActivity?.();
        buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
        for (;;) {
          const eventStart = /^\s*(?:(?:event:|id:|retry:|:)[^\n]*\n\s*)*data:\s*/.exec(buffer);
          if (!eventStart) break;
          const payload = buffer.slice(eventStart[0].length);
          if (payload.startsWith("[DONE]")) {
            void reader.cancel().catch(() => {});
            return { choices: [{ message: { content } }] };
          }
          // SJTU Chat can concatenate JSON events without the usual SSE line breaks.
          const length = completionEventLength(payload);
          if (!length) break;
          const event = JSON.parse(payload.slice(0, length));
          if (event.error) {
            void reader.cancel().catch(() => {});
            return event;
          }
          buffer = payload.slice(length);
          const choice = event.choices?.[0];
          if (typeof choice?.message?.content === "string") content = choice.message.content;
          else if (typeof choice?.delta?.content === "string") content += choice.delta.content;
          if (content.trim()) onActivity?.("answer");
          else if (choice?.delta?.reasoning_content || choice?.message?.reasoning_content) onActivity?.("reasoning");
          if (content.trim() && choice?.finish_reason === "stop") {
            void reader.cancel().catch(() => {});
            return { choices: [{ message: { content } }] };
          }
        }
        if (done) return { choices: [{ message: { content } }] };
      }
    } finally {
      reader.releaseLock();
    }
  }

  function completionEventLength(payload) {
    if (!payload.startsWith("{")) return 0;
    let depth = 0;
    let inString = false;
    for (let i = 0; i < payload.length; i += 1) {
      const char = payload[i];
      if (inString && char === "\\") i += 1;
      else if (char === '"') inString = !inString;
      else if (!inString && char === "{") depth += 1;
      else if (!inString && char === "}" && --depth === 0) return i + 1;
    }
    return 0;
  }

  async function requestJCourseJson(url, options = {}) {
    if (Date.now() < state.communityRetryAt) throw Object.assign(new Error("选课社区暂时繁忙，请稍后重试"), { code: "JCOURSE_BUSY" });
    const headers = {};
    if (options.headers) {
      const keys = Object.keys(options.headers);
      for (let i = 0; i < keys.length; i += 1) headers[keys[i]] = options.headers[keys[i]];
    }
    headers["Content-Type"] = headers["Content-Type"] || "application/json";
    if (state.settings.jcourseApiKey) headers.Authorization = `Bearer ${state.settings.jcourseApiKey}`;
    const nextOptions = {};
    const optionKeys = Object.keys(options);
    for (let i = 0; i < optionKeys.length; i += 1) nextOptions[optionKeys[i]] = options[optionKeys[i]];
    nextOptions.headers = headers;
    nextOptions.timeout = Math.min(options.timeout || COMMUNITY_TIMEOUT_MS, COMMUNITY_TIMEOUT_MS);
    try {
      return await requestJson(url, nextOptions);
    } catch (error) {
      if (error.code === "REQUEST_TIMEOUT" || error.status === 429 || error.status >= 500) {
        state.communityRetryAt = Date.now() + COMMUNITY_RETRY_DELAY_MS;
      }
      throw error;
    }
  }

  function formatRating(rating) {
    if (!rating || !Number(rating.count)) return "暂无评分";
    const avg = Number(rating.avg);
    const avgText = Number.isFinite(avg) && avg > 0 ? avg.toFixed(1) : "无";
    return `均分 ${avgText} (${rating.count}人)`;
  }

  function formatSummary(content, dimensions) {
    const parsed = parseJsonLoose(content);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const parts = [];
      for (let i = 0; i < dimensions.length; i += 1) {
        const dim = dimensions[i];
        const shortName = dim.label.replace(/^是否/, "");
        const rawValue = parsed[dim.label] || parsed[shortName] || "未知";
        const value = sanitizeDimensionValue(rawValue, dim.type);
        parts.push(`${shortName}:${value}`);
      }
      return parts.join(" | ");
    }
    return normalizeText(content).slice(0, 100) || "总结为空";
  }

  function sanitizeDimensionValue(value, type) {
    const text = normalizeText(value);
    if (type === "yesno") {
      if (/^未知/.test(text)) return text.slice(0, 24);
      if (/^是/.test(text)) return text.slice(0, 24);
      if (/^否/.test(text)) return text.slice(0, 24);
      if (/有|会|需要|存在|较多|明显/.test(text)) return "是";
      if (/无|不会|不需要|没有|很少|不明显/.test(text)) return "否";
      return "未知";
    }
    return (text || "未知").slice(0, 20);
  }

  function parseJsonLoose(text) {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (error) {
      const match = String(text).match(/\{[\s\S]*\}/);
      if (!match) return null;
      try {
        return JSON.parse(match[0]);
      } catch (_) {
        return null;
      }
    }
  }

  function parseScheduleText(text) {
    const normalized = normalizeScheduleText(text);
    if (!normalized) return [];
    const pattern = /(?:\{([^}]+)\}[ \t]*)?星期([一二三四五六日天])[ \t]*[（(]?[ \t]*第?[ \t]*(\d{1,2}(?:[ \t]*[-~－—至][ \t]*\d{1,2})?(?:[ \t]*节?[ \t]*[,、][ \t]*第?[ \t]*\d{1,2}(?:[ \t]*[-~－—至][ \t]*\d{1,2})?)*)[ \t]*节?[）)]?(?:[（(]([单双])周?[）)])?(?:[ \t]*\{([^}]+)\})?/g;
    const slots = [];
    for (const [, before, day, periods, parity, after] of normalized.matchAll(pattern)) {
      const weekday = weekdayToNumber(day);
      const weeks = parseWeeks(after || before || "1-16周");
      if (!weekday || !weeks.size) continue;
      const meetingWeeks = [];
      for (const week of sortedSetValues(weeks)) {
        if (!parity || week % 2 === Number(parity === "单")) meetingWeeks.push(week);
      }
      if (!meetingWeeks.length) continue;
      for (const range of periods.split(/[,、]/)) {
        const [startText, endText] = range.replace(/第|节/g, "").split(/[-~－—至]/);
        const start = Number(startText);
        const end = Number(endText || startText);
        if (!start || !end) continue;
        const slot = { weekday, start: Math.min(start, end), end: Math.max(start, end), weeks: meetingWeeks };
        if (!slotExists(slots, slot)) slots.push(slot);
      }
    }
    return slots;
  }

  function normalizeScheduleText(text) {
    return normalizeText(text)
      .replace(/；/g, ";")
      .replace(/，/g, ",")
      .replace(/周一/g, "星期一")
      .replace(/周二/g, "星期二")
      .replace(/周三/g, "星期三")
      .replace(/周四/g, "星期四")
      .replace(/周五/g, "星期五")
      .replace(/周六/g, "星期六")
      .replace(/周日/g, "星期日")
      .replace(/周天/g, "星期日")
      .replace(/礼拜一/g, "星期一")
      .replace(/礼拜二/g, "星期二")
      .replace(/礼拜三/g, "星期三")
      .replace(/礼拜四/g, "星期四")
      .replace(/礼拜五/g, "星期五")
      .replace(/礼拜六/g, "星期六")
      .replace(/礼拜日/g, "星期日")
      .replace(/礼拜天/g, "星期日");
  }

  function slotExists(slots, slot) {
    for (let i = 0; i < slots.length; i += 1) {
      const existing = slots[i];
      if (existing.weekday === slot.weekday && existing.start === slot.start && existing.end === slot.end && sameNumberArray(existing.weeks, slot.weeks)) {
        return true;
      }
    }
    return false;
  }

  function sameNumberArray(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function parseWeeks(text) {
    const weeks = new Set();
    const normalized = normalizeText(text)
      .replace(/周/g, "")
      .replace(/第/g, "")
      .replace(/，/g, ",")
      .replace(/、/g, ",")
      .replace(/；/g, ",")
      .replace(/;/g, ",");
    const odd = /单/.test(normalized);
    const even = /双/.test(normalized);
    const parts = splitNonEmptyCsv(normalized);
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      const range = part.match(/(\d{1,2})\s*[-~－—至]\s*(\d{1,2})/);
      if (range) {
        addWeekRange(weeks, Number(range[1]), Number(range[2]), odd, even);
        continue;
      }
      const single = part.match(/(\d{1,2})/);
      if (single) weeks.add(Number(single[1]));
    }
    if (!weeks.size && (odd || even)) addWeekRange(weeks, 1, 16, odd, even);
    return weeks;
  }

  function addWeekRange(weeks, start, end, odd, even) {
    const lo = Math.min(start, end);
    const hi = Math.max(start, end);
    for (let week = lo; week <= hi; week += 1) {
      if (odd && week % 2 === 0) continue;
      if (even && week % 2 !== 0) continue;
      weeks.add(week);
    }
  }

  function sortedSetValues(set) {
    const out = [];
    for (const value of set) out.push(value);
    out.sort((a, b) => a - b);
    return out;
  }

  function weekdayToNumber(text) {
    return { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 }[text] || 0;
  }

  function schedulesConflict(a, b) {
    if (!a || !b || a.weekday !== b.weekday) return false;
    if (a.end < b.start || b.end < a.start) return false;
    const bWeeks = new Set(b.weeks);
    for (let i = 0; i < a.weeks.length; i += 1) {
      if (bWeeks.has(a.weeks[i])) return true;
    }
    return false;
  }

  function addRowStatus(row, text, className) {
    const target = row.querySelector(".an") || row.lastElementChild || row;
    setPlainStatus(target, text, className, "jcp-row-status");
  }

  function setPlainStatus(target, text, className, ownedClass) {
    const previous = target.querySelector("." + ownedClass);
    if (previous?.classList.contains(className) && previous.textContent === text) return;
    previous?.remove();
    const tag = document.createElement("span");
    tag.className = ["jcp-badge", ownedClass, className].join(" ");
    tag.textContent = text;
    target.appendChild(tag);
  }

  function addConflictStatus(target, text, matches, ownedClass) {
    const labels = [text];
    for (const match of matches) labels.push(match.label);
    const signature = JSON.stringify(labels);
    const previous = target.querySelector("." + ownedClass);
    if (previous?.dataset.conflicts === signature) return;
    previous?.remove();
    const tag = document.createElement("button");
    tag.type = "button";
    tag.dataset.conflicts = signature;
    tag.className = `jcp-badge jcp-conflict-tag jcp-conflict-details ${ownedClass}`;
    tag.setAttribute("aria-expanded", "false");
    tag.setAttribute("aria-label", `${text}，查看冲突课程`);
    tag.appendChild(document.createTextNode(text));
    const popover = document.createElement("span");
    popover.className = "jcp-conflict-popover";
    popover.setAttribute("role", "tooltip");
    const title = document.createElement("strong");
    title.textContent = "与以下已选课程冲突";
    popover.appendChild(title);
    const list = document.createElement("ul");
    for (let i = 0; i < matches.length; i += 1) {
      const item = document.createElement("li");
      item.appendChild(document.createTextNode(matches[i].label || "未命名课程"));
      list.appendChild(item);
    }
    popover.appendChild(list);
    tag.appendChild(popover);
    const layer = target.closest && target.closest(".panel");
    tag.addEventListener("mouseenter", () => {
      if (layer) layer.classList.add("jcp-conflict-popover-layer");
      positionConflictPopover(tag);
    });
    tag.addEventListener("mouseleave", () => {
      if (layer && !tag.classList.contains("jcp-popover-open")) layer.classList.remove("jcp-conflict-popover-layer");
    });
    tag.addEventListener("focus", () => {
      if (layer) layer.classList.add("jcp-conflict-popover-layer");
      positionConflictPopover(tag);
    });
    tag.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const open = !tag.classList.contains("jcp-popover-open");
      tag.classList.toggle("jcp-popover-open", open);
      tag.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) positionConflictPopover(tag);
    });
    tag.addEventListener("blur", () => {
      tag.classList.remove("jcp-popover-open");
      tag.setAttribute("aria-expanded", "false");
      if (layer) layer.classList.remove("jcp-conflict-popover-layer");
    });
    target.appendChild(tag);
  }

  function positionConflictPopover(tag) {
    const popover = tag.querySelector(".jcp-conflict-popover");
    if (!popover) return;
    tag.classList.remove("jcp-popover-up");
    const rect = tag.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const right = Math.max(popover.offsetWidth + 8, Math.min(rect.right, document.documentElement.clientWidth - 8));
    popover.style.setProperty("--jcp-popover-right", `${rect.right - right}px`);
    if (popover.offsetHeight + 12 > spaceBelow && rect.top > spaceBelow) tag.classList.add("jcp-popover-up");
  }

  function addHeadingBadge(heading, text, className) {
    const tag = document.createElement("span");
    tag.className = `jcp-badge ${className}`;
    tag.textContent = text;
    const title = heading.querySelector(".panel-title") || heading;
    title.appendChild(tag);
  }

  function removeOwned(root, selector) {
    if (!root) return;
    removeNodes(root.querySelectorAll(selector));
  }

  function toArray(list) {
    const out = [];
    if (!list || typeof list.length !== "number") return out;
    for (let i = 0; i < list.length; i += 1) out.push(list[i]);
    return out;
  }

  function removeNodes(list) {
    const nodes = toArray(list);
    for (let i = 0; i < nodes.length; i += 1) {
      if (nodes[i] && typeof nodes[i].remove === "function") nodes[i].remove();
    }
  }

  function compactValues(items) {
    const out = [];
    for (let i = 0; i < items.length; i += 1) {
      if (items[i]) out.push(items[i]);
    }
    return out;
  }

  function splitNonEmptyLines(text) {
    const parts = String(text || "").split(/\r?\n/);
    const out = [];
    for (let i = 0; i < parts.length; i += 1) {
      const item = parts[i].trim();
      if (item) out.push(item);
    }
    return out;
  }

  function parseDimensionSettingsText(text) {
    const lines = splitNonEmptyLines(text);
    const out = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const sep = line.indexOf("|") >= 0 ? "|" : line.indexOf("：") >= 0 ? "：" : line.indexOf(":") >= 0 ? ":" : "";
      let type = "yesno";
      let label = line;
      let note = "";
      if (sep) {
        const idx = line.indexOf(sep);
        type = normalizeDimensionType(line.slice(0, idx));
        label = line.slice(idx + 1).trim();
        if (sep === "|" && label.indexOf("|") >= 0) {
          const noteIdx = label.indexOf("|");
          note = label.slice(noteIdx + 1).trim();
          label = label.slice(0, noteIdx).trim();
        }
      }
      if (label) out.push({ type, label, note: note || defaultDimensionNote(label, type) });
    }
    return out;
  }

  function parseDimensionSettingsTable(panel) {
    const rows = toArray(panel.querySelectorAll(".jcp-dim-table tbody tr"));
    const out = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const typeNode = row.querySelector(".jcp-dim-type");
      const labelNode = row.querySelector(".jcp-dim-label");
      const noteNode = row.querySelector(".jcp-dim-note");
      const label = labelNode ? normalizeText(labelNode.value) : "";
      if (!label) continue;
      out.push({
        type: normalizeDimensionType(typeNode ? typeNode.value : "yesno"),
        label,
        note: noteNode ? normalizeText(noteNode.value) : "",
      });
    }
    return out;
  }

  function addDimensionRow(panel, dimension) {
    const body = panel.querySelector(".jcp-dim-table tbody");
    if (!body) return;
    body.insertAdjacentHTML("beforeend", dimensionRowHtml(dimension));
  }

  function dimensionsToTableRowsHtml(dimensions) {
    const normalized = normalizeDimensionSettings(dimensions);
    const rows = [];
    for (let i = 0; i < normalized.length; i += 1) {
      rows.push(dimensionRowHtml(normalized[i]));
    }
    return rows.join("");
  }

  function dimensionRowHtml(dimension) {
    const type = normalizeDimensionType(dimension && dimension.type);
    const label = dimension && dimension.label ? dimension.label : "";
    const note = dimension && dimension.note ? dimension.note : "";
    return `
      <tr>
        <td class="jcp-dim-type-cell">
          <select class="jcp-dim-type">
            <option value="yesno" ${type === "yesno" ? "selected" : ""}>是否</option>
            <option value="open" ${type === "open" ? "selected" : ""}>开放</option>
          </select>
        </td>
        <td><input type="text" class="jcp-dim-label" value="${escapeAttr(label)}" placeholder="是否点名"></td>
        <td><input type="text" class="jcp-dim-note" value="${escapeAttr(note)}" placeholder="额外要求，可留空"></td>
        <td class="jcp-dim-action-cell"><button type="button" class="jcp-delete-dim">删除</button></td>
      </tr>
    `;
  }

  function dimensionsToSettingsText(dimensions) {
    const normalized = normalizeDimensionSettings(dimensions);
    const lines = [];
    for (let i = 0; i < normalized.length; i += 1) {
      lines.push(`${normalized[i].type === "open" ? "开放" : "是否"}|${normalized[i].label}${normalized[i].note ? `|${normalized[i].note}` : ""}`);
    }
    return lines.join("\n");
  }

  function splitNonEmptyCsv(text) {
    const parts = String(text || "").split(",");
    const out = [];
    for (let i = 0; i < parts.length; i += 1) {
      const item = parts[i].trim();
      if (item) out.push(item);
    }
    return out;
  }

  function getMultilineText(element) {
    if (!element) return "";
    const htmlText = (element.innerHTML || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "");
    const titleText = element.getAttribute?.("title") || "";
    return normalizeText(`${htmlText}\n${titleText}`);
  }

  function textOf(element) {
    return element ? element.textContent : "";
  }

  function normalizeText(text) {
    let value = String(text || "");
    if (value.includes("&")) {
      const textarea = document.createElement("textarea");
      textarea.innerHTML = value;
      value = textarea.value;
    }
    return value.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
  }

  function getCache(cache, key) {
    const entry = cache[key];
    if (!entry) return undefined;
    if (Date.now() - entry.time > CACHE_TTL_MS) {
      delete cache[key];
      return undefined;
    }
    return entry.value;
  }

  function setCache(cache, key, value) {
    cache[key] = { time: Date.now(), value };
    pruneCache(cache, CACHE_MAX_ENTRIES);
  }

  function pruneCache(cache, maxEntries) {
    if (!cache || typeof cache !== "object") return;
    const now = Date.now();
    const keys = Object.keys(cache);
    for (let i = 0; i < keys.length; i += 1) {
      const entry = cache[keys[i]];
      if (!entry || typeof entry.time !== "number" || now - entry.time > CACHE_TTL_MS) {
        delete cache[keys[i]];
      }
    }
    const freshKeys = Object.keys(cache);
    if (freshKeys.length <= maxEntries) return;
    freshKeys.sort((a, b) => {
      const at = cache[a] && typeof cache[a].time === "number" ? cache[a].time : 0;
      const bt = cache[b] && typeof cache[b].time === "number" ? cache[b].time : 0;
      return at - bt;
    });
    const removeCount = freshKeys.length - maxEntries;
    for (let i = 0; i < removeCount; i += 1) {
      delete cache[freshKeys[i]];
    }
  }

  function stableKey(parts) {
    const out = [];
    for (let i = 0; i < parts.length; i += 1) out.push(String(parts[i] == null ? "" : parts[i]));
    return out.join("::");
  }

  function uniqueStrings(items) {
    const seen = {};
    const out = [];
    for (let i = 0; i < items.length; i += 1) {
      const key = String(items[i]);
      if (!Object.prototype.hasOwnProperty.call(seen, key)) {
        seen[key] = true;
        out.push(items[i]);
      }
    }
    return out;
  }

  function uniqueNodes(nodes) {
    const out = [];
    for (let i = 0; i < nodes.length; i += 1) {
      if (out.indexOf(nodes[i]) === -1) out.push(nodes[i]);
    }
    return out;
  }

  function escapeHtml(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeAttr(text) {
    return escapeHtml(text).replace(/`/g, "&#96;");
  }
})();
